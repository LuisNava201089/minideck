// Lectura y guardado de buttons.local.json desde el panel: valida con el
// mismo parseDeck del arranque, detecta ediciones ajenas (rev) y escribe de
// forma atómica dejando un respaldo de lo anterior.
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { BUTTONS_FILE, addedShellButtons, parseDeck, serializeDeck } from "../buttons.ts";
import type { DeckDocument, ImageCheck, Profile } from "../buttons.ts";
import { PANEL_BACKUP_FILE, PANEL_TMP_FILE } from "../data-files.ts";

export { PANEL_BACKUP_FILE, PANEL_TMP_FILE };

/** Las operaciones de disco que usa el guardado. Las pruebas cambian alguna para hacerla fallar. */
export interface StoreFs {
  read(path: string): string;
  exists(path: string): boolean;
  /** Escribe y fuerza a disco (fsync) antes de volver. */
  writeDurable(path: string, data: string): void;
  copy(from: string, to: string): void;
  rename(from: string, to: string): void;
  remove(path: string): void;
}

export const nodeStoreFs: StoreFs = {
  read: (path) => readFileSync(path, "utf8"),
  exists: (path) => existsSync(path),
  writeDurable(path, data) {
    const fd = openSync(path, "w");
    try {
      writeSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  },
  copy: (from, to) => copyFileSync(from, to),
  rename: (from, to) => renameSync(from, to),
  remove: (path) => rmSync(path, { force: true }),
};

export type SaveErrorCode = "invalid" | "conflict" | "shell_disabled" | "write_failed";

/** Error de guardado. `message` es seguro para el panel: nunca trae valores del archivo. */
export class SaveError extends Error {
  readonly code: SaveErrorCode;
  constructor(code: SaveErrorCode, message: string) {
    super(message);
    this.name = "SaveError";
    this.code = code;
  }
}

export interface DeckSnapshot {
  doc: DeckDocument;
  /** Huella del archivo: cambia con cualquier edición, del panel o a mano. */
  rev: string;
  /** Los perfiles del archivo; ausente si el archivo tiene un error. */
  profiles?: Profile[];
  /** Por qué el archivo no se pudo usar (entonces `doc` es la config en uso). */
  error?: string;
}

export interface DeckStoreOptions {
  dir: string;
  /** Los botones en uso: se muestran si el archivo tiene un error. */
  inUse: () => Profile[];
  /** Qué imágenes existen. Al guardar, cada iconImage tiene que existir (sin esto, ninguno vale). */
  hasIconImage?: ImageCheck;
  fs?: Partial<StoreFs>;
  /** Reintentos del rename (en Windows un antivirus puede tener el archivo abierto). */
  renameAttempts?: number;
  renameRetryMs?: number;
}

/** Errores de rename que en Windows suelen ser pasajeros. */
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);

function revOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

export class DeckStore {
  private readonly file: string;
  private readonly tmp: string;
  private readonly backup: string;
  private readonly inUse: () => Profile[];
  private readonly hasIconImage: ImageCheck | undefined;
  private readonly fs: StoreFs;
  private readonly renameAttempts: number;
  private readonly renameRetryMs: number;
  /** Los guardados van de a uno: la comparación de rev y la escritura no se intercalan. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: DeckStoreOptions) {
    this.file = join(options.dir, BUTTONS_FILE);
    this.tmp = join(options.dir, PANEL_TMP_FILE);
    this.backup = join(options.dir, PANEL_BACKUP_FILE);
    this.inUse = options.inUse;
    this.hasIconImage = options.hasIconImage;
    this.fs = { ...nodeStoreFs, ...options.fs };
    this.renameAttempts = options.renameAttempts ?? 5;
    this.renameRetryMs = options.renameRetryMs ?? 100;
  }

  /** El archivo tal como está en disco, ya validado. */
  read(): DeckSnapshot {
    let text: string;
    try {
      text = this.fs.read(this.file);
    } catch {
      return { doc: serializeDeck(this.inUse()), rev: "missing", error: `no se pudo leer ${BUTTONS_FILE}` };
    }
    const rev = revOf(text);
    let raw: unknown;
    try {
      // El Bloc de notas puede guardar con BOM y JSON.parse no lo acepta.
      raw = JSON.parse(text.replace(/^﻿/, ""));
    } catch {
      // Sin el mensaje de JSON.parse: copia un trozo del archivo.
      return { doc: serializeDeck(this.inUse()), rev, error: `${BUTTONS_FILE} no es JSON válido` };
    }
    try {
      const profiles = parseDeck(raw, "lenient");
      return { doc: serializeDeck(profiles), rev, profiles };
    } catch (err) {
      return { doc: serializeDeck(this.inUse()), rev, error: `${BUTTONS_FILE}: ${(err as Error).message}` };
    }
  }

  /**
   * Valida `raw` y lo escribe si el archivo sigue siendo la versión `rev`.
   * Con allowShell en false no se puede agregar ni cambiar ningún shell (los
   * que ya estaban se conservan). Si algo falla, el archivo queda como estaba.
   */
  save(raw: unknown, rev: unknown, allowShell: boolean): Promise<{ profiles: Profile[]; rev: string }> {
    const run = this.queue.then(() => this.saveNow(raw, rev, allowShell));
    this.queue = run.catch(() => {});
    return run;
  }

  private async saveNow(raw: unknown, rev: unknown, allowShell: boolean): Promise<{ profiles: Profile[]; rev: string }> {
    const current = this.read();
    if (typeof rev !== "string" || rev !== current.rev) {
      throw new SaveError("conflict", `${BUTTONS_FILE} cambió desde que se abrió el panel`);
    }
    let profiles: Profile[];
    try {
      profiles = parseDeck(raw, "strict", this.hasIconImage);
    } catch (err) {
      throw new SaveError("invalid", (err as Error).message);
    }
    if (!allowShell) {
      const added = addedShellButtons(current.profiles ?? this.inUse(), profiles);
      if (added.length > 0) {
        throw new SaveError(
          "shell_disabled",
          `las acciones shell están deshabilitadas (allowShell): no se puede agregar ni cambiar "${added[0]}"`,
        );
      }
    }
    const text = JSON.stringify(serializeDeck(profiles), null, 2) + "\n";
    await this.writeAtomic(text);
    return { profiles, rev: revOf(text) };
  }

  /** tmp con fsync → respaldo de lo anterior → rename sobre el original. */
  private async writeAtomic(text: string): Promise<void> {
    try {
      this.fs.writeDurable(this.tmp, text);
      if (this.fs.exists(this.file)) this.fs.copy(this.file, this.backup);
      await this.renameWithRetry();
    } catch {
      try {
        this.fs.remove(this.tmp);
      } catch {
        // Si tampoco se puede borrar, queda un .local.json ignorado por git.
      }
      throw new SaveError("write_failed", `no se pudo escribir ${BUTTONS_FILE}; el archivo quedó como estaba`);
    }
  }

  private async renameWithRetry(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        this.fs.rename(this.tmp, this.file);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? "";
        if (attempt >= this.renameAttempts || !TRANSIENT.has(code)) throw err;
        await new Promise((resolve) => setTimeout(resolve, this.renameRetryMs));
      }
    }
  }
}

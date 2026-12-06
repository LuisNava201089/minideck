// Almacén de las imágenes de los botones: <carpeta de datos>/iconos/<sha256>.png.
// Nunca en el repo (en modo repo la carpeta de datos es server/ y iconos/ está
// en .gitignore). Solo entra un PNG que pasa checkPng; al leer se vuelve a
// validar, y un archivo que no coincide con su hash se descarta sin lanzar.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ICON_IMAGES_DIR, ICON_IMAGE_FILE_RE, ICON_TMP_FILE_RE } from "./data-files.ts";
import { IconError } from "./icon-error.ts";
import { MAX_ICON_BYTES, checkPng } from "./png.ts";

/** Hash de una imagen: sha256 en hex minúscula. Es también su nombre de archivo (sin .png). */
export const ICON_HASH_RE = /^[0-9a-f]{64}$/;
/** Tope de imágenes guardadas (las sin uso se borran al arrancar). */
export const MAX_STORED_ICONS = 512;

export interface IconStore {
  /** <datos>/iconos. Puede no existir todavía. */
  readonly dir: string;
  /** Guarda un PNG ya válido y devuelve su hash. Lanza IconError (invalid_image, store_full). */
  put(png: Buffer): string;
  /** El PNG de ese hash, revalidado; null si no existe, no es válido o el hash está mal formado. */
  get(hash: string): Buffer | null;
  /** true si existe el archivo de ese hash (sin leerlo). */
  has(hash: string): boolean;
  /** Ruta nueva para un temporal dentro de iconos/ (la crea si falta). */
  tempPath(): string;
  /** Borra temporales y las imágenes que no están en `keep`. Devuelve cuántas borró. Nunca lanza. */
  cleanup(keep: ReadonlySet<string>): number;
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

export function createIconStore(dataDir: string): IconStore {
  const dir = join(dataDir, ICON_IMAGES_DIR);
  const fileOf = (hash: string): string => join(dir, `${hash}.png`);
  const ensureDir = (): void => {
    mkdirSync(dir, { recursive: true });
  };
  const entries = (): string[] => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };

  const store: IconStore = {
    dir,
    put(png) {
      if (!checkPng(png).ok) throw new IconError("invalid_image");
      const hash = sha256(png);
      if (store.has(hash)) return hash;
      if (entries().filter((name) => ICON_IMAGE_FILE_RE.test(name)).length >= MAX_STORED_ICONS) {
        throw new IconError("store_full", "hay demasiadas imágenes guardadas; reinicia MiniDeck para borrar las que no se usan");
      }
      ensureDir();
      // Temporal + rename: nunca queda un <hash>.png a medio escribir.
      const tmp = store.tempPath();
      try {
        writeFileSync(tmp, png, { flag: "wx" });
        renameSync(tmp, fileOf(hash));
      } catch {
        rmSync(tmp, { force: true });
        throw new IconError("extract_failed", "no se pudo guardar la imagen");
      }
      return hash;
    },
    get(hash) {
      if (!ICON_HASH_RE.test(hash)) return null;
      let bytes: Buffer;
      try {
        // Un archivo más grande que el tope no se carga entero.
        if (statSync(fileOf(hash)).size > MAX_ICON_BYTES) return null;
        bytes = readFileSync(fileOf(hash));
      } catch {
        return null;
      }
      return checkPng(bytes).ok && sha256(bytes) === hash ? bytes : null;
    },
    has(hash) {
      return ICON_HASH_RE.test(hash) && existsSync(fileOf(hash));
    },
    tempPath() {
      ensureDir();
      return join(dir, `tmp-${randomBytes(12).toString("hex")}.part`);
    },
    cleanup(keep) {
      let removed = 0;
      for (const name of entries()) {
        const image = ICON_IMAGE_FILE_RE.test(name);
        if (!image && !ICON_TMP_FILE_RE.test(name)) continue;
        if (image && keep.has(name.slice(0, -".png".length))) continue;
        try {
          rmSync(join(dir, name), { force: true });
          removed++;
        } catch {
          // Lo que no se pueda borrar queda para el próximo arranque.
        }
      }
      return removed;
    },
  };
  return store;
}

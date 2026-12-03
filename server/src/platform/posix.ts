import { chmodSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { posix } from "node:path";
import { assertOnlyMiniDeckFiles } from "../data-files.ts";
import type { EntryKind, NameKey } from "../data-files.ts";

/** macOS y Linux: el archivo nace con modo 0600 (solo el dueño lee y escribe). */
export function writeOwnerOnlyFile(file: string, data: string | Uint8Array): void {
  writeFileSync(file, data, { mode: 0o600, flag: "wx" });
}

/** Lo que usa ensureOwnerOnlyDir del disco. Las pruebas pasan uno falso. */
export interface DirFs {
  lstatSync(path: string): { mode: number; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean };
  readdirSync(path: string): string[];
  mkdirSync(path: string, options: { recursive: true; mode: number }): void;
  chmodSync(path: string, mode: number): void;
}

export const realDirFs: DirFs = {
  lstatSync: (path) => lstatSync(path),
  readdirSync: (path) => readdirSync(path),
  mkdirSync: (path, options) => void mkdirSync(path, options),
  chmodSync: (path, mode) => chmodSync(path, mode),
};

const OWNER_ONLY = 0o700;

/** Entradas de `dir` sin seguir enlaces. */
function listEntries(fs: DirFs, dir: string): { name: string; kind: EntryKind }[] {
  try {
    return fs.readdirSync(dir).map((name) => {
      const stat = fs.lstatSync(posix.join(dir, name));
      const kind: EntryKind = stat.isSymbolicLink() ? "other" : stat.isDirectory() ? "dir" : stat.isFile() ? "file" : "other";
      return { name, kind };
    });
  } catch {
    throw new Error("No se pudo leer la carpeta de datos.");
  }
}

/**
 * macOS y Linux: `dir` queda en 0700. Si no existe se crea (con los padres);
 * si existe se corrige el modo sin borrar nada. Error si no es absoluta o si
 * no es una carpeta de verdad (archivo o enlace).
 */
export function ensureOwnerOnlyDir(
  dir: string,
  warn: (line: string) => void,
  key: NameKey,
  fs: DirFs = realDirFs,
): void {
  if (!dir.startsWith("/")) throw new Error("La carpeta de datos debe ser una ruta absoluta.");
  if (posix.resolve(dir) === "/") throw new Error("La carpeta de datos no puede ser la raíz del disco.");
  let stat: ReturnType<DirFs["lstatSync"]> | null = null;
  try {
    stat = fs.lstatSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("No se pudo leer la carpeta de datos.");
  }
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
    throw new Error("La carpeta de datos no es una carpeta (es un archivo o un enlace).");
  }
  // Antes de crear o cambiar permisos: una carpeta con cosas ajenas no se toca.
  if (stat) assertOnlyMiniDeckFiles(dir, (d) => listEntries(fs, d), posix.join, key);
  if (!stat) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: OWNER_ONLY });
    } catch (err) {
      // El mensaje de node trae la ruta completa: solo el código.
      throw new Error(`No se pudo crear la carpeta de datos (${(err as NodeJS.ErrnoException).code ?? "error"}).`);
    }
  }
  // La umask puede recortar el modo de mkdir; chmod lo deja exacto.
  if (stat && (stat.mode & 0o777) === OWNER_ONLY) return;
  try {
    fs.chmodSync(dir, OWNER_ONLY);
  } catch {
    // Sin la ruta ni el error: solo qué pasó.
    warn("Aviso: no se pudieron restringir los permisos de la carpeta de datos (chmod falló). Revisa quién puede leerla.");
  }
}

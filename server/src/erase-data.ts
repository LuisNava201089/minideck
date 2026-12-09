// --borrar-datos: lo corre el desinstalador cuando se pide borrar también la
// configuración y el emparejamiento. Borra solo archivos cuyo nombre está en la
// lista de src/data-files.ts (la misma de la guarda de carpeta ajena), sin
// seguir enlaces ni junctions, y las carpetas que queden vacías. Lo ajeno se
// queda. Ningún error lleva rutas.
import { lstatSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  CONFIG_FILE,
  ICON_IMAGES_DIR,
  ICON_IMAGE_FILE_RE,
  LOGS_DIR,
  MIGRATING_DIR,
  isDataFileName,
  isIconImagesEntry,
  isLogFileName,
  isMigratedFileName,
} from "./data-files.ts";
import type { EntryKind, NameKey } from "./data-files.ts";
import { errorCode } from "./errors.ts";

/** Lo que usa el borrado del disco. Las pruebas lo cambian para inyectar fallos. */
export interface EraseFs {
  /** Sin seguir enlaces. */
  lstat(path: string): { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean };
  readdir(path: string): string[];
  unlink(path: string): void;
  rmdir(path: string): void;
}

export const nodeEraseFs: EraseFs = {
  lstat: (path) => lstatSync(path),
  readdir: (path) => readdirSync(path),
  unlink: (path) => unlinkSync(path),
  rmdir: (path) => rmdirSync(path),
};

const DISK_ERROR = (err: unknown): Error =>
  new Error(`No se pudieron borrar todos los datos de MiniDeck (${errorCode(err) ?? "error"}).`);

/**
 * "absent" si la carpeta no existe; "dir" si es una carpeta de verdad. Lanza
 * Error (sin rutas) si es la raíz de una unidad, un archivo, un enlace o un
 * junction, o si no se puede mirar. No crea nada.
 */
export function dataDirState(dir: string, fs: EraseFs = nodeEraseFs): "absent" | "dir" {
  const full = resolve(dir);
  if (dirname(full) === full) throw new Error("La carpeta de datos no puede ser la raíz de una unidad.");
  let stat: ReturnType<EraseFs["lstat"]>;
  try {
    stat = fs.lstat(full);
  } catch (err) {
    if (errorCode(err) === "ENOENT") return "absent";
    throw new Error(`No se pudo leer la carpeta de datos (${errorCode(err) ?? "error"}).`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error("La carpeta de datos no es una carpeta (es un archivo, un enlace o un junction): no se tocó.");
  }
  return "dir";
}

/** Operaciones de disco con los errores ya sin rutas. */
function guarded(fs: EraseFs) {
  return {
    list(dir: string): { name: string; kind: EntryKind }[] {
      try {
        return fs.readdir(dir).map((name) => {
          const stat = fs.lstat(join(dir, name));
          const kind: EntryKind = stat.isSymbolicLink() ? "other" : stat.isDirectory() ? "dir" : stat.isFile() ? "file" : "other";
          return { name, kind };
        });
      } catch (err) {
        throw DISK_ERROR(err);
      }
    },
    unlink(path: string): void {
      try {
        fs.unlink(path);
      } catch (err) {
        // Ya no estaba: no hay nada que borrar.
        if (errorCode(err) !== "ENOENT") throw DISK_ERROR(err);
      }
    },
    /** Quita la carpeta vacía. false si apareció algo mientras tanto (se deja, como ajeno). */
    rmdir(path: string): boolean {
      try {
        fs.rmdir(path);
        return true;
      } catch (err) {
        const code = errorCode(err);
        if (code === "ENOTEMPTY" || code === "EEXIST") return false;
        if (code === "ENOENT") return true;
        throw DISK_ERROR(err);
      }
    },
  };
}

type Io = ReturnType<typeof guarded>;

/** Borra los archivos de `dir` que `isOwn` acepta y la carpeta si queda vacía. true si quedó algo ajeno. */
function eraseOwnFiles(io: Io, dir: string, isOwn: (name: string) => boolean): boolean {
  let foreign = false;
  for (const entry of io.list(dir)) {
    if (entry.kind === "file" && isOwn(entry.name)) io.unlink(join(dir, entry.name));
    else foreign = true;
  }
  return foreign || !io.rmdir(dir);
}

/** .migrando/: solo archivos migrables e iconos/ con imágenes <sha256>.png en minúsculas (assertOnlyMigratedFiles). */
function eraseMigrating(io: Io, dir: string, key: NameKey): boolean {
  let foreign = false;
  for (const entry of io.list(dir)) {
    const path = join(dir, entry.name);
    if (entry.kind === "dir" && key(entry.name) === key(ICON_IMAGES_DIR)) {
      foreign = eraseOwnFiles(io, path, (name) => ICON_IMAGE_FILE_RE.test(name)) || foreign;
    } else if (entry.kind === "file" && isMigratedFileName(entry.name, key)) {
      io.unlink(path);
    } else {
      foreign = true;
    }
  }
  return foreign || !io.rmdir(dir);
}

/**
 * Borra de `dir` (una carpeta de verdad, ver dataDirState) los archivos de
 * MiniDeck y quita logs/, iconos/, .migrando/ y `dir` si quedan vacías.
 * config.local.json (el emparejamiento) va al último: si algo falla antes,
 * el iPad sigue emparejado. Un enlace o junction nunca se sigue ni se borra:
 * cuenta como ajeno. Lanza Error (sin rutas) ante un error de disco.
 */
export function eraseDataFiles(dir: string, key: NameKey, fs: EraseFs = nodeEraseFs): { foreignLeft: boolean } {
  const io = guarded(fs);
  const root = resolve(dir);
  let foreign = false;
  let config: string | null = null;
  for (const entry of io.list(root)) {
    const path = join(root, entry.name);
    const name = key(entry.name);
    if (entry.kind === "dir" && name === key(MIGRATING_DIR)) {
      foreign = eraseMigrating(io, path, key) || foreign;
    } else if (entry.kind === "dir" && name === key(ICON_IMAGES_DIR)) {
      foreign = eraseOwnFiles(io, path, (file) => isIconImagesEntry(file, key)) || foreign;
    } else if (entry.kind === "dir" && name === key(LOGS_DIR)) {
      foreign = eraseOwnFiles(io, path, (file) => isLogFileName(file, key)) || foreign;
    } else if (entry.kind === "file" && isDataFileName(entry.name, key)) {
      if (name === key(CONFIG_FILE)) config = path;
      else io.unlink(path);
    } else {
      foreign = true;
    }
  }
  if (config !== null) io.unlink(config);
  if (!foreign && !io.rmdir(root)) foreign = true;
  return { foreignLeft: foreign };
}

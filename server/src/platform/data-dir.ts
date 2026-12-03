// Carpeta de datos del modo instalado (--data-dir). Funciones puras: reciben
// el entorno y el home ya leídos, así las pruebas nunca tocan los reales.
import { existsSync, realpathSync } from "node:fs";
import { dirname, posix, resolve, win32 } from "node:path";

export type Env = Record<string, string | undefined>;

/** Nombre de la carpeta en Windows y macOS. En Linux va en minúsculas. */
export const DATA_DIR_NAME = "MiniDeck";

/** %APPDATA%\MiniDeck. Sin APPDATA (o sin letra de unidad), error: nunca la carpeta actual. */
export function windowsDataDir(env: Env): string {
  const base = env.APPDATA ?? "";
  if (!/^[a-zA-Z]:[\\/]/.test(base)) {
    throw new Error("No se encontró la carpeta APPDATA de Windows: indica la carpeta de datos con --data-dir <ruta absoluta>.");
  }
  return win32.join(base, DATA_DIR_NAME);
}

function posixHome(home: string): string {
  if (!home.startsWith("/")) {
    throw new Error("No se encontró la carpeta personal: indica la carpeta de datos con --data-dir <ruta absoluta>.");
  }
  return home;
}

/** ~/Library/Application Support/MiniDeck. */
export function macosDataDir(home: string): string {
  return posix.join(posixHome(home), "Library", "Application Support", DATA_DIR_NAME);
}

/** $XDG_CONFIG_HOME/minideck, o ~/.config/minideck si no está o es relativa. */
export function linuxDataDir(env: Env, home: string): string {
  const xdg = env.XDG_CONFIG_HOME ?? "";
  const base = xdg.startsWith("/") ? xdg : posix.join(posixHome(home), ".config");
  return posix.join(base, DATA_DIR_NAME.toLowerCase());
}

/** Clave de un nombre de archivo donde las mayúsculas no distinguen (Windows, macOS). */
export const foldCase = (name: string): string => name.toLowerCase();

/** Clave de un nombre de archivo donde sí distinguen (Linux). */
export const exactCase = (name: string): string => name;

/**
 * true si `child` es `parent` o está dentro, comparando solo texto con las
 * reglas de rutas de cada sistema. "server-datos" no está dentro de "server".
 */
export function sameOrInside(flavor: "win32" | "posix", child: string, parent: string): boolean {
  const path = flavor === "win32" ? win32 : posix;
  const norm = (p: string) => (flavor === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  const rel = path.relative(norm(parent), norm(child));
  if (rel === "") return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(".." + path.sep);
}

/**
 * Ruta absoluta y real: resuelve "..", y enlaces o junctions del tramo que ya
 * existe (la carpeta, o su antepasado existente más cercano).
 */
export function canonicalPath(target: string): string {
  const full = resolve(target);
  let existing = full;
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) return full;
    existing = parent;
  }
  let real: string;
  try {
    real = realpathSync.native(existing);
  } catch {
    return full;
  }
  return resolve(real, full.slice(existing.length).replace(/^[\\/]+/, ""));
}

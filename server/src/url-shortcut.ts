// Accesos .url (Steam los deja así en el escritorio). Se leen desde node como
// texto INI, nunca con PowerShell, y como mucho 16 KB. Solo cuenta la sección
// [InternetShortcut]:
// - URL=steam://rungameid/N → el ícono sale de la fuente Steam con ese N.
// - si no, IconFile= (+ IconIndex=) → ese ícono, con las mismas reglas que un
//   .exe/.lnk: letra de unidad, sin UNC, sin relativas, sin flujos alternos
//   (y el script vuelve a pedir unidad Fixed o Removable antes de abrirlo).
// Todo rechaza con IconError; los mensajes nunca llevan la ruta.
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { IconError } from "./icon-error.ts";
import { steamAppId } from "./platform/steam.ts";

export const MAX_URL_FILE_BYTES = 16 * 1024;

export type UrlShortcut = { kind: "steam"; appId: string } | { kind: "icon"; path: string; index: number };

const CONTROL_RE = /[\u0000-\u001f\u007f]/;
/** Letra de unidad + barra; ningún ":" más (flujo alterno de NTFS). */
const LOCAL_PATH_RE = /^[a-zA-Z]:[\\/][^:]*$/;
const MAX_PATH = 1024;
const ICON_FILE_RE = /\.(ico|exe|dll)$/i;
const INDEX_RE = /^-?\d{1,6}$/;

function isLocalPath(path: string): boolean {
  return path.length <= MAX_PATH && !CONTROL_RE.test(path) && LOCAL_PATH_RE.test(path);
}

/** true si `path` es un .url en una ruta local con letra de unidad. */
export function isUrlShortcutPath(path: string): boolean {
  return isLocalPath(path) && /\.url$/i.test(path);
}

/** Texto del archivo: UTF-16LE o UTF-8 con BOM; sin BOM, UTF-8 o (si no lo es) latin1. */
function decode(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.subarray(3).toString("utf8");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return bytes.toString("latin1");
  }
}

/** Claves (en minúsculas) de [InternetShortcut], o null si la sección no está. Gana la primera aparición. */
function internetShortcut(text: string): Map<string, string> | null {
  let section: Map<string, string> | null = null;
  let inside = false;
  for (const line of text.split(/\r\n|\n|\r/)) {
    const header = /^\s*\[([^\]]*)\]\s*$/.exec(line);
    if (header) {
      inside = header[1]!.trim().toLowerCase() === "internetshortcut";
      if (inside) section ??= new Map();
      continue;
    }
    const eq = line.indexOf("=");
    if (!inside || eq < 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    if (!section!.has(key)) section!.set(key, line.slice(eq + 1).trim());
  }
  return section;
}

/** Qué ícono usar según el contenido de un .url. Rechaza con bad_target (basura, ruta no local) o not_found. */
export function parseUrlShortcut(bytes: Buffer): UrlShortcut {
  const text = decode(bytes);
  if (text.includes("\u0000")) throw new IconError("bad_target");
  const keys = internetShortcut(text);
  if (keys === null) throw new IconError("bad_target");
  const appId = steamAppId(keys.get("url") ?? "");
  if (appId !== null) return { kind: "steam", appId };
  const path = keys.get("iconfile") ?? "";
  if (path === "") throw new IconError("not_found");
  if (!isLocalPath(path) || !ICON_FILE_RE.test(path)) throw new IconError("bad_target");
  const index = keys.get("iconindex") ?? "";
  return { kind: "icon", path, index: INDEX_RE.test(index) ? Number(index) : 0 };
}

/** Bytes del archivo, como mucho MAX_URL_FILE_BYTES (uno más ya es too_large y no se sigue leyendo). */
function readCapped(path: string): Buffer {
  try {
    if (!statSync(path).isFile()) throw new IconError("bad_target");
  } catch (err) {
    throw err instanceof IconError ? err : new IconError("not_found");
  }
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    throw new IconError("not_found");
  }
  try {
    if (!fstatSync(fd).isFile()) throw new IconError("bad_target");
    const buffer = Buffer.alloc(MAX_URL_FILE_BYTES + 1);
    let size = 0;
    for (;;) {
      const read = readSync(fd, buffer, size, buffer.length - size, null);
      if (read === 0) break;
      size += read;
      if (size > MAX_URL_FILE_BYTES) throw new IconError("too_large");
    }
    return buffer.subarray(0, size);
  } catch (err) {
    throw err instanceof IconError ? err : new IconError("not_found");
  } finally {
    closeSync(fd);
  }
}

/** Lee y entiende el .url de `path`. Rechaza con IconError (bad_target, not_found, too_large). */
export function readUrlShortcut(path: string): UrlShortcut {
  if (!isUrlShortcutPath(path)) throw new IconError("bad_target");
  return parseUrlShortcut(readCapped(path));
}

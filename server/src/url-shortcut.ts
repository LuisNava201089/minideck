// Accesos .url (Steam los deja así en el escritorio). Se leen desde node como
// texto INI, nunca con PowerShell, y como mucho 16 KB. Solo cuenta la sección
// [InternetShortcut]:
// - URL=steam://rungameid/N → el ícono sale de la fuente Steam con ese N.
// - si no, IconFile= (+ IconIndex=) → ese ícono, con las mismas reglas que un
//   .exe/.lnk: letra de unidad, sin UNC, sin relativas, sin flujos alternos
//   (y el script vuelve a pedir unidad Fixed o Removable antes de abrirlo).
// La lectura es asíncrona y con plazo: un .url en una unidad mapeada o de red
// que no contesta nunca bloquea el hilo principal (timeout), y mientras esa
// lectura siga colgada no se lanza otra (cada una ocuparía un hilo de libuv).
// Todo rechaza con IconError; los mensajes nunca llevan la ruta.
import { open, stat } from "node:fs/promises";
import { IconError } from "./icon-error.ts";
import { steamAppId } from "./platform/steam.ts";

export const MAX_URL_FILE_BYTES = 16 * 1024;
/** Plazo para leer el .url (una unidad de red caída no contesta nunca). */
export const URL_READ_TIMEOUT_MS = 3000;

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
async function readCapped(path: string): Promise<Buffer> {
  try {
    if (!(await stat(path)).isFile()) throw new IconError("bad_target");
  } catch (err) {
    throw err instanceof IconError ? err : new IconError("not_found");
  }
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, "r");
  } catch {
    throw new IconError("not_found");
  }
  try {
    if (!(await handle.stat()).isFile()) throw new IconError("bad_target");
    const buffer = Buffer.alloc(MAX_URL_FILE_BYTES + 1);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
      if (bytesRead === 0) break;
      size += bytesRead;
      if (size > MAX_URL_FILE_BYTES) throw new IconError("too_large");
    }
    return buffer.subarray(0, size);
  } catch (err) {
    throw err instanceof IconError ? err : new IconError("not_found");
  } finally {
    await handle.close().catch(() => {});
  }
}

export interface UrlShortcutReaderOptions {
  /** Solo las pruebas lo cambian: los bytes del .url (por defecto, el disco con tope de 16 KB). */
  readBytes?: (path: string) => Promise<Buffer>;
  timeoutMs?: number;
}

/**
 * Lector de .url con plazo. Rechaza con IconError: bad_target, not_found,
 * too_large, timeout (no contestó a tiempo) o busy (la lectura anterior sigue colgada).
 */
export function createUrlShortcutReader(options: UrlShortcutReaderOptions = {}): (path: string) => Promise<UrlShortcut> {
  const readBytes = options.readBytes ?? readCapped;
  const timeoutMs = options.timeoutMs ?? URL_READ_TIMEOUT_MS;
  let pending = false;
  return async (path) => {
    if (!isUrlShortcutPath(path)) throw new IconError("bad_target");
    if (pending) throw new IconError("busy");
    pending = true;
    // Un error síncrono de la lectura también termina en el rechazo (y libera pending).
    const reading = (async () => readBytes(path))();
    void reading.then(
      () => (pending = false),
      () => (pending = false),
    );
    let timer: NodeJS.Timeout | undefined;
    try {
      const bytes = await Promise.race([
        reading,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new IconError("timeout")), timeoutMs);
        }),
      ]);
      return parseUrlShortcut(bytes);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Lee y entiende el .url de `path` (una sola lectura, con plazo). Rechaza como createUrlShortcutReader. */
export function readUrlShortcut(path: string, options: UrlShortcutReaderOptions = {}): Promise<UrlShortcut> {
  return createUrlShortcutReader(options)(path);
}

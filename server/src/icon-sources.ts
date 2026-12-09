// De dónde sale la imagen de un botón, SIEMPRE a pedido del panel ("Obtener
// ícono" o "Subir imagen"); nada de esto corre al cargar, guardar ni arrancar.
//
// - app: ícono de un .exe/.lnk local (herramientas del sistema), o de un
//   acceso .url (leído en node: si es de Steam, la fuente Steam; si no, su IconFile).
// - steam: ícono de la caché local de Steam para steam://rungameid/N.
// - web: favicon del sitio (descargador con sus propias protecciones).
// - upload: una imagen que sube la persona.
//
// Todo termina igual: un PNG que pasa checkPng (si hace falta, convertido a
// 128×128 por las herramientas del sistema) se guarda por su hash. Lo que no
// se puede validar se descarta. Los temporales viven en iconos/ y se borran siempre.
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { FaviconFetcher } from "./favicon.ts";
import { IconError } from "./icon-error.ts";
import type { IconStore } from "./icon-store.ts";
import { MAX_ICON_BYTES, checkPng, sniffImage } from "./png.ts";
import type { ImageTools } from "./platform/image-tools.ts";
import { findSteamIcon, steamAppId } from "./platform/steam.ts";
import { createUrlShortcutReader } from "./url-shortcut.ts";

/** Tope de una imagen subida desde el panel (antes de convertirla). */
export const MAX_UPLOAD_BYTES = 512 * 1024;
/** Tope de un ícono de la caché de Steam. */
const MAX_STEAM_BYTES = 1024 * 1024;

export type IconRequest =
  | { source: "app"; target: string }
  | { source: "steam"; url: string }
  | { source: "web"; url: string }
  | { source: "upload"; data: Buffer };

export interface IconSourcesDeps {
  store: IconStore;
  /** Ausente en macOS y Linux: solo PNG ya válidos. */
  tools?: ImageTools;
  fetchFavicon: FaviconFetcher;
  /** Solo las pruebas lo cambian. */
  findSteamIcon?: (steamDir: string, appId: string) => string | null;
  /** Solo las pruebas lo cambian: los bytes de un .url (por defecto, el disco, con tope y plazo). */
  readUrlBytes?: (path: string) => Promise<Buffer>;
}

export interface IconSources {
  /** Hash de la imagen guardada. Rechaza con IconError. Una a la vez (si no, busy). */
  obtain(request: IconRequest): Promise<string>;
}

/** Los bytes de `path` si existe y no pasa de `max`; si no, null. */
function readCapped(path: string, max: number): Buffer | null {
  try {
    if (statSync(path).size > max) return null;
    return readFileSync(path);
  } catch {
    return null;
  }
}

export function createIconSources(deps: IconSourcesDeps): IconSources {
  const { store } = deps;
  const findSteam = deps.findSteamIcon ?? ((dir: string, appId: string) => findSteamIcon(dir, appId));
  // Una por IconSources: si un .url quedó colgado en una unidad de red, el siguiente es busy.
  const readUrlShortcut = createUrlShortcutReader(deps.readUrlBytes ? { readBytes: deps.readUrlBytes } : {});
  let running = false;

  /** Corre `fn` con temporales propios dentro de iconos/ y los borra pase lo que pase. */
  async function withTemps<T>(count: number, fn: (paths: string[]) => Promise<T>): Promise<T> {
    const paths = Array.from({ length: count }, () => store.tempPath());
    try {
      return await fn(paths);
    } finally {
      for (const path of paths) rmSync(path, { force: true });
    }
  }

  /** Lo que escribió la herramienta: solo se guarda si es un PNG válido y chico. */
  function storeOutput(out: string): string {
    const bytes = readCapped(out, MAX_ICON_BYTES);
    if (bytes === null || !checkPng(bytes).ok) throw new IconError("invalid_image");
    return store.put(bytes);
  }

  function requireTools(code: "unsupported" | "convert_unsupported"): ImageTools {
    if (!deps.tools) throw new IconError(code);
    return deps.tools;
  }

  /** Bytes de cualquier origen → PNG guardado (tal cual si ya es válido; si no, convertido). */
  async function fromBytes(bytes: Buffer): Promise<string> {
    const kind = sniffImage(bytes);
    if (kind === null) throw new IconError("invalid_image");
    if (kind === "png") {
      const check = checkPng(bytes);
      if (check.ok) return store.put(bytes);
      if (check.reason === "invalid") throw new IconError("invalid_image");
    }
    const tools = requireTools("convert_unsupported");
    return withTemps(2, async ([input, out]) => {
      writeFileSync(input!, bytes, { flag: "wx" });
      await tools.convertImage(input!, kind === "ico" ? "ico" : "other", out!);
      return storeOutput(out!);
    });
  }

  async function obtainNow(request: IconRequest): Promise<string> {
    switch (request.source) {
      case "upload":
        if (request.data.length > MAX_UPLOAD_BYTES) throw new IconError("too_large");
        return fromBytes(request.data);
      case "web": {
        let bytes: Buffer;
        try {
          bytes = await deps.fetchFavicon(request.url);
        } catch (err) {
          throw err instanceof IconError ? err : new IconError("http_error");
        }
        return fromBytes(bytes);
      }
      case "app": {
        const tools = requireTools("unsupported");
        if (/\.url$/i.test(request.target)) {
          // Se lee en node (nada de PowerShell), asíncrono y con plazo: Steam o el IconFile, con las reglas de siempre.
          const shortcut = await readUrlShortcut(request.target);
          if (shortcut.kind === "steam") return fromSteam(shortcut.appId);
          return withTemps(1, async ([out]) => {
            await tools.extractIconFile(shortcut.path, shortcut.index, out!);
            return storeOutput(out!);
          });
        }
        return withTemps(1, async ([out]) => {
          await tools.extractFileIcon(request.target, out!);
          return storeOutput(out!);
        });
      }
      case "steam": {
        const appId = steamAppId(request.url);
        if (appId === null) throw new IconError("bad_target");
        return fromSteam(appId);
      }
    }
  }

  /** Ícono de la caché local de Steam para `appId`. */
  async function fromSteam(appId: string): Promise<string> {
    const tools = requireTools("unsupported");
    const steamDir = await tools.steamDir();
    if (steamDir === null) throw new IconError("not_found");
    const file = findSteam(steamDir, appId);
    const bytes = file === null ? null : readCapped(file, MAX_STEAM_BYTES);
    if (bytes === null) throw new IconError("not_found");
    return fromBytes(bytes);
  }

  return {
    async obtain(request) {
      if (running) throw new IconError("busy");
      running = true;
      try {
        return await obtainNow(request);
      } finally {
        running = false;
      }
    },
  };
}

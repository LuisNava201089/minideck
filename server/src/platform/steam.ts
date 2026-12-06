// Ícono de un juego de Steam desde la caché local (appcache\librarycache).
// Solo lee archivos: nunca abre Steam ni hace red. El appid sale únicamente de
// steam://rungameid/<dígitos>, así que nunca puede armar una ruta fuera de la caché.
import { readdirSync, statSync } from "node:fs";
import { win32 } from "node:path";

export interface SteamFs {
  isFile(path: string): boolean;
  /** Nombres de la carpeta; [] si no existe. */
  list(dir: string): string[];
}

export const nodeSteamFs: SteamFs = {
  isFile(path) {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  list(dir) {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  },
};

const APP_ID_RE = /^\d{1,10}$/;

/** El appid de steam://rungameid/<1 a 10 dígitos>[/], o null para cualquier otra cosa. */
export function steamAppId(target: string): string | null {
  const match = /^steam:\/\/rungameid\/(\d{1,10})\/?$/.exec(target);
  return match ? match[1]! : null;
}

/**
 * Ruta del ícono del juego en la caché, o null. Formato viejo:
 * librarycache\<appid>_icon.jpg. Nuevo: librarycache\<appid>\<sha1>.jpg.
 */
export function findSteamIcon(steamDir: string, appId: string, fs: SteamFs = nodeSteamFs): string | null {
  if (!APP_ID_RE.test(appId)) return null;
  const cache = win32.join(steamDir, "appcache", "librarycache");
  const old = win32.join(cache, `${appId}_icon.jpg`);
  if (fs.isFile(old)) return old;
  const dir = win32.join(cache, appId);
  const name = fs.list(dir).find((entry) => /^[0-9a-f]{40}\.jpg$/i.test(entry));
  if (name === undefined) return null;
  const path = win32.join(dir, name);
  return fs.isFile(path) ? path : null;
}

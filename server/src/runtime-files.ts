// Archivos que existen solo mientras MiniDeck corre, en la carpeta de datos:
// - minideck.pid.local.json: quién está corriendo (una sola instancia, autostart:stop).
// - panel-url.local.json: la URL del panel con su token (npm run abrir-panel),
//   legible solo por el usuario actual. Nunca se imprime ni va al log.
// Los dos se borran al cerrar, y solo si siguen siendo los de este proceso.
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PANEL_URL_FILE, PANEL_URL_TMP_FILE, PID_FILE } from "./data-files.ts";
import type { Platform } from "./platform/index.ts";

export interface PidRecord {
  pid: number;
  /** Date.now() al arrancar: si es anterior al arranque del equipo, el PID ya no es el nuestro. */
  startedAt: number;
  /** true si lo levantó la tarea programada (--autostart). */
  autostart: boolean;
  /**
   * Hora de inicio del propio proceso (ms desde 1970), para confirmar que el
   * PID sigue siendo este proceso y no otro que heredó el número (C8). Falta en
   * los registros viejos: entonces el PID nunca se da por confirmado.
   */
  processStart?: number;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** No es secreto: escritura normal. */
export function writePidFile(dir: string, record: PidRecord): void {
  writeFileSync(join(dir, PID_FILE), JSON.stringify(record));
}

/**
 * El PID guardado, o null si falta o no tiene la forma exacta. Lee también el
 * formato viejo (sin processStart); una hora rota se descarta, como en el viejo.
 */
export function readPidRecord(dir: string): PidRecord | null {
  const value = readJson(join(dir, PID_FILE));
  if (!isRecord(value)) return null;
  const { pid, startedAt, autostart, processStart } = value;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return null;
  if (typeof autostart !== "boolean") return null;
  if (typeof processStart !== "number" || !Number.isFinite(processStart) || processStart <= 0) {
    return { pid, startedAt, autostart };
  }
  return { pid, startedAt, autostart, processStart };
}

/** Borra el archivo de PID si es de `pid` (o si está roto). */
export function removePidFile(dir: string, pid: number): void {
  const record = readPidRecord(dir);
  if (record !== null && record.pid !== pid) return;
  rmSync(join(dir, PID_FILE), { force: true });
}

/** true si el registro es de este arranque del equipo (antes de reiniciar, el PID puede ser de cualquiera). */
export function isFresh(record: PidRecord, now: number, uptimeMs: number): boolean {
  return record.startedAt > now - uptimeMs;
}

/** http://127.0.0.1:<puerto>/<token base64url de 43>/ y nada más. */
const PANEL_URL_RE = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/[A-Za-z0-9_-]{43}\/$/;

/** `text` si es exactamente una URL de panel; si no, null. Así un archivo plantado no abre otra cosa. */
export function validPanelUrl(text: string): string | null {
  const match = PANEL_URL_RE.exec(text);
  if (!match) return null;
  const port = Number(match[1]);
  return port >= 1 && port <= 65535 ? text : null;
}

/**
 * Escribe la URL en un temporal privado (writePrivateFile: icacls en Windows)
 * y lo renombra encima del anterior: el archivo final nunca existe sin
 * restricción ni a medias.
 */
export function writePanelUrl(dir: string, url: string, platform: Platform, warn: (line: string) => void): void {
  const tmp = join(dir, PANEL_URL_TMP_FILE);
  rmSync(tmp, { force: true });
  platform.writePrivateFile(tmp, JSON.stringify({ url }), warn);
  renameSync(tmp, join(dir, PANEL_URL_FILE));
}

/** La URL guardada si pasa la validación; si no, null. */
export function readPanelUrl(dir: string): string | null {
  const value = readJson(join(dir, PANEL_URL_FILE));
  if (!isRecord(value) || typeof value.url !== "string") return null;
  return validPanelUrl(value.url);
}

/** Borra el archivo. Con `url`, solo si guarda esa misma (no la de otro arranque). */
export function removePanelUrl(dir: string, url?: string): void {
  if (url !== undefined) {
    const value = readJson(join(dir, PANEL_URL_FILE));
    if (isRecord(value) && value.url !== url) return;
  }
  rmSync(join(dir, PANEL_URL_FILE), { force: true });
}

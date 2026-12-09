// Los archivos que MiniDeck deja en su carpeta de datos. Única lista: la usan
// la guarda de carpeta ajena (preparePrivateDir) y la migración (--migrate-from).
// Sin dependencias: la importan también los módulos de src/platform/.

export const CONFIG_FILE = "config.local.json";
export const BUTTONS_FILE = "buttons.local.json";
export const OBS_FILE = "obs.local.json";
/** Respaldo de la versión 1 de los botones. Ignorado por git (*.bak.json). */
export const BUTTONS_BACKUP_FILE = "buttons.local.v1.bak.json";
/** Cuántos respaldos v1 numerados genera como máximo el servidor. */
export const BUTTONS_BACKUP_MAX = 100;
/** Lo anterior a cada guardado del panel. Ignorado por git (*.bak.json). */
export const PANEL_BACKUP_FILE = "buttons.local.bak.json";
/** Intermedio de la migración v1 de los botones. Ignorado por git (*.local.json). */
export const BUTTONS_TMP_FILE = "buttons.tmp.local.json";
/** Intermedio del guardado del panel. Ignorado por git (*.local.json). */
export const PANEL_TMP_FILE = "buttons.panel.tmp.local.json";
/** Subcarpeta de trabajo de --migrate-from. Si existe, el servidor no arranca. */
export const MIGRATING_DIR = ".migrando";
/**
 * Subcarpeta con las imágenes de los botones: solo <sha256>.png y temporales
 * tmp-<hex>.part. --migrate-from copia las imágenes (nunca los temporales)
 * pasando por .migrando/iconos/.
 */
export const ICON_IMAGES_DIR = "iconos";
/** Subcarpeta del log (logger a archivo). Solo minideck.log y sus rotaciones .1 y .2. */
export const LOGS_DIR = "logs";
/** Log actual dentro de logs/. Los viejos: minideck.log.1, minideck.log.2. */
export const LOG_FILE = "minideck.log";
/** PID del servidor en marcha (una sola instancia, autostart:stop). Ignorado por git (*.local.json). */
export const PID_FILE = "minideck.pid.local.json";
/** URL del panel con su token (npm run abrir-panel). Solo el usuario actual. Ignorado por git. */
export const PANEL_URL_FILE = "panel-url.local.json";
/** Intermedio de PANEL_URL_FILE. Ignorado por git (*.local.json). */
export const PANEL_URL_TMP_FILE = "panel-url.tmp.local.json";
/** Nombre de una imagen guardada: el sha256 (hex en minúsculas) de sus bytes. */
export const ICON_IMAGE_FILE_RE = /^[0-9a-f]{64}\.png$/;
/** Temporal de una imagen a medio escribir. */
export const ICON_TMP_FILE_RE = /^tmp-[0-9a-f]{16,64}\.part$/;

/**
 * true si hay una migración a medias en `dir`. Con lstat, sin seguir
 * enlaces: un junction roto llamado .migrando también cuenta.
 */
export function migrationPending(dir: string, lstat: (path: string) => unknown, join: (a: string, b: string) => string): boolean {
  try {
    lstat(join(dir, MIGRATING_DIR));
    return true;
  } catch (err) {
    // Solo "no existe" deja arrancar; cualquier otra duda bloquea.
    return (err as { code?: string }).code !== "ENOENT";
  }
}

/** Nombre del respaldo v1 número `n` (1 = sin número). */
export function buttonsBackupName(n: number): string {
  return n === 1 ? BUTTONS_BACKUP_FILE : BUTTONS_BACKUP_FILE.replace(".bak.", `.${n}.bak.`);
}

const BACKUPS = Array.from({ length: BUTTONS_BACKUP_MAX }, (_, i) => buttonsBackupName(i + 1));

/**
 * Lo que se migra, en el orden en que se mueve: config.local.json al último
 * (es la marca de que la migración terminó). Nunca temporales ni ejemplos.
 */
export const MIGRATED_FILES: readonly string[] = [BUTTONS_FILE, OBS_FILE, PANEL_BACKUP_FILE, ...BACKUPS, CONFIG_FILE];

/** Lo que vive solo mientras corre (o en cada arranque): nunca se migra. */
const RUNTIME_FILES: readonly string[] = [PID_FILE, PANEL_URL_FILE, PANEL_URL_TMP_FILE];

const ALLOWED: readonly string[] = [...MIGRATED_FILES, BUTTONS_TMP_FILE, PANEL_TMP_FILE, ...RUNTIME_FILES];

/** Lo que puede haber en logs/: el log y sus rotaciones (ver src/logger.ts). */
const LOG_NAMES: readonly string[] = [LOG_FILE, `${LOG_FILE}.1`, `${LOG_FILE}.2`];

/**
 * Cómo compara nombres el sistema (Platform.fileNameKey): dos nombres son el
 * mismo si dan la misma clave. La guarda y la migración usan siempre esta.
 */
export type NameKey = (name: string) => string;

function isListed(list: readonly string[], name: string, key: NameKey): boolean {
  const wanted = key(name);
  return list.some((listed) => key(listed) === wanted);
}

/** true si `name` es un archivo de MiniDeck en la raíz de la carpeta de datos (incluidos los de ejecución y temporales). */
export function isDataFileName(name: string, key: NameKey): boolean {
  return isListed(ALLOWED, name, key);
}

/** true si `name` es un archivo de MiniDeck dentro de logs/. */
export function isLogFileName(name: string, key: NameKey): boolean {
  return isListed(LOG_NAMES, name, key);
}

/** true si `name` es un archivo migrable (lo único que puede haber suelto en .migrando/). */
export function isMigratedFileName(name: string, key: NameKey): boolean {
  return isListed(MIGRATED_FILES, name, key);
}

/** Tipo de una entrada de carpeta. "other": enlace, junction u otra cosa. */
export type EntryKind = "file" | "dir" | "other";

/** Lista una carpeta: nombre y tipo de cada entrada, sin seguir enlaces. */
export type ListDir = (dir: string) => { name: string; kind: EntryKind }[];

const FOREIGN =
  "La carpeta de datos tiene archivos que no son de MiniDeck: no se toca. " +
  "Usa una carpeta vacía o la de MiniDeck.";

/**
 * Error (sin rutas ni nombres) si `dir` tiene algo fuera de la lista: solo
 * archivos de MiniDeck y la subcarpeta de migración, que a su vez solo puede
 * tener archivos migrables. `list` y `join` vienen de quien llama.
 */
export function assertOnlyMiniDeckFiles(
  dir: string,
  list: ListDir,
  join: (a: string, b: string) => string,
  key: NameKey,
): void {
  for (const entry of list(dir)) {
    if (key(entry.name) === key(MIGRATING_DIR)) {
      if (entry.kind !== "dir") throw new Error(FOREIGN);
      assertOnlyMigratedFiles(join(dir, entry.name), list, join, key);
      continue;
    }
    if (key(entry.name) === key(ICON_IMAGES_DIR)) {
      if (entry.kind !== "dir") throw new Error(FOREIGN);
      assertOnlyIconFiles(join(dir, entry.name), list, key);
      continue;
    }
    if (key(entry.name) === key(LOGS_DIR)) {
      if (entry.kind !== "dir") throw new Error(FOREIGN);
      assertOnlyListed(join(dir, entry.name), LOG_NAMES, list, key);
      continue;
    }
    if (entry.kind !== "file" || !isListed(ALLOWED, entry.name, key)) throw new Error(FOREIGN);
  }
}

/** Error si `dir` tiene algo que no sea un archivo de `names`. */
function assertOnlyListed(dir: string, names: readonly string[], list: ListDir, key: NameKey): void {
  for (const entry of list(dir)) {
    if (entry.kind !== "file" || !isListed(names, entry.name, key)) throw new Error(FOREIGN);
  }
}

/**
 * true si `name` es un archivo propio de iconos/. Se compara la clave del
 * sistema contra la clave de la forma canónica (minúsculas): en Windows
 * "ABC….PNG" es el mismo archivo; en macOS y Linux no.
 */
export function isIconImagesEntry(name: string, key: NameKey): boolean {
  const lower = name.toLowerCase();
  if (key(name) !== key(lower)) return false;
  return ICON_IMAGE_FILE_RE.test(lower) || ICON_TMP_FILE_RE.test(lower);
}

/** Error si iconos/ tiene algo que no sea una imagen por hash o un temporal. */
function assertOnlyIconFiles(dir: string, list: ListDir, key: NameKey): void {
  for (const entry of list(dir)) {
    if (entry.kind !== "file" || !isIconImagesEntry(entry.name, key)) throw new Error(FOREIGN);
  }
}

/**
 * Error si la subcarpeta de migración tiene algo que no sea un archivo
 * migrable o la subcarpeta iconos/ con solo imágenes <sha256>.png. Ahí la
 * migración escribe siempre en minúsculas: a diferencia de iconos/ de la
 * carpeta de datos, no se aceptan mayúsculas (ni en Windows) ni temporales.
 */
export function assertOnlyMigratedFiles(
  dir: string,
  list: ListDir,
  join: (a: string, b: string) => string,
  key: NameKey,
): void {
  for (const entry of list(dir)) {
    if (key(entry.name) === key(ICON_IMAGES_DIR)) {
      if (entry.kind !== "dir") throw new Error(FOREIGN);
      for (const image of list(join(dir, entry.name))) {
        if (image.kind !== "file" || !ICON_IMAGE_FILE_RE.test(image.name)) throw new Error(FOREIGN);
      }
      continue;
    }
    if (entry.kind !== "file" || !isListed(MIGRATED_FILES, entry.name, key)) throw new Error(FOREIGN);
  }
}

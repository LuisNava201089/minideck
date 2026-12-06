import { constants, copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BUTTONS_BACKUP_FILE,
  BUTTONS_BACKUP_MAX,
  BUTTONS_FILE,
  BUTTONS_TMP_FILE,
  buttonsBackupName,
} from "./data-files.ts";
import { fileStep } from "./errors.ts";
import { ICON_HASH_RE } from "./icon-store.ts";
import { ICON_NAME_RE, isKnownIcon, resolveIcon } from "./icons.ts";
import { MIC_OPS } from "./platform/mic.ts";
import type { MicOp } from "./platform/mic.ts";

export { BUTTONS_BACKUP_FILE, BUTTONS_FILE };
export const BUTTONS_EXAMPLE_FILE = "buttons.example.json";

export const MEDIA_KEYS = ["playpause", "next", "prev", "volup", "voldown", "mute"] as const;
export type MediaKey = (typeof MEDIA_KEYS)[number];

/** Operaciones de OBS. scene lleva "name"; mute-toggle lleva "input". */
export const OBS_OPS = [
  "stream-start",
  "stream-stop",
  "stream-toggle",
  "record-start",
  "record-stop",
  "record-toggle",
  "record-pause",
  "record-resume",
  "record-pause-toggle",
  "scene",
  "mute-toggle",
] as const;
export type ObsOp = (typeof OBS_OPS)[number];
export type ObsOutputOp = Exclude<ObsOp, "scene" | "mute-toggle">;

export type ObsAction =
  | { type: "obs"; op: ObsOutputOp }
  | { type: "obs"; op: "scene"; name: string }
  | { type: "obs"; op: "mute-toggle"; input: string };

/** Largo máximo de un nombre de escena o de input de OBS. */
export const MAX_OBS_NAME = 256;

/** Mute del micrófono por defecto del equipo. */
export type MicAction = { type: "mic"; op: MicOp };

/** Largo máximo (en unidades UTF-16, como String#length) del texto de una acción text. */
export const MAX_TEXT = 256;

/**
 * Lo que no puede ir en el texto de una acción text: caracteres de control
 * (C0, DEL y C1: así no hay Enter, tabulador ni nulo), separadores de línea
 * Unicode y sustitutos UTF-16 (todo lo que está fuera del plano básico, como
 * los emojis: la librería de teclado los corta y saldrían mal). Sin la bandera
 * "u" la expresión mira unidades UTF-16, así que un sustituto suelto también cae.
 */
const NOT_TYPABLE_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/;

/** Texto que una acción text puede escribir: 1 a MAX_TEXT caracteres escribibles. Nunca se recorta. */
export function isTypableText(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= MAX_TEXT && !NOT_TYPABLE_RE.test(value);
}

/** Acciones sueltas: todo menos multi. */
export type SimpleAction =
  | { type: "hotkey"; keys: string[] }
  | { type: "open"; target: string; admin?: boolean }
  | { type: "url"; url: string }
  | { type: "media"; key: MediaKey }
  /** Escribe `text` tal cual en la ventana con el foco. Nunca lleva Enter. */
  | { type: "text"; text: string }
  | { type: "shell"; cmd: string }
  | ObsAction
  | MicAction;

export type MultiStep = SimpleAction | { wait: number };

export type Action = SimpleAction | { type: "multi"; steps: MultiStep[] };

export interface Button {
  id: string;
  label: string;
  color: string;
  /**
   * Nombre de un ícono de icons/index.json. Sin él, el cliente recibe el ícono
   * por defecto de la acción. Un nombre que no está en el set se tolera al leer
   * el archivo (el cliente recibe el por defecto) pero nunca se puede guardar.
   */
  icon?: string;
  /**
   * Hash (sha256) de una imagen de iconos/. Va separado de `icon`: en el
   * cliente la imagen gana a `icon`, y `icon` al genérico. Al leer el archivo
   * se tolera un hash sin archivo (el cliente usa `icon`); al guardar, no.
   */
  iconImage?: string;
  action: Action;
}

/** Botón que abre un sub-grupo en el cliente. No se puede presionar. */
export interface Folder {
  id: string;
  label: string;
  color: string;
  /** Igual que en Button. */
  icon?: string;
  /** Igual que en Button. */
  iconImage?: string;
  type: "folder";
  buttons: DeckItem[];
  /**
   * "obs-scenes": carpeta sin botones propios que el cliente llena con las
   * escenas que manda obsState. Se presiona con { press, id, scene }.
   */
  source?: "obs-scenes";
}

export type DeckItem = Button | Folder;

export interface Profile {
  id: string;
  name: string;
  buttons: DeckItem[];
}

export function isFolder(item: DeckItem): item is Folder {
  return "type" in item && item.type === "folder";
}

/** Lo único que ve el cliente: nunca se le manda la acción. */
/** Qué parte del estado de OBS refleja un botón (para pintarlo en el cliente). */
export type ObsKind = "stream" | "record" | "pause" | "scene" | "mute";

export interface PublicButton {
  id: string;
  label: string;
  color: string;
  /** Ícono ya resuelto: el elegido o el por defecto de la acción. Siempre está en el set. */
  icon: string;
  /** Hash de la imagen, solo si el archivo existe. El cliente la pide con { type: "iconImage", hash }. */
  iconImage?: string;
  type?: "folder" | "multi";
  /** Solo en carpetas especiales. */
  source?: "obs-scenes";
  /** Solo en botones de OBS. Nunca lleva la configuración de conexión. */
  obs?: ObsKind;
  /** Con obs "scene": la escena que pone. */
  scene?: string;
  /** Con obs "mute": la clave del input en obsState.muted. */
  input?: string;
  /** Solo en botones de mic: reflejan micState. */
  mic?: true;
  /** Solo en carpetas. */
  buttons?: PublicButton[];
  /** Solo en multi: cuántas acciones ejecuta (las esperas no cuentan). */
  steps?: number;
}

export interface PublicProfile {
  id: string;
  name: string;
  buttons: PublicButton[];
}

const ID_RE = /^[a-z0-9_-]{1,64}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
/**
 * Qué hacer con un "icon" que tiene buen formato pero no está en el set:
 * "strict" (guardar, probar) lo rechaza; "lenient" (leer el archivo) lo deja
 * pasar y el cliente recibe el ícono por defecto.
 */
export type IconMode = "strict" | "lenient";
/**
 * true si existe la imagen de ese hash. En "strict" un iconImage tiene que
 * existir; sin comprobador no vale ninguno. En "lenient" no se mira.
 */
export type ImageCheck = (hash: string) => boolean;
const MAX_BUTTONS = 256;
export const MAX_PROFILES = 16;
/** Carpetas dentro de carpetas: como mucho tres niveles bajo el perfil. */
export const MAX_FOLDER_DEPTH = 3;
export const MAX_STEPS = 20;
export const MAX_WAIT_MS = 10_000;

/** Modificadores aceptados en hotkey → nombre que entiende la librería de teclado. */
export const MODIFIERS: Readonly<Record<string, string>> = {
  ctrl: "control",
  control: "control",
  alt: "alt",
  option: "alt",
  shift: "shift",
  win: "command",
  cmd: "command",
  command: "command",
  meta: "command",
  super: "command",
};

const NAMED_KEYS: Record<string, string> = {
  enter: "enter",
  return: "enter",
  tab: "tab",
  esc: "escape",
  escape: "escape",
  space: "space",
  backspace: "backspace",
  delete: "delete",
  del: "delete",
  insert: "insert",
  home: "home",
  end: "end",
  pageup: "pageup",
  pagedown: "pagedown",
  up: "up",
  down: "down",
  left: "left",
  right: "right",
  printscreen: "printscreen",
  capslock: "capslock",
};

/** Lista blanca: nombre en el JSON → nombre para la librería. null si no se permite. */
export function resolveKey(name: string): string | null {
  if (/^[a-z0-9]$/.test(name)) return name;
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(name)) return name;
  if (Object.hasOwn(NAMED_KEYS, name)) return NAMED_KEYS[name] ?? null;
  if (Object.hasOwn(MODIFIERS, name)) return MODIFIERS[name] ?? null;
  return null;
}

export function isModifier(name: string): boolean {
  return Object.hasOwn(MODIFIERS, name);
}

const URL_PROTOCOLS: readonly string[] = ["http:", "https:", "steam:"];

/** Solo http, https y steam. Devuelve la URL normalizada o null. */
export function normalizeUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!URL_PROTOCOLS.includes(url.protocol)) return null;
  if (url.protocol === "steam:") {
    // En una URL steam:// el parser deja comillas sin codificar y borra saltos
    // de línea en silencio. Esa cadena llega a la línea de comandos del programa
    // asociado, así que no se admite nada que pueda partir argumentos.
    if (/[\s"'\\\u0000-\u001f\u007f]/.test(value)) return null;
    if (!url.href.startsWith("steam://")) return null;
  }
  return url.href;
}

function hasControlChars(value: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAction(raw: unknown, where: string): Action {
  if (!isRecord(raw)) throw new Error(`${where}: "action" debe ser un objeto`);

  switch (raw.type) {
    case "hotkey": {
      const keys = raw.keys;
      if (!Array.isArray(keys) || keys.length < 1 || keys.length > 5) {
        throw new Error(`${where}: hotkey necesita "keys" con 1 a 5 teclas`);
      }
      const names: string[] = [];
      for (const key of keys) {
        if (typeof key !== "string" || resolveKey(key.toLowerCase()) === null) {
          throw new Error(`${where}: tecla no permitida en hotkey`);
        }
        names.push(key.toLowerCase());
      }
      // Todas menos la última deben ser modificadores: ["ctrl", "shift", "s"].
      if (!names.slice(0, -1).every(isModifier)) {
        throw new Error(`${where}: en hotkey solo la última tecla puede no ser un modificador`);
      }
      return { type: "hotkey", keys: names };
    }
    case "open": {
      const target = raw.target;
      if (typeof target !== "string" || target.length < 1 || target.length > 1024) {
        throw new Error(`${where}: open necesita "target"`);
      }
      // Sin guion inicial (se leería como opción del programa que abre) ni
      // caracteres de control.
      if (target.startsWith("-") || hasControlChars(target)) {
        throw new Error(`${where}: "target" inválido`);
      }
      const admin = raw.admin;
      if (admin !== undefined && typeof admin !== "boolean") {
        throw new Error(`${where}: open "admin" debe ser true o false`);
      }
      return admin === true ? { type: "open", target, admin: true } : { type: "open", target };
    }
    case "url": {
      const url = typeof raw.url === "string" ? normalizeUrl(raw.url) : null;
      if (url === null) throw new Error(`${where}: "url" debe ser http://, https:// o steam://`);
      return { type: "url", url };
    }
    case "media": {
      const key = raw.key;
      if (typeof key !== "string" || !(MEDIA_KEYS as readonly string[]).includes(key)) {
        throw new Error(`${where}: media "key" debe ser uno de ${MEDIA_KEYS.join("|")}`);
      }
      return { type: "media", key: key as MediaKey };
    }
    case "text": {
      // Se guarda exacto: ni trim ni normalización (el espacio final importa).
      if (!isTypableText(raw.text)) {
        throw new Error(
          `${where}: text necesita "text" con 1 a ${MAX_TEXT} caracteres, sin saltos de línea, tabuladores, caracteres de control ni emojis`,
        );
      }
      return { type: "text", text: raw.text };
    }
    case "shell": {
      const cmd = raw.cmd;
      if (typeof cmd !== "string" || cmd.length < 1 || cmd.length > 4096) {
        throw new Error(`${where}: shell necesita "cmd"`);
      }
      return { type: "shell", cmd };
    }
    case "obs":
      return parseObs(raw, where);
    case "mic": {
      const op = raw.op;
      if (typeof op !== "string" || !(MIC_OPS as readonly string[]).includes(op)) {
        throw new Error(`${where}: mic "op" debe ser uno de ${MIC_OPS.join("|")}`);
      }
      return { type: "mic", op: op as MicOp };
    }
    case "multi":
      return parseMulti(raw.steps, where);
    default:
      throw new Error(`${where}: tipo de action desconocido`);
  }
}

/** Nombre de escena o input de OBS: 1 a MAX_OBS_NAME caracteres, sin caracteres de control. */
export function isObsName(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= MAX_OBS_NAME && !hasControlChars(value);
}

function parseObs(raw: Record<string, unknown>, where: string): ObsAction {
  const op = raw.op;
  if (typeof op !== "string" || !(OBS_OPS as readonly string[]).includes(op)) {
    throw new Error(`${where}: obs "op" debe ser uno de ${OBS_OPS.join("|")}`);
  }
  if (op === "scene") {
    if (!isObsName(raw.name)) throw new Error(`${where}: obs scene necesita "name" (1 a ${MAX_OBS_NAME} caracteres)`);
    return { type: "obs", op, name: raw.name };
  }
  if (op === "mute-toggle") {
    if (!isObsName(raw.input)) {
      throw new Error(`${where}: obs mute-toggle necesita "input" (1 a ${MAX_OBS_NAME} caracteres)`);
    }
    return { type: "obs", op, input: raw.input };
  }
  return { type: "obs", op: op as ObsOutputOp };
}

function parseMulti(raw: unknown, where: string): Action {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_STEPS) {
    throw new Error(`${where}: multi necesita "steps" con 1 a ${MAX_STEPS} pasos`);
  }
  const steps = raw.map((step: unknown, index: number): MultiStep => {
    const at = `${where}, paso #${index + 1}`;
    if (!isRecord(step)) throw new Error(`${at}: debe ser un objeto`);
    if (step.wait !== undefined) {
      const wait = step.wait;
      if (step.type !== undefined) throw new Error(`${at}: es una acción o una espera, no ambas`);
      if (typeof wait !== "number" || !Number.isInteger(wait) || wait < 1 || wait > MAX_WAIT_MS) {
        throw new Error(`${at}: "wait" debe ser un entero entre 1 y ${MAX_WAIT_MS} (ms)`);
      }
      return { wait };
    }
    // Se mira antes de validar la acción: así no hay recursión posible.
    if (step.type === "multi") throw new Error(`${at}: no se permite multi dentro de multi`);
    return parseAction(step, at) as SimpleAction;
  });
  if (steps.every((step) => "wait" in step)) {
    throw new Error(`${where}: multi necesita al menos una acción`);
  }
  return { type: "multi", steps };
}

interface Header {
  id: string;
  label: string;
  color: string;
  icon?: string;
  iconImage?: string;
}

/** Cómo se valida: modo de íconos y, en strict, qué imágenes existen. */
interface ParseMode {
  icons: IconMode;
  images?: ImageCheck;
}

function parseIconImage(value: unknown, where: string, mode: ParseMode): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !ICON_HASH_RE.test(value)) {
    throw new Error(`${where}: "iconImage" debe ser un sha256 (64 caracteres hex en minúsculas)`);
  }
  if (mode.icons === "strict" && !(mode.images?.(value) ?? false)) {
    throw new Error(`${where}: "iconImage" no está en la carpeta de imágenes; vuelve a obtenerla o quítala`);
  }
  return value;
}

function parseHeader(item: Record<string, unknown>, where: string, seen: Set<string>, mode: ParseMode): Header {
  const header = parseBaseHeader(item, where, seen, mode.icons);
  const iconImage = parseIconImage(item.iconImage, where, mode);
  return iconImage === undefined ? header : { ...header, iconImage };
}

function parseBaseHeader(item: Record<string, unknown>, where: string, seen: Set<string>, icons: IconMode): Header {
  const { id, label, color, icon } = item;
  if (typeof id !== "string" || !ID_RE.test(id)) {
    throw new Error(`${where}: "id" debe cumplir ${ID_RE.source}`);
  }
  if (seen.has(id)) throw new Error(`${where}: "id" repetido`);
  seen.add(id);

  if (typeof label !== "string" || label.length < 1 || label.length > 64) {
    throw new Error(`${where}: "label" debe tener entre 1 y 64 caracteres`);
  }
  if (typeof color !== "string" || !COLOR_RE.test(color)) {
    throw new Error(`${where}: "color" debe ser #RRGGBB`);
  }
  if (icon === undefined) return { id, label, color };
  if (typeof icon !== "string" || !ICON_NAME_RE.test(icon)) {
    throw new Error(`${where}: "icon" debe cumplir ${ICON_NAME_RE.source}`);
  }
  if (icons === "strict" && !isKnownIcon(icon)) {
    throw new Error(`${where}: "icon" no es un ícono del set; elige uno de la lista o "Por defecto"`);
  }
  return { id, label, color, icon };
}

/**
 * Lista de botones y carpetas. `seen` es compartido por todo el archivo: el
 * cliente presiona por id, así que no pueden repetirse entre perfiles.
 */
function parseItems(raw: unknown[], prefix: string, depth: number, seen: Set<string>, mode: ParseMode): DeckItem[] {
  return raw.map((item: unknown, index: number): DeckItem => {
    const where = `${prefix}botón #${index + 1}`;
    if (!isRecord(item)) throw new Error(`${where}: debe ser un objeto`);
    const header = parseHeader(item, where, seen, mode);
    if (seen.size > MAX_BUTTONS) throw new Error(`máximo ${MAX_BUTTONS} botones`);

    if (item.type === undefined) return { ...header, action: parseAction(item.action, where) };
    if (item.type === "obs-scenes") {
      if (item.action !== undefined || item.buttons !== undefined) {
        throw new Error(`${where}: una carpeta obs-scenes se llena sola: sin "action" ni "buttons"`);
      }
      if (depth >= MAX_FOLDER_DEPTH) {
        throw new Error(`${where}: máximo ${MAX_FOLDER_DEPTH} niveles de carpetas`);
      }
      return { ...header, type: "folder", source: "obs-scenes", buttons: [] };
    }
    if (item.type !== "folder") throw new Error(`${where}: tipo de botón desconocido`);
    if (item.action !== undefined) throw new Error(`${where}: una carpeta no lleva "action"`);
    if (!Array.isArray(item.buttons)) throw new Error(`${where}: folder necesita la lista "buttons"`);
    if (depth >= MAX_FOLDER_DEPTH) {
      throw new Error(`${where}: máximo ${MAX_FOLDER_DEPTH} niveles de carpetas`);
    }
    return { ...header, type: "folder", buttons: parseItems(item.buttons, `${where} > `, depth + 1, seen, mode) };
  });
}

/** Valida el formato de la versión 1 (lista plana). Lanza Error con el motivo. */
export function parseButtons(raw: unknown, icons: IconMode = "strict", images?: ImageCheck): Button[] {
  if (!isRecord(raw) || !Array.isArray(raw.buttons)) {
    throw new Error('se esperaba un objeto con la lista "buttons"');
  }
  const items = parseItems(raw.buttons, "", 0, new Set(), { icons, images });
  if (items.some(isFolder)) throw new Error("las carpetas requieren la versión 2");
  return items as Button[];
}

/**
 * Valida el formato de la versión 2 (perfiles). Lanza Error con el motivo.
 * Es estricto con los íconos salvo que se pida "lenient" (solo al leer el archivo).
 * En strict, cada iconImage tiene que existir según `images`.
 */
export function parseDeck(raw: unknown, icons: IconMode = "strict", images?: ImageCheck): Profile[] {
  if (!isRecord(raw) || raw.version !== 2 || !Array.isArray(raw.profiles)) {
    throw new Error('se esperaba { "version": 2, "profiles": [...] }');
  }
  if (raw.profiles.length < 1 || raw.profiles.length > MAX_PROFILES) {
    throw new Error(`se necesitan de 1 a ${MAX_PROFILES} perfiles`);
  }
  const profileIds = new Set<string>();
  const seen = new Set<string>();
  return raw.profiles.map((profile: unknown, index: number): Profile => {
    const where = `perfil #${index + 1}`;
    if (!isRecord(profile)) throw new Error(`${where}: debe ser un objeto`);
    const { id, name, buttons } = profile;
    if (typeof id !== "string" || !ID_RE.test(id)) {
      throw new Error(`${where}: "id" debe cumplir ${ID_RE.source}`);
    }
    if (profileIds.has(id)) throw new Error(`${where}: "id" de perfil repetido`);
    profileIds.add(id);
    if (typeof name !== "string" || name.length < 1 || name.length > 64) {
      throw new Error(`${where}: "name" debe tener entre 1 y 64 caracteres`);
    }
    if (!Array.isArray(buttons)) throw new Error(`${where}: falta la lista "buttons"`);
    return { id, name, buttons: parseItems(buttons, `${where}, `, 0, seen, { icons, images }) };
  });
}

/** Documento v2 equivalente a un v1 ya validado: su lista pasa al perfil "General". */
export function migrateV1(raw: unknown): unknown {
  parseButtons(raw, "lenient");
  const { buttons } = raw as { buttons: unknown[] };
  return { version: 2, profiles: [{ id: "general", name: "General", buttons }] };
}

function isV1(raw: unknown): boolean {
  return isRecord(raw) && raw.version === undefined && Array.isArray(raw.buttons);
}

/** Copia `file` a un respaldo nuevo, sin pisar nunca uno anterior. */
function backupV1(file: string, dir: string): string {
  for (let n = 1; n <= BUTTONS_BACKUP_MAX; n++) {
    const name = buttonsBackupName(n);
    try {
      copyFileSync(file, join(dir, name), constants.COPYFILE_EXCL);
      return name;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new Error(`hay demasiados respaldos ${BUTTONS_BACKUP_FILE}; borra alguno`);
}

export interface LoadedButtons {
  profiles: Profile[];
  /** true si buttons.local.json no existía y se copió desde el ejemplo. */
  created: boolean;
  /** Nombre del respaldo, solo cuando se acaba de migrar desde la versión 1. */
  backup?: string;
  /** Ids de los botones y carpetas con un "icon" que no está en el set (usan el por defecto). */
  unknownIcons: string[];
}

/**
 * Lee buttons.local.json de `dir` (carpeta de datos). Si no existe lo crea
 * copiando el ejemplo de `appDir` (carpeta del programa; en modo repo es la
 * misma). Respaldos e intermedios de la migración quedan en `dir`.
 */
export function loadButtons(dir: string, appDir: string = dir): LoadedButtons {
  const file = join(dir, BUTTONS_FILE);
  let created = false;
  if (!existsSync(file)) {
    fileStep("crear", BUTTONS_FILE, () => copyFileSync(join(appDir, BUTTONS_EXAMPLE_FILE), file));
    created = true;
  }

  const text = fileStep("leer", BUTTONS_FILE, () => readFileSync(file, "utf8"));
  let raw: unknown;
  try {
    // El Bloc de notas puede guardar con BOM y JSON.parse no lo acepta.
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new Error(`${BUTTONS_FILE} no es JSON válido`);
  }
  try {
    if (!isV1(raw)) {
      const profiles = parseDeck(raw, "lenient");
      return { profiles, created, unknownIcons: unknownIconIds(profiles) };
    }
    // Primero se valida todo: un archivo con errores no se toca.
    const migrated = migrateV1(raw);
    const profiles = parseDeck(migrated, "lenient");
    const backup = fileStep("actualizar", BUTTONS_FILE, () => {
      const name = backupV1(file, dir);
      // Escritura atómica: un corte a medias nunca deja el archivo truncado.
      const tmp = join(dir, BUTTONS_TMP_FILE);
      writeFileSync(tmp, JSON.stringify(migrated, null, 2) + "\n");
      renameSync(tmp, file);
      return name;
    });
    return { profiles, created, backup, unknownIcons: unknownIconIds(profiles) };
  } catch (err) {
    throw new Error(`${BUTTONS_FILE}: ${(err as Error).message}`);
  }
}

/** Cuántas acciones ejecuta una multi (las esperas no cuentan). */
export function countActions(steps: MultiStep[]): number {
  return steps.filter((step) => !("wait" in step)).length;
}

/** Lo que el cliente necesita para pintar el estado de un botón de OBS. */
function obsHint(action: ObsAction): Pick<PublicButton, "obs" | "scene" | "input"> {
  switch (action.op) {
    case "scene":
      return { obs: "scene", scene: action.name };
    case "mute-toggle":
      return { obs: "mute", input: action.input };
    case "record-pause":
    case "record-resume":
    case "record-pause-toggle":
      return { obs: "pause" };
    case "stream-start":
    case "stream-stop":
    case "stream-toggle":
      return { obs: "stream" };
    default:
      return { obs: "record" };
  }
}

/** Botones y carpetas, a cualquier profundidad, cuyo "icon" no está en el set. */
export function unknownIconIds(profiles: Profile[]): string[] {
  const walk = (items: DeckItem[]): string[] =>
    items.flatMap((item) => [
      ...(item.icon !== undefined && !isKnownIcon(item.icon) ? [item.id] : []),
      ...(isFolder(item) ? walk(item.buttons) : []),
    ]);
  return profiles.flatMap((profile) => walk(profile.buttons));
}

/** Botones y carpetas, a cualquier profundidad. */
function allItems(items: DeckItem[]): DeckItem[] {
  return items.flatMap((item) => [item, ...(isFolder(item) ? allItems(item.buttons) : [])]);
}

/** Los hashes de imagen que usa algún botón o carpeta. */
export function iconImageHashes(profiles: Profile[]): Set<string> {
  const found = new Set<string>();
  for (const item of allItems(profiles.flatMap((profile) => profile.buttons))) {
    if (item.iconImage !== undefined) found.add(item.iconImage);
  }
  return found;
}

/** Ids de los botones y carpetas cuya imagen no está (el cliente usa su ícono). */
export function missingIconImageIds(profiles: Profile[], has: ImageCheck): string[] {
  return allItems(profiles.flatMap((profile) => profile.buttons))
    .filter((item) => item.iconImage !== undefined && !has(item.iconImage))
    .map((item) => item.id);
}

/**
 * Lo que ve el cliente de un botón o carpeta. `hasImage` dice qué imágenes
 * existen: sin él no se manda ningún iconImage.
 */
export function toPublic(item: DeckItem, hasImage?: ImageCheck): PublicButton {
  const header: PublicButton = { id: item.id, label: item.label, color: item.color, icon: resolveIcon(item) };
  if (item.iconImage !== undefined && hasImage?.(item.iconImage) === true) header.iconImage = item.iconImage;
  if (isFolder(item)) {
    if (item.source === "obs-scenes") return { ...header, type: "folder", source: "obs-scenes", buttons: [] };
    return { ...header, type: "folder", buttons: item.buttons.map((child) => toPublic(child, hasImage)) };
  }
  if (item.action.type === "multi") {
    return { ...header, type: "multi", steps: countActions(item.action.steps) };
  }
  if (item.action.type === "obs") return { ...header, ...obsHint(item.action) };
  if (item.action.type === "mic") return { ...header, mic: true };
  return header;
}

/** Todas las carpetas obs-scenes, a cualquier profundidad. */
export function sceneFolders(items: DeckItem[]): Folder[] {
  return items.flatMap((item) => {
    if (!isFolder(item)) return [];
    return item.source === "obs-scenes" ? [item] : sceneFolders(item.buttons);
  });
}

/** Acciones sueltas de un botón (una multi aporta sus pasos). */
function simpleActions(button: Button): SimpleAction[] {
  if (button.action.type !== "multi") return [button.action];
  return button.action.steps.filter((step): step is SimpleAction => !("wait" in step));
}

/** Los inputs que algún botón (o paso de multi) mutea: los que obsState sigue. */
export function obsInputs(items: DeckItem[]): string[] {
  const found = new Set<string>();
  for (const button of pressableButtons(items)) {
    for (const action of simpleActions(button)) {
      if (action.type === "obs" && action.op === "mute-toggle") found.add(action.input);
    }
  }
  return [...found];
}

/** true si algún botón usa OBS: sin ninguno no hace falta conectarse. */
export function usesObs(items: DeckItem[]): boolean {
  if (sceneFolders(items).length > 0) return true;
  return pressableButtons(items).some((button) => simpleActions(button).some((action) => action.type === "obs"));
}

/** true si algún botón (o paso de multi) usa el micrófono: sin ninguno no se lee. */
export function usesMic(items: DeckItem[]): boolean {
  return pressableButtons(items).some((button) => simpleActions(button).some((action) => action.type === "mic"));
}

export function toPublicProfile(profile: Profile, hasImage?: ImageCheck): PublicProfile {
  return { id: profile.id, name: profile.name, buttons: profile.buttons.map((item) => toPublic(item, hasImage)) };
}

/**
 * La lista `buttons` del welcome, para builds que no conocen los perfiles: los
 * del primer perfil, sin carpetas (no podrían abrirlas) y sin campos nuevos.
 */
export function legacyButtons(profiles: Profile[]): Pick<PublicButton, "id" | "label" | "color">[] {
  return (profiles[0]?.buttons ?? [])
    .filter((item) => !isFolder(item))
    .map((item) => ({ id: item.id, label: item.label, color: item.color }));
}

/** Todos los botones presionables, incluidos los que están dentro de carpetas. */
export function pressableButtons(items: DeckItem[]): Button[] {
  return items.flatMap((item) => (isFolder(item) ? pressableButtons(item.buttons) : [item]));
}

/** Un botón o carpeta tal como va en buttons.local.json. */
export function serializeItem(item: DeckItem): Record<string, unknown> {
  const header: Record<string, unknown> = { id: item.id, label: item.label, color: item.color };
  if (item.icon !== undefined) header.icon = item.icon;
  if (item.iconImage !== undefined) header.iconImage = item.iconImage;
  if (isFolder(item)) {
    if (item.source === "obs-scenes") return { ...header, type: "obs-scenes" };
    return { ...header, type: "folder", buttons: item.buttons.map(serializeItem) };
  }
  return { ...header, action: item.action };
}

export interface DeckDocument {
  version: 2;
  profiles: { id: string; name: string; buttons: Record<string, unknown>[] }[];
}

/** El documento v2 de unos perfiles ya validados: parseDeck(serializeDeck(p)) da p. */
export function serializeDeck(profiles: Profile[]): DeckDocument {
  return {
    version: 2,
    profiles: profiles.map((profile) => ({
      id: profile.id,
      name: profile.name,
      buttons: profile.buttons.map(serializeItem),
    })),
  };
}

/** Huella (id + acción) de cada botón que ejecuta algún shell, directo o en una multi. */
function shellFingerprints(profiles: Profile[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const profile of profiles) {
    for (const button of pressableButtons(profile.buttons)) {
      if (simpleActions(button).some((action) => action.type === "shell")) {
        found.set(`${button.id} ${JSON.stringify(button.action)}`, button.id);
      }
    }
  }
  return found;
}

/**
 * Ids de los botones con shell que `after` agrega o cambia respecto de
 * `before`. Mover, renombrar, recolorear o borrar uno que ya existía no cuenta.
 */
export function addedShellButtons(before: Profile[], after: Profile[]): string[] {
  const known = shellFingerprints(before);
  return [...shellFingerprints(after)].filter(([print]) => !known.has(print)).map(([, id]) => id);
}

import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const BUTTONS_FILE = "buttons.local.json";
export const BUTTONS_EXAMPLE_FILE = "buttons.example.json";

export const MEDIA_KEYS = ["playpause", "next", "prev", "volup", "voldown", "mute"] as const;
export type MediaKey = (typeof MEDIA_KEYS)[number];

export type Action =
  | { type: "hotkey"; keys: string[] }
  | { type: "open"; target: string }
  | { type: "url"; url: string }
  | { type: "media"; key: MediaKey }
  | { type: "shell"; cmd: string };

export interface Button {
  id: string;
  label: string;
  color: string;
  action: Action;
}

/** Lo único que ve el cliente: nunca se le manda la acción. */
export interface PublicButton {
  id: string;
  label: string;
  color: string;
}

const ID_RE = /^[a-z0-9_-]{1,64}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_BUTTONS = 256;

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

/** Solo http y https. Devuelve la URL normalizada o null. */
export function normalizeHttpUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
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
      return { type: "open", target };
    }
    case "url": {
      const url = typeof raw.url === "string" ? normalizeHttpUrl(raw.url) : null;
      if (url === null) throw new Error(`${where}: "url" debe ser http:// o https://`);
      return { type: "url", url };
    }
    case "media": {
      const key = raw.key;
      if (typeof key !== "string" || !(MEDIA_KEYS as readonly string[]).includes(key)) {
        throw new Error(`${where}: media "key" debe ser uno de ${MEDIA_KEYS.join("|")}`);
      }
      return { type: "media", key: key as MediaKey };
    }
    case "shell": {
      const cmd = raw.cmd;
      if (typeof cmd !== "string" || cmd.length < 1 || cmd.length > 4096) {
        throw new Error(`${where}: shell necesita "cmd"`);
      }
      return { type: "shell", cmd };
    }
    default:
      throw new Error(`${where}: tipo de action desconocido`);
  }
}

/** Valida el contenido de buttons.local.json. Lanza Error con el motivo. */
export function parseButtons(raw: unknown): Button[] {
  if (!isRecord(raw) || !Array.isArray(raw.buttons)) {
    throw new Error('se esperaba un objeto con la lista "buttons"');
  }
  if (raw.buttons.length > MAX_BUTTONS) {
    throw new Error(`máximo ${MAX_BUTTONS} botones`);
  }

  const seen = new Set<string>();
  const buttons: Button[] = [];

  raw.buttons.forEach((item: unknown, index: number) => {
    const where = `botón #${index + 1}`;
    if (!isRecord(item)) throw new Error(`${where}: debe ser un objeto`);

    const { id, label, color } = item;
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

    buttons.push({ id, label, color, action: parseAction(item.action, where) });
  });

  return buttons;
}

export interface LoadedButtons {
  buttons: Button[];
  /** true si buttons.local.json no existía y se copió desde el ejemplo. */
  created: boolean;
}

export function loadButtons(dir: string): LoadedButtons {
  const file = join(dir, BUTTONS_FILE);
  let created = false;
  if (!existsSync(file)) {
    copyFileSync(join(dir, BUTTONS_EXAMPLE_FILE), file);
    created = true;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${BUTTONS_FILE} no es JSON válido`);
  }
  try {
    return { buttons: parseButtons(raw), created };
  } catch (err) {
    throw new Error(`${BUTTONS_FILE}: ${(err as Error).message}`);
  }
}

export function toPublic(button: Button): PublicButton {
  return { id: button.id, label: button.label, color: button.color };
}

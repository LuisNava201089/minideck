// Set de íconos de los botones: carpeta icons/ en la raíz del repo, con un
// index.json (nombre → archivo) que es la única lista de nombres válidos para
// el servidor, el panel y la app. Cada SVG se valida al cargarlo: solo trazos
// simples, sin scripts, enlaces ni estilos. El panel los dibuja a partir de
// las figuras ya validadas, nunca con el texto del archivo.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DeckItem, MediaKey, ObsOp } from "./buttons.ts";
import type { MicOp } from "./platform/mic.ts";

/** icons/ está junto a server/ (en el repo y en el paquete instalado, ver ADR-001). */
export const ICONS_DIR = resolve(import.meta.dirname, "..", "..", "icons");
export const ICONS_INDEX_FILE = "index.json";

/** Nombre de un ícono: mismo formato que un id de botón. */
export const ICON_NAME_RE = /^[a-z0-9_-]{1,64}$/;
const ICON_FILE_RE = /^[a-z0-9_-]{1,64}\.svg$/;
const MAX_SVG_BYTES = 16 * 1024;
const MAX_SHAPES = 64;

export type ShapeTag = "path" | "circle" | "line" | "rect" | "polyline" | "ellipse";

/** Una figura del ícono: etiqueta y atributos ya validados. */
export interface IconShape {
  tag: ShapeTag;
  attrs: Record<string, string>;
}

export interface IconSet {
  /** Origen de los archivos (p. ej. "lucide-static 1.87.0"). */
  source: string;
  icons: Map<string, IconShape[]>;
}

const NUMBER = /^-?(\d+(\.\d+)?|\.\d+)$/;
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]{1,4096}$/;
const POINTS = /^[0-9.,\s-]{1,1024}$/;

/** Lista blanca: atributos de cada figura y qué valores aceptan. Nada más pasa. */
const SHAPE_ATTRS: Readonly<Record<ShapeTag, Readonly<Record<string, RegExp>>>> = {
  path: { d: PATH_DATA },
  circle: { cx: NUMBER, cy: NUMBER, r: NUMBER },
  ellipse: { cx: NUMBER, cy: NUMBER, rx: NUMBER, ry: NUMBER },
  line: { x1: NUMBER, y1: NUMBER, x2: NUMBER, y2: NUMBER },
  rect: { x: NUMBER, y: NUMBER, width: NUMBER, height: NUMBER, rx: NUMBER, ry: NUMBER },
  polyline: { points: POINTS },
};

/** Los atributos de <svg>: valores fijos (trazo de 2 sobre 24×24, sin relleno). */
const SVG_ATTRS: Readonly<Record<string, string>> = {
  xmlns: "http://www.w3.org/2000/svg",
  width: "24",
  height: "24",
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  "stroke-width": "2",
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
};

function parseAttrs(text: string, what: string): Map<string, string> {
  const attrs = new Map<string, string>();
  // Atributos name="valor" separados por espacio; el resto del texto debe quedar vacío.
  const rest = text.replace(/\s*([a-zA-Z][a-zA-Z0-9-]*)="([^"<>&]*)"/g, (_all, name: string, value: string) => {
    if (attrs.has(name)) throw new Error(`${what}: atributo repetido`);
    attrs.set(name, value);
    return "";
  });
  if (rest.trim() !== "") throw new Error(`${what}: atributos con formato inesperado`);
  return attrs;
}

/** Valida un SVG del set y devuelve sus figuras. Lanza Error con el motivo. */
export function parseIconSvg(text: string, what = "ícono"): IconShape[] {
  if (text.length > MAX_SVG_BYTES) throw new Error(`${what}: archivo demasiado grande`);
  const match = /^\s*<svg(\s[^<>]*)>([\s\S]*)<\/svg>\s*$/.exec(text);
  if (!match) throw new Error(`${what}: se esperaba un único <svg>`);
  const svgAttrs = parseAttrs(match[1] ?? "", what);
  for (const [name, value] of svgAttrs) {
    if (SVG_ATTRS[name] !== value) throw new Error(`${what}: <svg> con atributo no permitido`);
  }
  if (svgAttrs.size !== Object.keys(SVG_ATTRS).length) throw new Error(`${what}: <svg> incompleto`);

  const shapes: IconShape[] = [];
  const rest = (match[2] ?? "").replace(/<([a-z]+)(\s[^<>]*?)?\s*\/>/g, (_all, tag: string, attrText?: string) => {
    if (!Object.hasOwn(SHAPE_ATTRS, tag)) throw new Error(`${what}: elemento <${tag}> no permitido`);
    const allowed = SHAPE_ATTRS[tag as ShapeTag];
    const attrs: Record<string, string> = {};
    for (const [name, value] of parseAttrs(attrText ?? "", what)) {
      const re = Object.hasOwn(allowed, name) ? allowed[name] : undefined;
      if (!re) throw new Error(`${what}: atributo no permitido en <${tag}>`);
      if (!re.test(value)) throw new Error(`${what}: valor inválido en <${tag}>`);
      attrs[name] = value;
    }
    shapes.push({ tag: tag as ShapeTag, attrs });
    return "";
  });
  // Lo que queda (texto, comentarios, <script>…</script>, elementos con hijos) no se acepta.
  if (rest.trim() !== "") throw new Error(`${what}: contenido no permitido (solo figuras de trazo)`);
  if (shapes.length < 1 || shapes.length > MAX_SHAPES) throw new Error(`${what}: de 1 a ${MAX_SHAPES} figuras`);
  return shapes;
}

/**
 * Lee y valida el set de `dir`: el índice, cada SVG, y que cada nombre tenga
 * su archivo y cada archivo .svg su nombre. Lanza Error (sin rutas) si algo falla.
 */
export function loadIconSet(dir: string = ICONS_DIR): IconSet {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, ICONS_INDEX_FILE), "utf8"));
  } catch {
    throw new Error(`íconos: no se pudo leer ${ICONS_INDEX_FILE}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("íconos: índice inválido");
  const { source, icons } = raw as Record<string, unknown>;
  if (typeof source !== "string" || typeof icons !== "object" || icons === null || Array.isArray(icons)) {
    throw new Error('íconos: el índice necesita "source" e "icons"');
  }
  const files = new Set(readdirSync(dir).filter((name) => name.toLowerCase().endsWith(".svg")));
  const used = new Set<string>();
  const set = new Map<string, IconShape[]>();
  for (const [name, file] of Object.entries(icons)) {
    if (!ICON_NAME_RE.test(name)) throw new Error("íconos: nombre inválido en el índice");
    if (typeof file !== "string" || !ICON_FILE_RE.test(file)) throw new Error(`íconos: archivo inválido para "${name}"`);
    if (!files.has(file)) throw new Error(`íconos: falta el archivo de "${name}"`);
    if (used.has(file)) throw new Error(`íconos: archivo repetido en el índice ("${name}")`);
    used.add(file);
    set.set(name, parseIconSvg(readFileSync(join(dir, file), "utf8"), `ícono "${name}"`));
  }
  for (const file of files) {
    if (!used.has(file)) throw new Error(`íconos: ${file} no está en el índice`);
  }
  for (const name of defaultIconNames()) {
    if (!set.has(name)) throw new Error(`íconos: falta "${name}", que es un ícono por defecto`);
  }
  return { source, icons: set };
}

let cache: IconSet | null = null;

/** El set de icons/ del repo, cargado y validado una sola vez. */
export function iconSet(): IconSet {
  cache ??= loadIconSet();
  return cache;
}

export function isKnownIcon(name: string): boolean {
  return iconSet().icons.has(name);
}

/**
 * Tabla única de íconos por defecto según el tipo de acción. La usan el
 * welcome y el panel (que la recibe por /api/icons): nadie más la repite.
 */
export const DEFAULT_ICONS = {
  hotkey: "keyboard",
  open: "app-window",
  url: "globe",
  text: "type",
  shell: "square-terminal",
  multi: "layers",
  folder: "folder",
  "obs-scenes": "clapperboard",
  media: {
    playpause: "play",
    next: "skip-forward",
    prev: "skip-back",
    volup: "volume-2",
    voldown: "volume-1",
    mute: "volume-x",
  } satisfies Record<MediaKey, string>,
  obs: {
    "stream-start": "radio",
    "stream-stop": "radio",
    "stream-toggle": "radio",
    "record-start": "circle-dot",
    "record-stop": "circle-dot",
    "record-toggle": "circle-dot",
    "record-pause": "pause",
    "record-resume": "pause",
    "record-pause-toggle": "pause",
    scene: "clapperboard",
    "mute-toggle": "mic-off",
  } satisfies Record<ObsOp, string>,
  mic: { toggle: "mic", mute: "mic-off", unmute: "mic" } satisfies Record<MicOp, string>,
} as const;

function defaultIconNames(): string[] {
  return Object.values(DEFAULT_ICONS).flatMap((value) => (typeof value === "string" ? [value] : Object.values(value)));
}

/** El ícono por defecto de un botón o carpeta, según su acción. */
export function defaultIcon(item: DeckItem): string {
  if (!("action" in item)) {
    return item.source === "obs-scenes" ? DEFAULT_ICONS["obs-scenes"] : DEFAULT_ICONS.folder;
  }
  const action = item.action;
  switch (action.type) {
    case "media":
      return DEFAULT_ICONS.media[action.key];
    case "obs":
      return DEFAULT_ICONS.obs[action.op];
    case "mic":
      return DEFAULT_ICONS.mic[action.op];
    default:
      return DEFAULT_ICONS[action.type];
  }
}

/** El ícono que se manda al cliente: el elegido si está en el set; si no, el por defecto. */
export function resolveIcon(item: DeckItem): string {
  return item.icon !== undefined && isKnownIcon(item.icon) ? item.icon : defaultIcon(item);
}

/** Lo que el panel necesita para dibujar: figuras validadas y la tabla por defecto. */
export function iconsForPanel(): { source: string; icons: Record<string, IconShape[]>; defaults: typeof DEFAULT_ICONS } {
  const set = iconSet();
  return { source: set.source, icons: Object.fromEntries(set.icons), defaults: DEFAULT_ICONS };
}

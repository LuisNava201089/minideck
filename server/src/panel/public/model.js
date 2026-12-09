// Lógica pura del panel (sin DOM): teclas, ids, peligros, textos. La usa
// panel.js en el navegador y las pruebas en Node. Tipos en model.d.ts.

/** Modificadores en el orden en que se escriben. */
export const MODIFIER_ORDER = ["ctrl", "alt", "shift", "win"];

const NAMED_CODES = {
  Enter: "enter",
  NumpadEnter: "enter",
  Tab: "tab",
  Escape: "esc",
  Space: "space",
  Backspace: "backspace",
  Delete: "delete",
  Insert: "insert",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  PrintScreen: "printscreen",
  CapsLock: "capslock",
};

const MODIFIER_CODES = {
  ControlLeft: "ctrl",
  ControlRight: "ctrl",
  AltLeft: "alt",
  AltRight: "alt",
  ShiftLeft: "shift",
  ShiftRight: "shift",
  MetaLeft: "win",
  MetaRight: "win",
  OSLeft: "win",
  OSRight: "win",
};

/** Todas las teclas que acepta el servidor (sin los alias). */
export const ALLOWED_KEYS = [
  ...MODIFIER_ORDER,
  ..."abcdefghijklmnopqrstuvwxyz0123456789".split(""),
  ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`),
  ...new Set(Object.values(NAMED_CODES)),
];

const KEY_ALIASES = {
  control: "ctrl",
  option: "alt",
  cmd: "win",
  command: "win",
  meta: "win",
  super: "win",
  escape: "esc",
  return: "enter",
  del: "delete",
};

/**
 * Nombre de tecla del servidor para un KeyboardEvent.code. Se usa `code` y no
 * `key`: así no depende del idioma del teclado. null si no se admite.
 */
export function keyFromCode(code) {
  if (typeof code !== "string") return null;
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1].toLowerCase();
  m = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (m) return m[1];
  m = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code);
  if (m) return `f${m[1]}`;
  if (Object.hasOwn(NAMED_CODES, code)) return NAMED_CODES[code];
  if (Object.hasOwn(MODIFIER_CODES, code)) return MODIFIER_CODES[code];
  return null;
}

/** true si es un modificador (también sus alias). */
export function isModifierName(name) {
  return MODIFIER_ORDER.includes(KEY_ALIASES[name] ?? name);
}

/**
 * El atajo de un keydown: modificadores activos en orden + la tecla. `done`
 * es true cuando ya hay una tecla que no es modificador (el atajo terminó).
 * `key` null: tecla no admitida.
 */
export function comboFromEvent(event) {
  const mods = [];
  if (event.ctrlKey) mods.push("ctrl");
  if (event.altKey) mods.push("alt");
  if (event.shiftKey) mods.push("shift");
  if (event.metaKey) mods.push("win");
  const key = keyFromCode(event.code);
  if (key === null) return { keys: mods, done: false, unsupported: true };
  if (isModifierName(key)) {
    const all = MODIFIER_ORDER.filter((name) => mods.includes(name) || name === key);
    return { keys: all, done: false, unsupported: false };
  }
  return { keys: [...mods, key], done: true, unsupported: false };
}

/** "Ctrl + Shift + S" → ["ctrl", "shift", "s"]. Normaliza alias. */
export function parseKeys(text) {
  return String(text)
    .split("+")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0)
    .map((part) => KEY_ALIASES[part] ?? part);
}

/** Por qué un atajo no vale, o null si vale (las mismas reglas del servidor). */
export function hotkeyProblem(keys) {
  if (!Array.isArray(keys) || keys.length === 0) return "falta el atajo";
  if (keys.length > 5) return "máximo 5 teclas";
  const bad = keys.find((key) => !ALLOWED_KEYS.includes(key));
  if (bad !== undefined) return `tecla no permitida: ${bad}`;
  if (!keys.slice(0, -1).every(isModifierName)) return "solo la última tecla puede no ser ctrl, alt, shift o win";
  return null;
}

/** ["ctrl", "s"] → "Ctrl + S" (win se muestra como Cmd en Mac). */
export function formatKeys(keys, platform = "windows") {
  const show = (key) => {
    if (key === "win") return platform === "macos" ? "Cmd" : "Win";
    if (key === "alt" && platform === "macos") return "Option";
    if (key.length === 1) return key.toUpperCase();
    if (/^f[0-9]+$/.test(key)) return key.toUpperCase();
    return key.charAt(0).toUpperCase() + key.slice(1);
  };
  return keys.map(show).join(" + ");
}

/** Texto libre → id válido ([a-z0-9_-], sin tildes). */
export function slugify(text, fallback = "boton") {
  const slug = String(text)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug.length > 0 ? slug : fallback;
}

/** `base`, o `base-2`, `base-3`… el primero que no esté en `taken`. Lo agrega a `taken`. */
export function uniqueId(base, taken) {
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/** Ids de todos los botones y carpetas del documento (son únicos en todo el archivo). */
export function collectIds(doc) {
  const ids = new Set();
  const walk = (items) => {
    for (const item of items) {
      ids.add(item.id);
      if (Array.isArray(item.buttons)) walk(item.buttons);
    }
  };
  for (const profile of doc.profiles) walk(profile.buttons);
  return ids;
}

/** Copia profunda con ids nuevos para el ítem y todo lo que tenga dentro. */
export function cloneWithNewIds(item, taken) {
  const copy = structuredClone(item);
  const renew = (node) => {
    node.id = uniqueId(node.id.replace(/-copia(-[0-9]+)?$/, "") + "-copia", taken);
    if (Array.isArray(node.buttons)) node.buttons.forEach(renew);
  };
  renew(copy);
  return copy;
}

export function itemKind(item) {
  if (item.type === "folder") return "folder";
  if (item.type === "obs-scenes") return "scenes";
  return "button";
}

/**
 * Ícono por defecto de un ítem según su acción. `defaults` es la tabla que
 * manda el servidor en /api/icons (la única; aquí no se repite). null si la
 * acción todavía no tiene tipo.
 */
export function defaultIconName(item, defaults) {
  const kind = itemKind(item);
  if (kind === "folder") return defaults.folder;
  if (kind === "scenes") return defaults["obs-scenes"];
  const action = item.action ?? {};
  const pick = (table, key) => (table && typeof key === "string" && Object.hasOwn(table, key) ? table[key] : null);
  if (action.type === "media") return pick(defaults.media, action.key);
  if (action.type === "obs") return pick(defaults.obs, action.op);
  if (action.type === "mic") return pick(defaults.mic, action.op);
  const name = pick(defaults, action.type);
  return typeof name === "string" ? name : null;
}

/** Por qué el "icon" de un ítem no se puede guardar (null si está bien o no tiene). */
export function iconProblem(item, names) {
  if (item.icon === undefined) return null;
  if (typeof item.icon === "string" && names.has(item.icon)) return null;
  return 'Ícono desconocido: el iPad muestra el de por defecto y no se puede guardar hasta que elijas otro o "Por defecto"';
}

/** Nombre de una imagen guardada: sha256 en hex minúscula (igual que el servidor). */
export const ICON_HASH_RE = /^[0-9a-f]{64}$/;

/** Por qué el "iconImage" de un ítem no se puede guardar (null si está bien o no tiene). */
export function iconImageProblem(item) {
  if (item.iconImage === undefined) return null;
  if (typeof item.iconImage === "string" && ICON_HASH_RE.test(item.iconImage)) return null;
  return 'Imagen inválida: usa "Quitar imagen" y vuelve a obtenerla.';
}

const STEAM_RE = /^steam:\/\/rungameid\/\d{1,10}\/?$/;
const WEB_RE = /^https?:\/\//i;
const LOCAL_APP_RE = /^[a-zA-Z]:[\\/].*\.(exe|lnk|url)$/i;

/**
 * Qué pide "Obtener ícono" para este ítem (el cuerpo de POST api/icon/fetch),
 * o null si su acción no tiene de dónde sacar un ícono. Solo acciones sueltas:
 * ni multis ni carpetas.
 */
export function iconFetchRequest(item, platform) {
  if (itemKind(item) !== "button") return null;
  const action = item.action ?? {};
  let target;
  if (action.type === "url") target = action.url;
  else if (action.type === "open") target = action.target;
  if (typeof target !== "string") return null;
  if (STEAM_RE.test(target)) return { source: "steam", url: target };
  if (WEB_RE.test(target)) return { source: "web", url: target };
  if (action.type === "open" && platform === "windows" && LOCAL_APP_RE.test(target)) return { source: "app", target };
  return null;
}

/** Acciones sueltas de un ítem (una multi aporta sus pasos; carpetas, lo de dentro). */
function actionsOf(item) {
  if (itemKind(item) !== "button") return (item.buttons ?? []).flatMap(actionsOf);
  const action = item.action ?? {};
  if (action.type === "multi") return (action.steps ?? []).filter((step) => step.wait === undefined);
  return [action];
}

/** Por qué un botón es peligroso (vacío si no lo es). Mira dentro de multis y carpetas. */
export function dangerReasons(item) {
  const reasons = new Set();
  for (const action of actionsOf(item)) {
    if (action.type === "shell") reasons.add("Ejecuta un comando de consola (shell)");
    if (action.type === "open" && action.admin === true) reasons.add("Abre un programa como administrador");
  }
  return [...reasons];
}

export function hasShell(item) {
  return actionsOf(item).some((action) => action.type === "shell");
}

/** true si alguna acción manda teclas (para la cuenta regresiva de Probar). */
export function sendsKeys(item) {
  return actionsOf(item).some((action) => action.type === "hotkey" || action.type === "media" || action.type === "text");
}

/** Largo máximo del texto de una acción text (igual que el servidor). */
export const MAX_TEXT = 256;

/** Mismo conjunto que NOT_TYPABLE_RE del servidor (src/buttons.ts). */
const NEWLINE_RE = /[\r\n\u2028\u2029]/;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
const SURROGATE_RE = /[\ud800-\udfff]/;

/** Qué le falta al texto de una acción text, o null si el servidor lo acepta. Nunca lo recorta. */
export function textProblem(text) {
  if (typeof text !== "string" || text.length === 0) return "Escribe el texto.";
  if (text.length > MAX_TEXT) return `Máximo ${MAX_TEXT} caracteres.`;
  if (NEWLINE_RE.test(text)) return "Sin saltos de línea: el botón nunca manda Enter.";
  if (CONTROL_RE.test(text)) return "Sin tabuladores ni caracteres de control.";
  if (SURROGATE_RE.test(text)) return "Sin emojis ni caracteres fuera del plano básico: saldrían mal.";
  return null;
}

/** Color de texto legible sobre `hex` (misma idea que la app). */
export function textColorOn(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? "");
  if (!m) return "#ffffff";
  const [r, g, b] = m.slice(1).map((part) => {
    const c = parseInt(part, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.4 ? "#111318" : "#ffffff";
}

/** Tipos de acción que ofrece el editor, en orden. */
export const ACTION_TYPES = [
  { value: "hotkey", label: "Atajo de teclado" },
  { value: "open", label: "Abrir programa o archivo" },
  { value: "url", label: "Abrir web" },
  { value: "media", label: "Multimedia" },
  { value: "text", label: "Escribir texto" },
  { value: "mic", label: "Micrófono del PC" },
  { value: "obs", label: "OBS" },
  { value: "multi", label: "Multi-acción" },
  { value: "shell", label: "Comando (shell)" },
];

export const MEDIA_KEYS = [
  { value: "playpause", label: "Play / Pausa" },
  { value: "next", label: "Siguiente" },
  { value: "prev", label: "Anterior" },
  { value: "volup", label: "Subir volumen" },
  { value: "voldown", label: "Bajar volumen" },
  { value: "mute", label: "Silenciar" },
];

export const MIC_OPS = [
  { value: "toggle", label: "Alternar mute" },
  { value: "mute", label: "Silenciar" },
  { value: "unmute", label: "Activar" },
];

export const OBS_OPS = [
  { value: "stream-toggle", label: "Transmitir: alternar" },
  { value: "stream-start", label: "Transmitir: iniciar" },
  { value: "stream-stop", label: "Transmitir: detener" },
  { value: "record-toggle", label: "Grabar: alternar" },
  { value: "record-start", label: "Grabar: iniciar" },
  { value: "record-stop", label: "Grabar: detener" },
  { value: "record-pause-toggle", label: "Pausa de grabación: alternar" },
  { value: "record-pause", label: "Pausar grabación" },
  { value: "record-resume", label: "Reanudar grabación" },
  { value: "scene", label: "Cambiar a escena…" },
  { value: "mute-toggle", label: "Mutear input…" },
];

export const OBS_SPECIAL_INPUTS = ["@mic1", "@mic2", "@mic3", "@mic4", "@desktop1", "@desktop2"];

/** Acción nueva de un tipo, con valores que ya pasan la validación (salvo los que hay que escribir). */
export function defaultAction(type) {
  switch (type) {
    case "hotkey":
      return { type, keys: ["ctrl", "c"] };
    case "open":
      return { type, target: "" };
    case "url":
      return { type, url: "https://" };
    case "media":
      return { type, key: "playpause" };
    case "text":
      return { type, text: "" };
    case "mic":
      return { type, op: "toggle" };
    case "obs":
      return { type, op: "stream-toggle" };
    case "multi":
      return { type, steps: [{ type: "hotkey", keys: ["ctrl", "c"] }] };
    case "shell":
      return { type, cmd: "" };
    default:
      return { type: "hotkey", keys: ["ctrl", "c"] };
  }
}

const label = (list, value) => list.find((item) => item.value === value)?.label ?? value;

/** Resumen corto de una acción (para la grilla y la lista de pasos). */
export function actionSummary(action, platform = "windows") {
  if (!action || typeof action !== "object") return "";
  if (action.wait !== undefined) return `Esperar ${action.wait} ms`;
  switch (action.type) {
    case "hotkey":
      return formatKeys(action.keys ?? [], platform);
    case "open":
      return (action.admin ? "Admin: " : "") + (action.target || "(sin programa)");
    case "url":
      return action.url ?? "";
    case "media":
      return label(MEDIA_KEYS, action.key);
    case "text":
      // Entre comillas angulares: así se ve el espacio final.
      return action.text ? `Escribe «${action.text}»` : "(sin texto)";
    case "mic":
      return `Mic: ${label(MIC_OPS, action.op)}`;
    case "obs":
      if (action.op === "scene") return `Escena: ${action.name ?? ""}`;
      if (action.op === "mute-toggle") return `Mute: ${action.input ?? ""}`;
      return label(OBS_OPS, action.op);
    case "multi": {
      const steps = action.steps ?? [];
      const n = steps.filter((step) => step.wait === undefined).length;
      return `${n} ${n === 1 ? "acción" : "acciones"}`;
    }
    case "shell":
      return action.cmd ? `$ ${action.cmd}` : "(sin comando)";
    default:
      return "";
  }
}

/** Errores de una acción (los códigos del servidor) en palabras. */
export const ERROR_TEXT = {
  unknown_button: "Ese botón no existe.",
  bad_request: "Pedido inválido.",
  shell_disabled: "Las acciones shell están deshabilitadas (allowShell en config.local.json).",
  bad_action: "La acción no es válida.",
  action_failed: "La acción falló.",
  not_found: "El programa o archivo no existe.",
  admin_unsupported: "Abrir como administrador solo funciona en Windows.",
  busy: "Ya hay algo en curso; espera a que termine.",
  cancelled: "Se detuvo.",
  obs_off: "OBS no está configurado (falta obs.local.json).",
  obs_disconnected: "OBS no está conectado.",
  obs_timeout: "OBS no respondió a tiempo.",
  scene_not_found: "Esa escena no existe en OBS.",
  input_not_found: "Ese input no existe en OBS.",
  not_recording: "OBS no está grabando.",
  obs_failed: "OBS rechazó el pedido.",
  no_mic: "No hay micrófono.",
  mic_failed: "Falló el micrófono.",
  mic_timeout: "El micrófono no respondió a tiempo.",
  mic_unsupported: "El mute del micrófono no está disponible en este sistema.",
  text_unsupported: "Escribir texto no está disponible en este sistema.",
  invalid: "El botón tiene un error.",
  // Imágenes de los botones (Obtener ícono, Subir imagen).
  invalid_image: "No es una imagen válida.",
  too_large: "La imagen es demasiado grande.",
  unsupported: "Este sistema no puede sacar el ícono de un programa.",
  convert_unsupported: "En este sistema solo se aceptan PNG de hasta 256×256 y 256 KB.",
  timeout: "Tardó demasiado; prueba otra vez.",
  blocked: "Esa dirección no está permitida (red local o del propio equipo).",
  bad_url: "La dirección no es válida (solo http o https).",
  too_many_redirects: "La web redirige demasiadas veces.",
  http_error: "La web respondió con un error.",
  extract_failed: "No se pudo sacar el ícono del programa.",
  store_full: "Hay demasiadas imágenes guardadas.",
  bad_target: "Solo programas (.exe) o accesos directos (.lnk) de un disco local.",
};

/** not_found y busy dicen otra cosa cuando se trata de una imagen. */
const ICON_ERROR_TEXT = {
  not_found: "No se encontró un ícono para ese botón.",
  busy: "Ya se está obteniendo una imagen; espera a que termine.",
};

export function describeError(code) {
  return ERROR_TEXT[code] ?? `Error: ${code}`;
}

export function describeIconError(code) {
  return ICON_ERROR_TEXT[code] ?? describeError(code);
}

/**
 * Qué hacer al abrir el panel según el fragmento de la URL (location.hash).
 * La bandeja abre "<URL del panel>#emparejar" para "Emparejar iPad". Solo el
 * fragmento exacto cuenta; cualquier otro, nada. El fragmento nunca llega al servidor.
 */
export function panelHashAction(hash) {
  return hash === "#emparejar" ? "emparejar" : null;
}

/** Colores sugeridos (los del ejemplo y la app). */
export const SWATCHES = [
  "#3B82F6", "#0EA5E9", "#10B981", "#22C55E", "#F59E0B", "#F97316",
  "#EF4444", "#DC2626", "#EC4899", "#8B5CF6", "#7C3AED", "#475569",
  "#1F2937", "#6B7280",
];

// Panel de MiniDeck. Sin frameworks: el estado vive en `S` y cada cambio
// vuelve a pintar lo que corresponde. Todo texto del usuario entra con
// textContent (nunca innerHTML). Las rutas son relativas a /<token>/.
import {
  ACTION_TYPES,
  MAX_TEXT,
  MEDIA_KEYS,
  MIC_OPS,
  OBS_OPS,
  OBS_SPECIAL_INPUTS,
  SWATCHES,
  actionSummary,
  cloneWithNewIds,
  collectIds,
  comboFromEvent,
  dangerReasons,
  defaultAction,
  ICON_HASH_RE,
  describeError,
  describeIconError,
  formatKeys,
  defaultIconName,
  hasShell,
  hotkeyProblem,
  iconFetchRequest,
  iconImageProblem,
  iconProblem,
  itemKind,
  panelHashAction,
  parseKeys,
  sendsKeys,
  slugify,
  textColorOn,
  textProblem,
  uniqueId,
} from "./model.js";

const MAX_PROFILES = 16;
const STATUS_EVERY_MS = 2000;

/** Estado del panel. */
const S = {
  doc: null,
  rev: null,
  savedJson: "",
  allowShell: false,
  platform: "windows",
  canPickFile: false,
  profileIndex: 0,
  /** Carpetas abiertas (ids), de afuera hacia adentro. */
  path: [],
  selectedId: null,
  orient: "landscape",
  status: null,
  online: true,
  /** El editor se rehace entero solo cuando cambia la selección o la estructura. */
  editorFor: null,
  /** Set de íconos de /api/icons: { icons: nombre → figuras, defaults: tabla por defecto }. */
  icons: null,
  iconNames: new Set(),
  /** Repinta el selector de ícono del editor abierto (null si no hay). */
  refreshIconPicker: null,
  /** Fuentes de imagen que ofrece el servidor: app, steam, web, upload. */
  iconSources: [],
  /** true mientras el servidor obtiene una imagen (una a la vez). */
  iconBusy: false,
};

/** Máximo de un archivo subido (igual que MAX_UPLOAD_BYTES del servidor). */
const MAX_UPLOAD_BYTES = 512 * 1024;

// ---------------------------------------------------------------- utilidades

/** Crea un elemento. attrs: on* = listeners, class, dataset, resto = propiedades/atributos. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key === "style") Object.assign(el.style, value);
    else if (key in el && typeof value !== "string") el[key] = value;
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const ICONS = {
  plus: "M12 5v14M5 12h14",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  copy: "M8 8h11v11H8zM5 16V5h11",
  play: "M7 5l12 7-12 7z",
  folder: "M3 7h6l2 2h10v10H3z",
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
  alert: "M12 4l9 16H3zM12 10v4M12 17h.01",
  pencil: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  up: "M12 19V5M6 11l6-6 6 6",
  down: "M12 5v14M6 13l6 6 6-6",
  close: "M6 6l12 12M18 6L6 18",
  keyboard: "M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14h8",
  layers: "M12 4l9 5-9 5-9-5zM3 14l9 5 9-5",
  scenes: "M4 6h16v12H4zM9 6v12",
  stop: "M7 7h10v10H7z",
};

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", name === "grip" ? "3" : "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name] ?? "");
  svg.append(path);
  return svg;
}

/** Figuras y atributos que se dibujan (el servidor ya las validó; aquí se vuelve a filtrar). */
const DECK_SHAPES = {
  path: ["d"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
  line: ["x1", "y1", "x2", "y2"],
  rect: ["x", "y", "width", "height", "rx", "ry"],
  polyline: ["points"],
};

/** Un ícono del set, armado con createElementNS a partir de sus figuras. Nunca innerHTML. */
function deckIcon(name) {
  const svg = icon("");
  svg.replaceChildren();
  const shapes = S.icons && typeof name === "string" && Object.hasOwn(S.icons.icons, name) ? S.icons.icons[name] : [];
  for (const shape of shapes) {
    if (!Object.hasOwn(DECK_SHAPES, shape.tag)) continue;
    const node = document.createElementNS("http://www.w3.org/2000/svg", shape.tag);
    for (const attr of DECK_SHAPES[shape.tag]) {
      if (Object.hasOwn(shape.attrs, attr)) node.setAttribute(attr, String(shape.attrs[attr]));
    }
    svg.append(node);
  }
  return svg;
}

/** El ícono que verá el iPad: el elegido si está en el set; si no, el por defecto. */
function resolvedIconName(item) {
  if (typeof item.icon === "string" && S.iconNames.has(item.icon)) return item.icon;
  return S.icons ? defaultIconName(item, S.icons.defaults) : null;
}

/** La imagen del botón, si tiene una bien formada (la sirve el panel; CSP img-src 'self'). */
function deckImage(item) {
  if (typeof item.iconImage !== "string" || !ICON_HASH_RE.test(item.iconImage)) return null;
  return h("img", { class: "deck-img", src: `api/icon-image/${item.iconImage}`, alt: "", draggable: false });
}

const $ = (id) => document.getElementById(id);

/** append que se salta null, undefined y false (el append del DOM los escribiría como texto). */
function add(parent, ...children) {
  parent.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
}

/** true si el puntero está en la mitad de abajo (o derecha) del elemento. */
function inSecondHalf(event, el, axis) {
  const rect = el.getBoundingClientRect();
  return axis === "x" ? event.clientX > rect.left + rect.width / 2 : event.clientY > rect.top + rect.height / 2;
}

async function api(path, body) {
  const init = body === undefined
    ? { method: "GET" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const res = await fetch(path, { ...init, cache: "no-store", credentials: "omit" });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data: data ?? {} };
}

let toastTimer = 0;
function toast(text, kind = "info", ms = 3500) {
  const el = $("toast");
  el.replaceChildren(h("span", {}, text));
  el.className = `toast ${kind}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  if (ms > 0) toastTimer = setTimeout(() => (el.hidden = true), ms);
  return el;
}

function banner(content, kind = "warn") {
  const el = $("banner");
  if (!content) {
    el.hidden = true;
    el.replaceChildren();
    return;
  }
  el.className = `banner ${kind === "error" ? "error" : ""}`;
  el.replaceChildren(...[].concat(content));
  el.hidden = false;
}

// ---------------------------------------------------------------- modales

function modal(build, { onClose } = {}) {
  const back = h("div", { class: "modal-back" });
  const box = h("div", { class: "modal", role: "dialog", "aria-modal": "true" });
  add(back, box);
  const close = (value) => {
    back.remove();
    document.removeEventListener("keydown", onKey, true);
    onClose?.(value);
  };
  const onKey = (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      close(null);
    }
  };
  document.addEventListener("keydown", onKey, true);
  back.addEventListener("mousedown", (event) => {
    if (event.target === back) close(null);
  });
  build(box, close);
  add($("modal-root"), back);
  box.querySelector("input, button.primary, button")?.focus();
  return close;
}

function confirmModal(title, text, { okText = "Aceptar", danger = false, list = [] } = {}) {
  return new Promise((resolve) => {
    modal(
      (box, close) => {
        add(box, 
          h("h3", {}, title),
          text ? h("p", {}, text) : null,
          list.length ? h("div", { class: "danger-box" }, icon("alert"), h("ul", {}, list.map((item) => h("li", {}, item)))) : null,
          h(
            "div",
            { class: "buttons" },
            h("button", { class: "btn ghost", onclick: () => close(false) }, "Cancelar"),
            h("button", { class: `btn ${danger ? "danger" : "primary"}`, onclick: () => close(true) }, okText),
          ),
        );
      },
      { onClose: (value) => resolve(value === true) },
    );
  });
}

function promptModal(title, value, { okText = "Aceptar", maxLength = 64 } = {}) {
  return new Promise((resolve) => {
    modal(
      (box, close) => {
        const input = h("input", { type: "text", value, maxLength });
        const ok = () => {
          const text = input.value.trim();
          if (text.length > 0) close(text);
        };
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") ok();
        });
        add(box, 
          h("h3", {}, title),
          h("div", { class: "field" }, input),
          h(
            "div",
            { class: "buttons" },
            h("button", { class: "btn ghost", onclick: () => close(null) }, "Cancelar"),
            h("button", { class: "btn primary", onclick: ok }, okText),
          ),
        );
        setTimeout(() => input.select());
      },
      { onClose: (text) => resolve(typeof text === "string" ? text : null) },
    );
  });
}

// ---------------------------------------------------------------- modelo

const profile = () => S.doc?.profiles[S.profileIndex];

/** Lo que se ve: el perfil y las carpetas abiertas (se corta donde una ya no existe). */
function walk() {
  const current = profile();
  if (!current) return { items: [], trail: [] };
  let items = current.buttons;
  const trail = [];
  for (const id of S.path) {
    const folder = items.find((item) => item.id === id && itemKind(item) === "folder");
    if (!folder) break;
    trail.push(folder);
    items = folder.buttons;
  }
  if (trail.length !== S.path.length) S.path = trail.map((folder) => folder.id);
  return { items, trail };
}

/** Busca un ítem en todo el documento: dónde está y quién lo contiene. */
function locate(id, doc = S.doc) {
  const search = (list, profileIndex, parents) => {
    for (let index = 0; index < list.length; index++) {
      const item = list[index];
      if (item.id === id) return { item, list, index, profileIndex, parents };
      if (Array.isArray(item.buttons)) {
        const found = search(item.buttons, profileIndex, [...parents, item]);
        if (found) return found;
      }
    }
    return null;
  };
  for (let p = 0; p < doc.profiles.length; p++) {
    const found = search(doc.profiles[p].buttons, p, []);
    if (found) return found;
  }
  return null;
}

const selected = () => (S.selectedId ? locate(S.selectedId)?.item ?? null : null);

function isDirty() {
  return S.doc !== null && JSON.stringify(S.doc) !== S.savedJson;
}

/** Algo cambió en el documento: repinta lo que depende de él (no el editor). */
function changed({ editor = false } = {}) {
  renderDirty();
  renderProfiles();
  renderGrid();
  if (editor) renderEditor(true);
  else {
    renderEditorHead();
    // El "Por defecto" depende de la acción, que pudo cambiar sin rehacer el editor.
    S.refreshIconPicker?.();
  }
}

// ---------------------------------------------------------------- carga y guardado

async function load() {
  if (!S.icons) {
    const icons = await api("api/icons");
    if (icons.status === 200 && icons.data && typeof icons.data.icons === "object") {
      S.icons = icons.data;
      S.iconNames = new Set(Object.keys(icons.data.icons));
    }
  }
  const { status, data } = await api("api/deck");
  if (status !== 200) {
    banner("No se pudo leer la configuración. Recarga la página.", "error");
    return;
  }
  S.doc = data.doc;
  S.rev = data.rev;
  S.savedJson = JSON.stringify(S.doc);
  S.allowShell = data.allowShell === true;
  S.platform = data.platform;
  S.canPickFile = data.canPickFile === true;
  S.iconSources = Array.isArray(data.iconSources) ? data.iconSources : [];
  S.profileIndex = Math.min(S.profileIndex, S.doc.profiles.length - 1);
  if (S.selectedId && !locate(S.selectedId)) S.selectedId = null;
  if (data.error) {
    banner(
      [
        h("span", { class: "grow" }, `${data.error}. Se muestran los botones en uso; al guardar se reemplaza el archivo (lo anterior queda en buttons.local.bak.json).`),
      ],
      "warn",
    );
  } else {
    banner(null);
  }
  renderAll();
}

async function save() {
  if (!isDirty()) return;
  const button = $("btn-save");
  button.disabled = true;
  button.textContent = "Guardando…";
  try {
    const { status, data } = await api("api/save", { doc: S.doc, rev: S.rev });
    if (status === 200 && data.ok) {
      S.rev = data.rev;
      S.savedJson = JSON.stringify(S.doc);
      banner(null);
      const n = data.notified ?? 0;
      toast(n > 0 ? `Guardado. Se actualizó ${n === 1 ? "1 iPad" : `${n} iPads`}.` : "Guardado.", "ok");
    } else if (status === 409) {
      banner(
        [
          h("span", { class: "grow" }, "El archivo de botones cambió fuera de este panel (otra pestaña o una edición a mano). Recarga para ver la versión actual; tus cambios de aquí se pierden."),
          h("button", { class: "btn small", onclick: () => void load() }, "Recargar"),
        ],
        "error",
      );
    } else if (status === 403) {
      banner("La sesión del panel ya no vale (¿se reinició MiniDeck?). Abre la URL nueva que muestra la consola.", "error");
    } else {
      toast(`No se guardó: ${data.message ?? describeError(data.error ?? "error")}`, "error", 9000);
    }
  } catch {
    toast("No se guardó: MiniDeck no responde.", "error", 6000);
  } finally {
    button.textContent = "Guardar";
    renderDirty();
  }
}

// ---------------------------------------------------------------- pintado

function renderAll() {
  renderDirty();
  renderProfiles();
  renderGrid();
  renderEditor(true);
}

function renderDirty() {
  const dirty = isDirty();
  $("dirty").hidden = !dirty;
  $("btn-save").disabled = !dirty;
  $("btn-discard").disabled = !dirty;
}

function countItems(items) {
  return items.reduce((n, item) => n + 1 + (Array.isArray(item.buttons) ? countItems(item.buttons) : 0), 0);
}

// --- Perfiles

let dragProfile = null;

function renderProfiles() {
  const list = $("profile-list");
  list.replaceChildren();
  if (!S.doc) return;
  S.doc.profiles.forEach((p, index) => {
    const li = h(
      "li",
      {
        class: `profile${index === S.profileIndex ? " on" : ""}`,
        draggable: true,
        onclick: () => selectProfile(index),
        ondblclick: () => void renameProfile(index),
        ondragstart: (event) => {
          dragProfile = index;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", `perfil:${index}`);
          li.classList.add("dragging");
        },
        ondragend: () => {
          dragProfile = null;
          renderProfiles();
        },
        ondragover: (event) => {
          if (dragProfile === null) return;
          event.preventDefault();
          const after = inSecondHalf(event, li, "y");
          li.classList.toggle("drop-after", after);
          li.classList.toggle("drop-before", !after);
        },
        ondragleave: () => li.classList.remove("drop-before", "drop-after"),
        ondrop: (event) => {
          if (dragProfile === null) return;
          event.preventDefault();
          const after = inSecondHalf(event, li, "y");
          moveProfile(dragProfile, index + (after ? 1 : 0));
        },
      },
      h("span", { class: "grip" }, icon("grip")),
      h("span", { class: "name", title: p.name }, p.name),
      h("span", { class: "count" }, String(countItems(p.buttons))),
      h(
        "span",
        { class: "tools" },
        h("button", {
          class: "icon-btn",
          title: "Renombrar",
          "aria-label": `Renombrar ${p.name}`,
          onclick: (event) => {
            event.stopPropagation();
            void renameProfile(index);
          },
        }, icon("pencil")),
        h("button", {
          class: "icon-btn danger",
          title: S.doc.profiles.length === 1 ? "Tiene que quedar al menos un perfil" : "Borrar perfil",
          "aria-label": `Borrar ${p.name}`,
          disabled: S.doc.profiles.length === 1,
          onclick: (event) => {
            event.stopPropagation();
            void deleteProfile(index);
          },
        }, icon("trash")),
      ),
    );
    add(list, li);
  });
  $("btn-add-profile").disabled = S.doc.profiles.length >= MAX_PROFILES;
}

function selectProfile(index) {
  if (index === S.profileIndex) return;
  S.profileIndex = index;
  S.path = [];
  S.selectedId = null;
  renderProfiles();
  renderGrid();
  renderEditor(true);
}

function moveProfile(from, to) {
  const list = S.doc.profiles;
  const current = list[S.profileIndex];
  const [moved] = list.splice(from, 1);
  list.splice(to > from ? to - 1 : to, 0, moved);
  S.profileIndex = list.indexOf(current);
  changed();
}

async function addProfile() {
  if (S.doc.profiles.length >= MAX_PROFILES) return;
  const name = await promptModal("Nuevo perfil", "Perfil nuevo", { okText: "Crear" });
  if (!name) return;
  const taken = new Set(S.doc.profiles.map((p) => p.id));
  S.doc.profiles.push({ id: uniqueId(slugify(name, "perfil"), taken), name: name.slice(0, 64), buttons: [] });
  S.profileIndex = S.doc.profiles.length - 1;
  S.path = [];
  S.selectedId = null;
  changed({ editor: true });
}

async function renameProfile(index) {
  const p = S.doc.profiles[index];
  const name = await promptModal("Renombrar perfil", p.name, { okText: "Renombrar" });
  if (!name || name === p.name) return;
  p.name = name.slice(0, 64);
  changed();
}

async function deleteProfile(index) {
  if (S.doc.profiles.length <= 1) return;
  const p = S.doc.profiles[index];
  const n = countItems(p.buttons);
  const ok = await confirmModal(`¿Borrar el perfil «${p.name}»?`, n > 0 ? `Se borran también sus ${n} botones y carpetas.` : "", {
    okText: "Borrar",
    danger: true,
  });
  if (!ok) return;
  S.doc.profiles.splice(index, 1);
  S.profileIndex = Math.max(0, Math.min(S.profileIndex >= index ? S.profileIndex - 1 : S.profileIndex, S.doc.profiles.length - 1));
  if (S.profileIndex < 0) S.profileIndex = 0;
  S.path = [];
  S.selectedId = null;
  changed({ editor: true });
}

// --- Grilla (vista previa del iPad)

let dragItem = null;

function renderGrid() {
  const grid = $("grid");
  const ipad = $("ipad");
  ipad.className = `ipad ${S.orient}`;
  // La app: columnas de unos 180 pt (1024 → 5, 768 → 4).
  grid.style.setProperty("--cols", S.orient === "landscape" ? "5" : "4");
  grid.replaceChildren();
  if (!S.doc) return;

  const tabs = $("ipad-tabs");
  tabs.replaceChildren(
    ...S.doc.profiles.map((p, index) =>
      h("span", { class: index === S.profileIndex ? "on" : "", onclick: () => selectProfile(index) }, p.name),
    ),
  );

  const { items, trail } = walk();
  const folderBar = $("ipad-folder");
  folderBar.hidden = trail.length === 0;
  if (trail.length > 0) {
    folderBar.replaceChildren(
      h("button", { onclick: () => openPath(S.path.slice(0, -1)) }, "‹ Atrás"),
      h("span", {}, trail[trail.length - 1].label),
    );
  }
  renderCrumbs(trail);

  for (const item of items) add(grid, cell(item));
  add(grid, 
    h("div", {
      class: "cell add",
      title: "Agregar botón",
      role: "button",
      tabIndex: 0,
      onclick: () => addItem(),
      onkeydown: (event) => {
        if (event.key === "Enter") addItem();
      },
    }, icon("plus")),
  );
}

function cell(item) {
  const kind = itemKind(item);
  const danger = dangerReasons(item).length > 0;
  const badIcon = iconImageProblem(item) ?? (S.icons ? iconProblem(item, S.iconNames) : null);
  const image = deckImage(item);
  const shellOff = !S.allowShell && hasShell(item);
  const color = /^#[0-9a-f]{6}$/i.test(item.color ?? "") ? item.color : "#475569";
  const sub =
    kind === "folder" ? `${item.buttons.length} ${item.buttons.length === 1 ? "botón" : "botones"}`
      : kind === "scenes" ? "Escenas de OBS"
        : actionSummary(item.action, S.platform);
  const el = h(
    "div",
    {
      class: `cell${item.id === S.selectedId ? " selected" : ""}${danger ? " danger" : ""}${shellOff ? " disabled-shell" : ""}`,
      style: { background: color, color: textColorOn(color) },
      draggable: true,
      tabIndex: 0,
      role: "button",
      title: shellOff ? "Shell deshabilitado (allowShell es false)" : item.label,
      onclick: () => select(item.id),
      ondblclick: () => {
        if (kind === "folder") openPath([...S.path, item.id]);
      },
      onkeydown: (event) => {
        if (event.key === "Enter") {
          if (kind === "folder" && event.shiftKey) openPath([...S.path, item.id]);
          else select(item.id);
        }
      },
      ondragstart: (event) => {
        dragItem = item.id;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", item.id);
        setTimeout(() => el.classList.add("dragging"));
      },
      ondragend: () => {
        dragItem = null;
        renderGrid();
      },
      ondragover: (event) => {
        if (dragItem === null || dragItem === item.id) return;
        event.preventDefault();
        const after = inSecondHalf(event, el, "x");
        el.classList.toggle("drop-after", after);
        el.classList.toggle("drop-before", !after);
      },
      ondragleave: () => el.classList.remove("drop-before", "drop-after"),
      ondrop: (event) => {
        if (dragItem === null || dragItem === item.id) return;
        event.preventDefault();
        const after = inSecondHalf(event, el, "x");
        reorder(dragItem, item.id, after);
      },
    },
    kind !== "button" ? h("span", { class: "kind" }, icon(kind === "folder" ? "folder" : "scenes")) : null,
    danger ? h("span", { class: "danger-tag", title: dangerReasons(item).join(". ") }, icon("alert")) : null,
    badIcon ? h("span", { class: "icon-tag", title: badIcon }, icon("alert")) : null,
    image ? h("span", { class: "deck-icon" }, image)
      : resolvedIconName(item) ? h("span", { class: "deck-icon" }, deckIcon(resolvedIconName(item))) : null,
    h("span", { class: "label" }, item.label || "(sin nombre)"),
    sub ? h("span", { class: "sub" }, sub) : null,
  );
  return el;
}

function renderCrumbs(trail) {
  const nav = $("crumbs");
  const p = profile();
  const parts = [{ label: p?.name ?? "", path: [] }, ...trail.map((folder, i) => ({ label: folder.label, path: S.path.slice(0, i + 1) }))];
  nav.replaceChildren(
    ...parts.flatMap((part, i) => {
      const last = i === parts.length - 1;
      const node = last
        ? h("span", { class: "current" }, part.label)
        : h("button", { onclick: () => openPath(part.path) }, part.label);
      return i === 0 ? [node] : [h("span", { class: "slash" }, "/"), node];
    }),
  );
}

function openPath(path) {
  S.path = path;
  S.selectedId = null;
  renderGrid();
  renderEditor(true);
}

function select(id) {
  S.selectedId = id;
  renderGrid();
  renderEditor(true);
}

/** Mueve `id` antes o después de `targetId` (en la misma lista). */
function reorder(id, targetId, after) {
  const from = locate(id);
  const to = locate(targetId);
  if (!from || !to || from.list !== to.list) return;
  const list = from.list;
  const [moved] = list.splice(from.index, 1);
  const target = list.findIndex((item) => item.id === targetId);
  list.splice(target + (after ? 1 : 0), 0, moved);
  changed();
}

function addItem() {
  const taken = collectIds(S.doc);
  const item = {
    id: uniqueId(slugify("Botón nuevo"), taken),
    label: "Botón nuevo",
    color: SWATCHES[walk().items.length % SWATCHES.length],
    action: defaultAction("hotkey"),
  };
  walk().items.push(item);
  S.selectedId = item.id;
  changed({ editor: true });
}

// ---------------------------------------------------------------- editor

/** Cambia el tipo de un ítem (acción, carpeta o carpeta de escenas). */
async function setKind(item, value) {
  const kind = itemKind(item);
  if (value === "folder" || value === "obs-scenes") {
    if (kind === "folder" && value === "obs-scenes" && item.buttons.length > 0) {
      const ok = await confirmModal("¿Convertir en carpeta de escenas?", `Se borran los ${item.buttons.length} botones de la carpeta.`, {
        okText: "Convertir",
        danger: true,
      });
      if (!ok) return renderEditor(true);
    }
    delete item.action;
    if (value === "folder") {
      item.type = "folder";
      if (!Array.isArray(item.buttons)) item.buttons = [];
    } else {
      item.type = "obs-scenes";
      delete item.buttons;
    }
  } else {
    if (kind === "folder" && item.buttons.length > 0) {
      const ok = await confirmModal("¿Convertir la carpeta en botón?", `Se borran los ${item.buttons.length} botones de la carpeta.`, {
        okText: "Convertir",
        danger: true,
      });
      if (!ok) return renderEditor(true);
    }
    delete item.type;
    delete item.buttons;
    if (item.action?.type !== value) item.action = defaultAction(value);
  }
  changed({ editor: true });
}

function kindValue(item) {
  const kind = itemKind(item);
  if (kind === "folder") return "folder";
  if (kind === "scenes") return "obs-scenes";
  return item.action?.type ?? "hotkey";
}

function renderEditorHead() {
  const head = document.querySelector(".editor-head");
  const item = selected();
  if (!head || !item) return;
  const color = /^#[0-9a-f]{6}$/i.test(item.color ?? "") ? item.color : "#475569";
  const swatch = head.querySelector(".swatch-big");
  swatch.style.background = color;
  swatch.style.color = textColorOn(color);
  head.querySelector("h3").textContent = item.label || "(sin nombre)";
  const box = document.querySelector("[data-danger]");
  if (box) fillDanger(box, item);
}

function fillDanger(box, item) {
  const reasons = dangerReasons(item);
  box.hidden = reasons.length === 0;
  box.replaceChildren(
    icon("alert"),
    h("div", {}, h("b", {}, "Acción peligrosa"), h("ul", {}, reasons.map((reason) => h("li", {}, reason))),
      h("div", {}, "Cualquiera que tenga el token del iPad puede dispararla. Úsala solo si sabes lo que hace.")),
  );
}

function renderEditor(force = false) {
  const root = $("editor");
  const item = selected();
  const key = item ? item.id : `perfil:${S.profileIndex}`;
  if (!force && S.editorFor === key) return;
  S.editorFor = key;
  S.refreshIconPicker = null;
  stopRecording();
  root.replaceChildren();
  if (!S.doc) return;

  if (!item) {
    const p = profile();
    add(root, 
      h("div", { class: "editor-head" },
        h("div", { class: "swatch-big", style: { background: "var(--box-2)", color: "var(--text-2)" } }, icon("layers")),
        h("div", { class: "meta" }, h("h3", {}, p?.name ?? ""), h("div", { class: "id" }, `perfil · ${p?.id ?? ""}`))),
      h("div", { class: "info-box" },
        "Elige un botón de la grilla para editarlo, o crea uno con ", h("b", {}, "+"), ". ",
        "Los cambios llegan al iPad al guardar, sin desconectarlo."),
      S.allowShell
        ? h("div", { class: "danger-box" }, icon("alert"), h("div", {}, h("b", {}, "allowShell está activo. "), "Los botones shell ejecutan comandos en este PC."))
        : null,
    );
    return;
  }

  const kind = itemKind(item);
  const color = /^#[0-9a-f]{6}$/i.test(item.color ?? "") ? item.color : "#475569";
  const shellLocked = !S.allowShell && hasShell(item);

  add(root, 
    h("div", { class: "editor-head" },
      h("div", { class: "swatch-big", style: { background: color, color: textColorOn(color) } },
        icon(kind === "folder" ? "folder" : kind === "scenes" ? "scenes" : "keyboard")),
      h("div", { class: "meta" }, h("h3", {}, item.label || "(sin nombre)"), h("div", { class: "id" }, `id · ${item.id}`))),
  );

  const dangerBox = h("div", { class: "danger-box", dataset: { danger: "1" } });
  fillDanger(dangerBox, item);
  add(root, dangerBox);

  if (shellLocked) {
    add(root, h("div", { class: "info-box" },
      "Este botón usa shell y allowShell está en false: el iPad recibe error al tocarlo. ",
      "Puedes cambiarle nombre, color o lugar, o borrarlo, pero no su acción."));
  }

  // Nombre
  const labelInput = h("input", {
    type: "text",
    value: item.label,
    maxLength: 64,
    oninput: () => {
      item.label = labelInput.value;
      labelInput.classList.toggle("bad", labelInput.value.length === 0);
      changed();
    },
  });
  add(root, h("div", { class: "field" }, h("label", {}, "Nombre"), labelInput));

  // Color
  const hexInput = h("input", { type: "text", value: color.toUpperCase(), maxLength: 7, class: "mono" });
  const picker = h("input", { type: "color", value: color.toLowerCase() });
  const swatches = h("div", { class: "swatches" });
  const setColor = (value, from) => {
    if (!/^#[0-9a-f]{6}$/i.test(value)) {
      hexInput.classList.add("bad");
      return;
    }
    hexInput.classList.remove("bad");
    item.color = value.toUpperCase();
    if (from !== "hex") hexInput.value = item.color;
    if (from !== "picker") picker.value = item.color.toLowerCase();
    for (const b of swatches.children) b.classList.toggle("on", b.dataset.color === item.color);
    changed();
  };
  picker.addEventListener("input", () => setColor(picker.value, "picker"));
  hexInput.addEventListener("input", () => setColor(hexInput.value.startsWith("#") ? hexInput.value : `#${hexInput.value}`, "hex"));
  for (const swatch of SWATCHES) {
    add(swatches, h("button", {
      class: swatch === item.color?.toUpperCase() ? "on" : "",
      style: { background: swatch },
      dataset: { color: swatch },
      title: swatch,
      "aria-label": `Color ${swatch}`,
      onclick: () => setColor(swatch),
    }));
  }
  add(root, h("div", { class: "field" }, h("label", {}, "Color"), h("div", { class: "row" }, picker, h("div", { class: "grow" }, hexInput)), swatches));

  // Ícono: "Por defecto" (según la acción) o uno del set.
  const iconGrid = h("div", { class: "icon-grid", role: "listbox", "aria-label": "Ícono" });
  const iconWarn = h("div", { class: "danger-box icon-warn" });
  const paintIconPicker = () => {
    const current = item.icon;
    const fallback = S.icons ? defaultIconName(item, S.icons.defaults) : null;
    const choice = (name, label, on) => h("button", {
      type: "button",
      class: `icon-choice${on ? " on" : ""}`,
      title: label,
      "aria-label": label,
      "aria-selected": on ? "true" : "false",
      onclick: () => {
        if (name === null) delete item.icon;
        else item.icon = name;
        changed();
      },
    }, name === null ? h("span", { class: "icon-default" }, fallback ? deckIcon(fallback) : null, "Por defecto") : deckIcon(name));
    iconGrid.replaceChildren(
      choice(null, fallback ? `Por defecto (${fallback})` : "Por defecto", current === undefined),
      ...[...S.iconNames].map((name) => choice(name, name, current === name)),
    );
    const problem = S.icons ? iconProblem(item, S.iconNames) : null;
    iconWarn.hidden = problem === null;
    iconWarn.replaceChildren(...(problem ? [icon("alert"), h("div", {}, problem)] : []));
  };
  const imageField = iconImageField(item);
  S.refreshIconPicker = () => {
    paintIconPicker();
    imageField.paint();
  };
  paintIconPicker();
  add(root, imageField.el);
  add(root, h("div", { class: "field" }, h("label", {}, "Ícono"), iconWarn, iconGrid,
    h("span", { class: "help" }, S.icons ? "El iPad lo dibuja en una versión próxima." : "No se pudo cargar el set de íconos.")));

  // Tipo
  const kindSelect = h("select", { disabled: shellLocked, onchange: () => void setKind(item, kindSelect.value) },
    h("optgroup", { label: "Botón" },
      ACTION_TYPES.map((type) => h("option", {
        value: type.value,
        disabled: type.value === "shell" && !S.allowShell,
      }, type.value === "shell" && !S.allowShell ? `${type.label} — deshabilitado (allowShell)` : type.label))),
    h("optgroup", { label: "Carpeta" },
      h("option", { value: "folder" }, "Carpeta"),
      h("option", { value: "obs-scenes" }, "Carpeta de escenas de OBS")));
  kindSelect.value = kindValue(item);
  add(root, h("div", { class: "field" }, h("label", {}, "Tipo"), kindSelect));

  // Formulario según el tipo
  if (kind === "button") {
    const form = h("div", { class: "action-form" });
    renderActionForm(form, item.action, { locked: shellLocked, rerender: () => renderEditor(true) });
    add(root, form);
  } else if (kind === "folder") {
    add(root, h("div", { class: "info-box" },
      `Contiene ${item.buttons.length} ${item.buttons.length === 1 ? "botón" : "botones"}. Hasta 3 niveles de carpetas. `,
      h("button", { class: "btn small", onclick: () => openPath([...S.path, item.id]) }, "Abrir carpeta")));
  } else {
    add(root, h("div", { class: "info-box" },
      "Se llena sola con las escenas de OBS (hasta 100). En el iPad, tocar una escena la pone en OBS."));
  }

  // Acciones
  const canTest = kind === "button";
  add(root, 
    h("div", { class: "editor-actions" },
      h("button", { class: "btn primary", disabled: !canTest, title: canTest ? "Ejecuta el botón en este PC" : "Una carpeta no se ejecuta", onclick: () => void testItem(item) }, icon("play"), "Probar"),
      h("button", {
        class: "btn",
        disabled: shellLocked,
        title: shellLocked ? "Con allowShell en false no se puede duplicar un shell" : "Duplicar",
        onclick: () => duplicate(item),
      }, icon("copy"), "Duplicar"),
      h("span", { class: "grow" }),
      h("button", { class: "btn danger", onclick: () => void remove(item) }, icon("trash"), "Borrar")),
  );
  add(root, moveField(item));
}

/**
 * Campo "Imagen" del editor: vista previa y Obtener ícono / Subir imagen /
 * Quitar imagen. El servidor hace todo el trabajo (extraer, descargar,
 * convertir y validar); aquí solo se guarda el hash que devuelve.
 */
function iconImageField(item) {
  const preview = h("div", { class: "icon-image-preview" });
  const warn = h("div", { class: "danger-box icon-warn" });
  const fileInput = h("input", { type: "file", accept: ".png,.ico,.jpg,.jpeg,image/png,image/jpeg,image/x-icon", hidden: true });
  const fetchBtn = h("button", { type: "button", class: "btn small" }, "Obtener ícono");
  const uploadBtn = h("button", { type: "button", class: "btn small" }, "Subir imagen");
  const removeBtn = h("button", { type: "button", class: "btn small danger" }, "Quitar imagen");

  const paint = () => {
    const image = deckImage(item);
    preview.replaceChildren(image ?? h("span", {}, "Sin imagen"));
    const request = iconFetchRequest(item, S.platform);
    const canFetch = request !== null && S.iconSources.includes(request.source);
    fetchBtn.disabled = S.iconBusy || !canFetch;
    fetchBtn.title = canFetch
      ? "Saca el ícono del programa, del juego de Steam o de la web del botón"
      : "Esta acción no tiene de dónde sacar un ícono (sirve con un .exe, .lnk o .url, steam://rungameid/… o una web)";
    uploadBtn.disabled = S.iconBusy || !S.iconSources.includes("upload");
    removeBtn.disabled = S.iconBusy || item.iconImage === undefined;
    const problem = iconImageProblem(item);
    warn.hidden = problem === null;
    warn.replaceChildren(...(problem ? [icon("alert"), h("div", {}, problem)] : []));
  };

  /** Pide la imagen al servidor y, si llega, la deja en el botón. */
  const obtain = async (path, body) => {
    if (S.iconBusy) return;
    S.iconBusy = true;
    paint();
    try {
      const { data } = await api(path, body);
      if (data.ok === true && typeof data.hash === "string" && ICON_HASH_RE.test(data.hash)) {
        item.iconImage = data.hash;
        changed();
        toast("Imagen lista. Guarda para mandarla al iPad.", "ok");
      } else {
        toast(describeIconError(typeof data.error === "string" ? data.error : "extract_failed"), "error", 6000);
      }
    } catch {
      toast("No se pudo hablar con el servidor.", "error", 6000);
    } finally {
      S.iconBusy = false;
      paint();
    }
  };

  fetchBtn.addEventListener("click", () => {
    const request = iconFetchRequest(item, S.platform);
    if (request) void obtain("api/icon/fetch", request);
  });
  uploadBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      toast(describeIconError("too_large"), "error", 6000);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      // "data:<tipo>;base64,<datos>": solo los datos; el servidor decide qué es.
      const text = typeof reader.result === "string" ? reader.result : "";
      const comma = text.indexOf(",");
      void obtain("api/icon/upload", { data: comma >= 0 ? text.slice(comma + 1) : "" });
    };
    reader.onerror = () => toast("No se pudo leer el archivo.", "error");
    reader.readAsDataURL(file);
  });
  removeBtn.addEventListener("click", () => {
    delete item.iconImage;
    changed();
  });

  paint();
  const el = h("div", { class: "field" },
    h("label", {}, "Imagen"),
    warn,
    h("div", { class: "icon-image" }, preview, h("div", { class: "icon-image-actions" }, fetchBtn, uploadBtn, removeBtn), fileInput),
    h("span", { class: "help" }, "Si el botón tiene imagen, el iPad la muestra en lugar del ícono."));
  return { el, paint };
}

/** Formulario de una acción (también para un paso de multi). Cambia `action` en el lugar. */
function renderActionForm(form, action, { locked = false, inStep = false, rerender }) {
  form.replaceChildren();
  const field = (label, ...children) => h("div", { class: "field" }, label ? h("label", {}, label) : null, ...children);

  switch (action.type) {
    case "hotkey": {
      const keys = h("div", { class: "keys" });
      const problem = h("div", { class: "problem" });
      const text = h("input", { type: "text", class: "mono", value: (action.keys ?? []).join(" + "), disabled: locked, placeholder: "ctrl + shift + s" });
      const paint = () => {
        keys.replaceChildren();
        add(keys, (action.keys ?? []).flatMap((key, i) => [
          i > 0 ? h("span", { class: "plus" }, "+") : null,
          h("kbd", {}, formatKeys([key], S.platform)),
        ]));
        problem.textContent = hotkeyProblem(action.keys) ?? "";
      };
      text.addEventListener("input", () => {
        action.keys = parseKeys(text.value);
        paint();
        changed();
      });
      const rec = h("button", { class: "btn", disabled: locked }, icon("keyboard"), "Grabar atajo");
      rec.addEventListener("click", () => {
        if (recording) {
          stopRecording();
          return;
        }
        startRecording(rec, (combo, done) => {
          action.keys = combo;
          text.value = combo.join(" + ");
          paint();
          changed();
        });
      });
      paint();
      add(form, 
        field(inStep ? null : "Atajo", keys, h("div", { class: "row" }, rec, h("div", { class: "grow" }, text)), problem),
        inStep ? null : h("span", { class: "help" }, "Al grabar, presiona la combinación. Algunas (Ctrl+W, Ctrl+T, Win+L) las toma el navegador o Windows: escríbelas a mano."),
      );
      break;
    }
    case "open": {
      const target = h("input", { type: "text", value: action.target ?? "", disabled: locked, placeholder: S.platform === "macos" ? "Safari o /Applications/…" : "notepad o C:\\Programas\\app.exe" });
      target.addEventListener("input", () => {
        action.target = target.value;
        changed();
      });
      const browse = S.canPickFile
        ? h("button", {
          class: "btn",
          disabled: locked,
          onclick: async () => {
            browse.disabled = true;
            browse.textContent = "Elige en la ventana…";
            try {
              const { data } = await api("api/pick-file", {});
              if (data.ok && typeof data.path === "string") {
                target.value = data.path;
                action.target = data.path;
                changed();
              } else if (!data.ok) {
                toast(data.error === "busy" ? "Ya hay un selector abierto." : "No se pudo abrir el selector.", "error");
              }
            } finally {
              browse.disabled = false;
              browse.textContent = "Examinar…";
            }
          },
        }, "Examinar…")
        : null;
      const admin = h("input", {
        type: "checkbox",
        checked: action.admin === true,
        disabled: locked,
        onchange: () => {
          if (admin.checked) action.admin = true;
          else delete action.admin;
          changed();
          rerender?.();
        },
      });
      add(form, 
        field(inStep ? null : "Programa, archivo o carpeta", h("div", { class: "row" }, h("div", { class: "grow" }, target), browse)),
        h("label", { class: "check" }, admin, h("span", {}, "Abrir como administrador ", h("span", { class: "help" }, S.platform === "windows" ? "(pide UAC)" : "(solo Windows)"))),
      );
      break;
    }
    case "url": {
      const url = h("input", { type: "text", value: action.url ?? "", disabled: locked, placeholder: "https://… o steam://…" });
      url.addEventListener("input", () => {
        action.url = url.value.trim();
        url.classList.toggle("bad", !/^(https?|steam):\/\/\S+$/i.test(action.url));
        changed();
      });
      add(form, field(inStep ? null : "Dirección (http, https o steam)", url));
      break;
    }
    case "media":
      add(form, field(inStep ? null : "Tecla", selectFor(MEDIA_KEYS, action.key, (value) => {
        action.key = value;
        changed();
      }, locked)));
      break;
    case "text": {
      // El texto va EXACTO, sin diálogos ni recortes: el espacio final importa.
      const input = h("input", { type: "text", class: "mono", value: action.text ?? "", disabled: locked, maxLength: MAX_TEXT, placeholder: "/equipo-experto " });
      const problem = h("div", { class: "problem" });
      const paint = () => {
        problem.textContent = textProblem(action.text) ?? "";
        input.classList.toggle("bad", problem.textContent !== "");
      };
      input.addEventListener("input", () => {
        action.text = input.value;
        paint();
        changed();
      });
      paint();
      add(form,
        field(inStep ? null : "Texto que escribe", input, problem),
        h("span", { class: "help" }, "Se escribe tal cual en la ventana que tenga el foco, espacios incluidos. No lleva Enter: el envío lo haces tú."),
      );
      break;
    }
    case "mic":
      add(form, field(inStep ? null : "Micrófono del PC", selectFor(MIC_OPS, action.op, (value) => {
        action.op = value;
        changed();
      }, locked)));
      break;
    case "obs": {
      const extra = h("div", {});
      const paintExtra = () => {
        extra.replaceChildren();
        if (action.op === "scene") {
          const listId = `scenes-${Math.random().toString(36).slice(2)}`;
          const name = h("input", { type: "text", value: action.name ?? "", list: listId, disabled: locked, maxLength: 256, placeholder: "Nombre de la escena" });
          name.addEventListener("input", () => {
            action.name = name.value;
            changed();
          });
          add(extra, field("Escena", name, h("datalist", { id: listId }, (S.status?.obs.scenes ?? []).map((scene) => h("option", { value: scene })))));
        } else if (action.op === "mute-toggle") {
          const listId = `inputs-${Math.random().toString(36).slice(2)}`;
          const input = h("input", { type: "text", value: action.input ?? "", list: listId, disabled: locked, maxLength: 256, placeholder: "@mic1 o el nombre del input" });
          input.addEventListener("input", () => {
            action.input = input.value;
            changed();
          });
          add(extra, field("Input de audio", input, h("datalist", { id: listId }, OBS_SPECIAL_INPUTS.map((name) => h("option", { value: name }))),
            h("span", { class: "help" }, "@mic1 = Mic/Aux de OBS, @desktop1 = audio del escritorio. Así sigue funcionando aunque renombres el input.")));
        }
      };
      add(form, field(inStep ? null : "Acción de OBS", selectFor(OBS_OPS, action.op, (value) => {
        action.op = value;
        if (value !== "scene") delete action.name;
        else action.name ??= "";
        if (value !== "mute-toggle") delete action.input;
        else action.input ??= "@mic1";
        paintExtra();
        changed();
      }, locked)), extra);
      paintExtra();
      if (S.status && !S.status.obs.configured && !inStep) add(form, h("span", { class: "help" }, "OBS no está configurado: crea obs.local.json (ver obs.example.json)."));
      break;
    }
    case "shell": {
      const cmd = h("textarea", { disabled: locked || !S.allowShell, maxLength: 4096, placeholder: "comando" });
      cmd.value = action.cmd ?? "";
      cmd.addEventListener("input", () => {
        action.cmd = cmd.value;
        changed();
      });
      add(form, field(inStep ? null : "Comando", cmd));
      break;
    }
    case "multi":
      renderSteps(form, action, locked);
      break;
    default:
      add(form, h("div", { class: "info-box" }, "Tipo de acción desconocido."));
  }
}

function selectFor(options, value, onChange, disabled = false) {
  const select = h("select", { disabled, onchange: () => onChange(select.value) },
    options.map((option) => h("option", { value: option.value }, option.label)));
  select.value = value;
  return select;
}

/** Pasos de una multi: acciones y esperas, reordenables. */
function renderSteps(form, action, locked) {
  const steps = action.steps;
  const list = h("div", { class: "steps" });
  const repaint = () => {
    renderSteps(form, action, locked);
    changed();
  };
  const types = ACTION_TYPES.filter((type) => type.value !== "multi");
  let n = 0;
  steps.forEach((step, index) => {
    const isWait = step.wait !== undefined;
    if (!isWait) n++;
    const body = h("div", { class: "body" });
    const typeSelect = h("select", {
      disabled: locked || (!S.allowShell && step.type === "shell"),
      onchange: () => {
        steps[index] = typeSelect.value === "wait" ? { wait: 500 } : defaultAction(typeSelect.value);
        repaint();
      },
    },
    types.map((type) => h("option", { value: type.value, disabled: type.value === "shell" && !S.allowShell }, type.label)),
    h("option", { value: "wait" }, "Esperar"));
    typeSelect.value = isWait ? "wait" : step.type;
    add(body, typeSelect);
    if (isWait) {
      const ms = h("input", { type: "number", min: 1, max: 10000, step: 100, value: step.wait, disabled: locked });
      ms.addEventListener("input", () => {
        const value = Number(ms.value);
        step.wait = Number.isFinite(value) ? Math.round(value) : 0;
        ms.classList.toggle("bad", !(step.wait >= 1 && step.wait <= 10000));
        changed();
      });
      add(body, h("div", { class: "row" }, h("div", { class: "grow" }, ms), h("span", { class: "help" }, "ms (máx. 10 000)")));
    } else {
      const sub = h("div", {});
      renderActionForm(sub, step, { locked, inStep: true, rerender: repaint });
      add(body, sub);
    }
    const danger = !isWait && dangerReasons({ id: "x", action: step }).length > 0;
    add(list, h("div", { class: `step${isWait ? " wait" : ""}${danger ? " danger" : ""}` },
      h("span", { class: "num" }, isWait ? "⏱" : String(n)),
      body,
      h("div", { class: "tools" },
        h("button", { class: "icon-btn", title: "Subir", disabled: locked || index === 0, onclick: () => {
          [steps[index - 1], steps[index]] = [steps[index], steps[index - 1]];
          repaint();
        } }, icon("up")),
        h("button", { class: "icon-btn", title: "Bajar", disabled: locked || index === steps.length - 1, onclick: () => {
          [steps[index + 1], steps[index]] = [steps[index], steps[index + 1]];
          repaint();
        } }, icon("down")),
        h("button", { class: "icon-btn danger", title: "Quitar paso", disabled: locked || steps.length === 1, onclick: () => {
          steps.splice(index, 1);
          repaint();
        } }, icon("close")))));
  });
  form.replaceChildren(
    h("div", { class: "field" }, h("div", { class: "label" }, `Pasos (${steps.length} de 20)`), list),
    h("div", { class: "row field" },
      h("button", { class: "btn small", disabled: locked || steps.length >= 20, onclick: () => {
        steps.push(defaultAction("hotkey"));
        repaint();
      } }, icon("plus"), "Acción"),
      h("button", { class: "btn small", disabled: locked || steps.length >= 20, onclick: () => {
        steps.push({ wait: 500 });
        repaint();
      } }, icon("plus"), "Espera")),
    h("span", { class: "help" }, "Van en orden y se detiene en el primero que falla. Solo corre una multi a la vez."),
  );
}

/** "Mover a…": otro perfil o carpeta (nunca dentro de sí misma). */
function moveField(item) {
  const options = [];
  const inside = new Set();
  const mark = (node) => {
    inside.add(node.id);
    (node.buttons ?? []).forEach(mark);
  };
  mark(item);
  S.doc.profiles.forEach((p, pi) => {
    options.push({ value: `p:${pi}`, label: p.name });
    const walkFolders = (items, prefix) => {
      for (const node of items) {
        if (itemKind(node) !== "folder" || inside.has(node.id)) continue;
        options.push({ value: `f:${node.id}`, label: `${prefix} / ${node.label}` });
        walkFolders(node.buttons, `${prefix} / ${node.label}`);
      }
    };
    walkFolders(p.buttons, p.name);
  });
  const select = h("select", {},
    h("option", { value: "" }, "Mover a…"),
    options.map((option) => h("option", { value: option.value }, option.label)));
  select.addEventListener("change", () => {
    if (!select.value) return;
    moveTo(item, select.value);
  });
  return h("div", { class: "field", style: { marginTop: "12px" } }, select);
}

function moveTo(item, where) {
  const from = locate(item.id);
  if (!from) return;
  let target;
  let profileIndex;
  let path;
  if (where.startsWith("p:")) {
    profileIndex = Number(where.slice(2));
    target = S.doc.profiles[profileIndex].buttons;
    path = [];
  } else {
    const folder = locate(where.slice(2));
    if (!folder) return;
    profileIndex = folder.profileIndex;
    target = folder.item.buttons;
    path = [...folder.parents.map((parent) => parent.id), folder.item.id];
  }
  if (target === from.list) return;
  from.list.splice(from.index, 1);
  target.push(item);
  S.profileIndex = profileIndex;
  S.path = path;
  changed({ editor: true });
  toast(`«${item.label}» movido.`, "ok");
}

function duplicate(item) {
  const from = locate(item.id);
  if (!from) return;
  const copy = cloneWithNewIds(item, collectIds(S.doc));
  copy.label = `${item.label} (copia)`.slice(0, 64);
  from.list.splice(from.index + 1, 0, copy);
  S.selectedId = copy.id;
  changed({ editor: true });
}

async function remove(item) {
  const from = locate(item.id);
  if (!from) return;
  const n = Array.isArray(item.buttons) ? countItems(item.buttons) : 0;
  const ok = await confirmModal(`¿Borrar «${item.label}»?`, n > 0 ? `Es una carpeta: se borran también sus ${n} botones.` : "", {
    okText: "Borrar",
    danger: true,
  });
  if (!ok) return;
  from.list.splice(from.index, 1);
  S.selectedId = null;
  changed({ editor: true });
}

// ---------------------------------------------------------------- grabar atajo

let recording = null;

function startRecording(button, onCombo) {
  stopRecording();
  const onKey = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    const combo = comboFromEvent(event);
    if (combo.unsupported) {
      toast("Esa tecla no está permitida en un atajo.", "error");
      return;
    }
    onCombo(combo.keys, combo.done);
    if (combo.done) stopRecording();
  };
  const onBlur = () => stopRecording();
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", onBlur);
  button.classList.add("recording");
  button.lastChild.textContent = "Presiona el atajo… (clic para cancelar)";
  recording = () => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onBlur);
    button.classList.remove("recording");
    button.lastChild.textContent = "Grabar atajo";
  };
}

function stopRecording() {
  const stop = recording;
  recording = null;
  stop?.();
}

// ---------------------------------------------------------------- probar

/**
 * Cuenta regresiva SOLO visual: quien espera los 3 s es el servidor (ya
 * recibió la prueba). Cancelar le pide que la detenga.
 */
function countdown(seconds, onCancel) {
  return new Promise((resolve) => {
    let left = seconds;
    let timer = 0;
    const number = h("div", { class: "count-big" }, String(left));
    const close = modal((box, done) => {
      add(box, 
        h("h3", {}, "Cambia a la ventana de destino"),
        h("p", {}, "Las teclas van a la ventana que tenga el foco. Haz clic en ella antes de que llegue a cero."),
        number,
        h("div", { class: "buttons" }, h("button", { class: "btn ghost", onclick: () => done(false) }, "Cancelar")),
      );
    }, {
      onClose: (value) => {
        clearInterval(timer);
        if (value !== true) onCancel();
        resolve(value === true);
      },
    });
    timer = setInterval(() => {
      left--;
      if (left <= 0) close(true);
      else number.textContent = String(left);
    }, 1000);
  });
}

const TEST_POLL_MS = 300;
const TEST_POLL_LIMIT_MS = 10 * 60_000;

/** El resultado de la prueba `seq` según /api/status; null si no se supo. */
async function waitTestResult(seq) {
  const limit = Date.now() + TEST_POLL_LIMIT_MS;
  while (Date.now() < limit) {
    const { status, data } = await api("api/status");
    if (status !== 200) return null;
    const test = data.test;
    if (test?.last?.seq === seq) return test.last;
    // Otra prueba (otra pestaña) ya la reemplazó: no hay resultado que mostrar.
    if (!test || test.seq !== seq) return null;
    await new Promise((resolve) => setTimeout(resolve, TEST_POLL_MS));
  }
  return null;
}

function showTestResult(item, status, data) {
  if (status === 200 && data.ok) toast(`«${item.label}»: listo.`, "ok");
  else if (status === 400) toast(`No se puede probar: ${data.message ?? "el botón tiene un error"}`, "error", 8000);
  else if (status === 403) toast("La sesión del panel ya no vale: abre la URL nueva de la consola.", "error", 8000);
  else {
    const at = data.step ? ` (paso ${data.step} de ${data.total})` : "";
    toast(`«${item.label}»: ${describeError(data.error ?? "action_failed")}${at}`, "error", 7000);
  }
}

async function testItem(item) {
  const reasons = dangerReasons(item);
  if (reasons.length > 0) {
    const ok = await confirmModal("¿Probar una acción peligrosa?", "Se ejecuta de verdad en este PC.", {
      okText: "Ejecutar",
      danger: true,
      list: reasons,
    });
    if (!ok) return;
  }
  const button = { id: item.id, label: item.label || "x", color: item.color, action: item.action };
  const isMulti = item.action?.type === "multi";
  const probing = (seq) => {
    const el = toast(`Probando «${item.label}»…`, "info", 0);
    if (isMulti) {
      add(el, h("button", { class: "btn small", onclick: () => void api("api/test/stop", seq === undefined ? {} : { seq }) }, icon("stop"), "Detener"));
    }
  };
  try {
    // Con teclas el servidor responde al tiro (202) y espera él; aquí solo la cuenta.
    if (!sendsKeys(item)) probing();
    const { status, data } = await api("api/test", { button });
    if (status !== 202) {
      showTestResult(item, status, data);
      return;
    }
    const seq = data.seq;
    const go = await countdown(Math.max(1, Math.round((data.delayMs ?? 3000) / 1000)), () => void api("api/test/stop", { seq }));
    if (!go) {
      toast(`«${item.label}»: ${describeError("cancelled")}`, "info");
      return;
    }
    probing(seq);
    const last = await waitTestResult(seq);
    if (last) showTestResult(item, 200, last);
    else toast(`«${item.label}»: no se supo el resultado.`, "error");
  } catch {
    toast("MiniDeck no responde.", "error");
  }
}

// ---------------------------------------------------------------- emparejar

let pairView = null;

async function pair() {
  const { status, data } = await api("api/pair", {});
  if (status !== 200 || !data.ok) {
    toast("No se pudo generar el código.", "error");
    return;
  }
  const deadline = performance.now() + data.ttlMs;
  const total = data.ttlMs;
  if (pairView) {
    pairView.update(data.code, deadline, total, data.gen);
    return;
  }
  const code = h("div", { class: "code" });
  const timer = h("div", { class: "timer" });
  const fill = h("i");
  const state = h("div", { class: "pair-state" });
  let tick = 0;
  const view = {
    gen: data.gen,
    deadline,
    total,
    ended: false,
    update(newCode, newDeadline, newTotal, gen) {
      view.gen = gen;
      view.deadline = newDeadline;
      view.total = newTotal;
      view.ended = false;
      code.className = "code";
      code.replaceChildren(...newCode.split("").map((digit) => h("span", {}, digit)));
      state.className = "pair-state";
      state.textContent = "";
      paint();
    },
    end(text, ok) {
      view.ended = true;
      code.className = "code done";
      state.className = `pair-state ${ok ? "ok" : "bad"}`;
      state.textContent = text;
      timer.textContent = "";
      fill.style.width = "0%";
    },
  };
  const paint = () => {
    if (view.ended) return;
    const left = Math.max(0, view.deadline - performance.now());
    const s = Math.ceil(left / 1000);
    timer.textContent = `Vence en ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    fill.style.width = `${(left / view.total) * 100}%`;
    if (left <= 0) view.end("El código venció. Genera otro.", false);
  };
  modal((box, close) => {
    box.classList.add("pair");
    add(box, 
      h("h3", {}, "Emparejar iPad"),
      h("p", {}, "En el iPad: + → nombre, IP, puerto y este código → Emparejar. Vale una sola vez."),
      code,
      h("div", { class: "bar" }, fill),
      timer,
      state,
      h("div", { class: "buttons" },
        h("button", { class: "btn", onclick: () => void pair() }, "Generar otro"),
        h("button", { class: "btn primary", onclick: () => close(null) }, "Cerrar")),
    );
  }, {
    onClose: () => {
      clearInterval(tick);
      pairView = null;
    },
  });
  pairView = view;
  view.update(data.code, deadline, total, data.gen);
  tick = setInterval(paint, 250);
}

/** Lo que dice el estado del servidor sobre el código que se está mostrando. */
function pairStatus(pairing) {
  if (!pairView || pairView.ended) return;
  if (pairing.gen !== pairView.gen) {
    // Otra pestaña (o Enter en la consola) generó uno nuevo: este ya no vale.
    pairView.end("Se generó otro código en otro lado; este ya no vale.", false);
    return;
  }
  if (!pairing.end) return;
  if (pairing.end === "used") pairView.end("✓ iPad emparejado", true);
  else if (pairing.end === "expired") pairView.end("El código venció. Genera otro.", false);
  else if (pairing.end === "annulled") pairView.end("Código anulado tras 10 intentos fallidos. Genera otro.", false);
}

// ---------------------------------------------------------------- estado

function pill(id, cls, text) {
  const el = $(id);
  el.className = `pill ${cls}`;
  el.lastChild.textContent = text;
}

async function pollStatus() {
  try {
    const { status, data } = await api("api/status");
    if (status !== 200) throw new Error(String(status));
    S.status = data;
    if (!S.online) {
      S.online = true;
      banner(null);
    }
    const n = data.clients;
    pill("st-clients", n > 0 ? "on" : "", n === 0 ? "Sin iPads conectados" : n === 1 ? "1 iPad conectado" : `${n} iPads conectados`);
    pill("st-obs", !data.obs.configured ? "" : data.obs.connected ? "on" : "warn",
      !data.obs.configured ? "OBS sin configurar" : data.obs.connected ? "OBS conectado" : "OBS desconectado");
    pill("st-screen", data.screen.active ? "live" : "", data.screen.active ? "Espejo activo" : "Espejo inactivo");
    pairStatus(data.pairing);
  } catch {
    if (S.online) {
      S.online = false;
      banner("Sin conexión con MiniDeck. ¿Se cerró el servidor? Al volver a abrirlo, la URL del panel cambia.", "error");
    }
  } finally {
    setTimeout(pollStatus, STATUS_EVERY_MS);
  }
}

// ---------------------------------------------------------------- arranque

add($("btn-add-profile"), icon("plus"));
$("btn-add-profile").addEventListener("click", () => void addProfile());
$("btn-save").addEventListener("click", () => void save());
$("btn-discard").addEventListener("click", async () => {
  const ok = await confirmModal("¿Descartar los cambios?", "Se vuelve a lo que está guardado.", { okText: "Descartar", danger: true });
  if (ok) await load();
});
$("btn-pair").addEventListener("click", () => void pair());
for (const button of document.querySelectorAll("[data-orient]")) {
  button.addEventListener("click", () => {
    S.orient = button.dataset.orient;
    for (const other of document.querySelectorAll("[data-orient]")) other.classList.toggle("on", other === button);
    renderGrid();
  });
}
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" && !recording) {
    event.preventDefault();
    void save();
  }
});
window.addEventListener("beforeunload", (event) => {
  if (isDirty()) event.preventDefault();
});

// La bandeja abre el panel con #emparejar: se limpia al tiro (recargar no
// vuelve a emparejar) y, con los botones cargados, se abre el diálogo.
const startAction = panelHashAction(location.hash);
if (startAction) history.replaceState(null, "", location.pathname + location.search);

void load().then(() => {
  if (startAction === "emparejar") void pair();
  pollStatus();
});

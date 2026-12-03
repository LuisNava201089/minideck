// Set de íconos (icons/ en la raíz del repo) y el campo "icon" de botones y
// carpetas. Carga tolerante (un icon fuera del set usa el por defecto y avisa),
// guardado estricto (panel y /api/test lo rechazan), y cada SVG validado al
// cargarlo: solo trazos simples.
import { once } from "node:events";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUTTONS_FILE,
  MEDIA_KEYS,
  OBS_OPS,
  legacyButtons,
  loadButtons,
  parseDeck,
  serializeDeck,
  serializeItem,
  toPublic,
  toPublicProfile,
} from "../src/buttons.ts";
import type { DeckItem, Profile } from "../src/buttons.ts";
import { DEFAULT_ICONS, ICONS_DIR, ICONS_INDEX_FILE, defaultIcon, iconSet, loadIconSet, parseIconSvg } from "../src/icons.ts";
import { start } from "../src/index.ts";
import { createPanelServer } from "../src/panel/http.ts";
import type { PanelBackend, PanelServer } from "../src/panel/http.ts";
import { DeckStore, SaveError } from "../src/panel/store.ts";
import { defaultIconName, iconProblem } from "../src/panel/public/model.js";
import { MIC_OPS } from "../src/platform/mic.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { get, post } from "./panel-helpers.ts";

const dirs: string[] = [];
const servers: Server[] = [];
const panels: PanelServer[] = [];
afterEach(async () => {
  for (const panel of panels.splice(0)) panel.close();
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = "minideck-iconos-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const EXAMPLE_FILE = join(import.meta.dirname, "..", "buttons.example.json");
const btn = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  label: id,
  color: "#112233",
  action: { type: "media", key: "mute" },
  ...extra,
});
const deck = (buttons: unknown[]) => ({ version: 2, profiles: [{ id: "a", name: "A", buttons }] });

const GOOD_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n' +
  '  <path d="M5 12h14"/>\n  <circle cx="12" cy="12" r="10"/>\n</svg>\n';
const SVG_OPEN = GOOD_SVG.slice(0, GOOD_SVG.indexOf(">") + 1);

describe("set de íconos en el repo", () => {
  it("cada nombre del índice tiene su archivo y cada archivo .svg su nombre", () => {
    const index = JSON.parse(readFileSync(join(ICONS_DIR, ICONS_INDEX_FILE), "utf8")) as { icons: Record<string, string> };
    const files = readdirSync(ICONS_DIR).filter((name) => name.endsWith(".svg")).sort();
    expect(Object.values(index.icons).sort()).toEqual(files);
    for (const [name, file] of Object.entries(index.icons)) expect(existsSync(join(ICONS_DIR, file)), name).toBe(true);
    expect(new Set(Object.values(index.icons)).size).toBe(files.length);
    expect([...iconSet().icons.keys()].sort()).toEqual(Object.keys(index.icons).sort());
  });

  it("anota la versión de lucide-static y trae su LICENSE", () => {
    const index = JSON.parse(readFileSync(join(ICONS_DIR, ICONS_INDEX_FILE), "utf8")) as { source: string };
    expect(index.source).toMatch(/^lucide-static \d+\.\d+\.\d+$/);
    const license = readFileSync(join(ICONS_DIR, "LICENSE"), "utf8");
    expect(license).toContain("ISC License");
    expect(license).toContain("Lucide Icons and Contributors");
  });

  it("todos los íconos por defecto están en el set", () => {
    const names = iconSet().icons;
    const all = Object.values(DEFAULT_ICONS).flatMap((v) => (typeof v === "string" ? [v] : Object.values(v)));
    for (const name of all) expect(names.has(name), name).toBe(true);
  });
});

describe("SVG del set: solo trazos simples", () => {
  it("acepta un trazo simple y devuelve sus figuras", () => {
    expect(parseIconSvg(GOOD_SVG)).toEqual([
      { tag: "path", attrs: { d: "M5 12h14" } },
      { tag: "circle", attrs: { cx: "12", cy: "12", r: "10" } },
    ]);
  });

  const body = (inner: string) => `${SVG_OPEN}\n${inner}\n</svg>\n`;
  const bad: [string, string][] = [
    ["<script>", body('<path d="M1 1"/><script>alert(1)</script>')],
    ["<script/> vacío", body('<path d="M1 1"/><script/>')],
    ["href externo en <use>", body('<use href="https://example.com/x.svg#a"/>')],
    ["href en una figura", body('<path d="M1 1" href="https://example.com/"/>')],
    ["xlink:href", body('<path d="M1 1" xlink:href="https://example.com/"/>')],
    ["onload en una figura", body('<path d="M1 1" onload="alert(1)"/>')],
    ["style", body('<path d="M1 1" style="fill:url(https://example.com/)"/>')],
    ["fill con url()", body('<rect x="1" y="1" width="2" height="2" fill="url(#x)"/>')],
    ["<image>", body('<image href="data:image/png;base64,AAAA"/>')],
    ["<foreignObject>", body("<foreignObject><div>x</div></foreignObject>")],
    ["<a>", body('<a href="https://example.com/"><path d="M1 1"/></a>')],
    ["<g> con hijos", body('<g><path d="M1 1"/></g>')],
    ["comentario", body('<!-- x --><path d="M1 1"/>')],
    ["texto suelto", body('hola<path d="M1 1"/>')],
    ["valor raro en d", body('<path d="javascript:alert(1)"/>')],
    ["onload en <svg>", GOOD_SVG.replace("<svg ", '<svg onload="alert(1)" ')],
    ["viewBox distinto", GOOD_SVG.replace('viewBox="0 0 24 24"', 'viewBox="0 0 48 48"')],
    ["relleno", GOOD_SVG.replace('fill="none"', 'fill="red"')],
    ["sin figuras", body("")],
    ["dos <svg>", GOOD_SVG + GOOD_SVG],
    ["entidad", body('<path d="M1 1&#10;"/>')],
  ];
  for (const [name, svg] of bad) {
    it(`rechaza ${name}`, () => {
      expect(() => parseIconSvg(svg)).toThrow();
    });
  }

  function setDir(files: Record<string, string>, icons: Record<string, string>): string {
    const dir = tempDir();
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    writeFileSync(join(dir, ICONS_INDEX_FILE), JSON.stringify({ source: "prueba", icons }));
    return dir;
  }
  /** Un set mínimo con todos los por defecto (si no, no carga). */
  function fullSet(extraFiles: Record<string, string> = {}, extraIcons: Record<string, string> = {}): string {
    const files: Record<string, string> = { ...extraFiles };
    const icons: Record<string, string> = { ...extraIcons };
    for (const name of iconSet().icons.keys()) {
      files[`${name}.svg`] = GOOD_SVG;
      icons[name] = `${name}.svg`;
    }
    return setDir(files, icons);
  }

  it("un set bien armado carga", () => {
    expect(loadIconSet(fullSet()).icons.size).toBe(iconSet().icons.size);
  });

  it("un archivo con <script> impide cargar el set (y el error no trae rutas)", () => {
    const dir = fullSet({ "malo.svg": GOOD_SVG.replace("</svg>", "<script>alert(1)</script></svg>") }, { malo: "malo.svg" });
    expect(() => loadIconSet(dir)).toThrow(/ícono "malo"/);
    try {
      loadIconSet(dir);
    } catch (err) {
      expect((err as Error).message).not.toContain(dir);
    }
  });

  it("archivo sin nombre en el índice, nombre sin archivo, nombre de archivo con ruta y por defecto faltante: no carga", () => {
    expect(() => loadIconSet(fullSet({ "suelto.svg": GOOD_SVG }))).toThrow(/suelto\.svg no está en el índice/);
    expect(() => loadIconSet(fullSet({}, { fantasma: "fantasma.svg" }))).toThrow(/falta el archivo de "fantasma"/);
    expect(() => loadIconSet(fullSet({}, { afuera: "../afuera.svg" }))).toThrow(/archivo inválido/);
    expect(() => loadIconSet(fullSet({}, { doble: "play.svg" }))).toThrow(/repetido/);
    expect(() => loadIconSet(setDir({ "play.svg": GOOD_SVG }, { play: "play.svg" }))).toThrow(/por defecto/);
  });
});

describe("ícono por defecto: una tabla, todas las acciones", () => {
  const item = (action: unknown): DeckItem => parseDeck(deck([{ id: "b", label: "B", color: "#000000", action }]))[0]!.buttons[0]!;

  it("cada tipo de acción tiene el suyo", () => {
    expect(defaultIcon(item({ type: "hotkey", keys: ["ctrl", "c"] }))).toBe("keyboard");
    expect(defaultIcon(item({ type: "open", target: "notepad" }))).toBe("app-window");
    expect(defaultIcon(item({ type: "url", url: "https://example.com/" }))).toBe("globe");
    expect(defaultIcon(item({ type: "text", text: "hola" }))).toBe("type");
    expect(defaultIcon(item({ type: "shell", cmd: "echo" }))).toBe("square-terminal");
    expect(defaultIcon(item({ type: "multi", steps: [{ type: "media", key: "mute" }] }))).toBe("layers");
    expect(defaultIcon(item({ type: "media", key: "volup" }))).toBe("volume-2");
    expect(defaultIcon(item({ type: "media", key: "voldown" }))).toBe("volume-1");
    expect(defaultIcon(item({ type: "media", key: "mute" }))).toBe("volume-x");
    expect(defaultIcon(item({ type: "media", key: "playpause" }))).toBe("play");
    expect(defaultIcon(item({ type: "media", key: "next" }))).toBe("skip-forward");
    expect(defaultIcon(item({ type: "media", key: "prev" }))).toBe("skip-back");
    expect(defaultIcon(item({ type: "obs", op: "stream-toggle" }))).toBe("radio");
    expect(defaultIcon(item({ type: "obs", op: "record-start" }))).toBe("circle-dot");
    expect(defaultIcon(item({ type: "obs", op: "record-pause-toggle" }))).toBe("pause");
    expect(defaultIcon(item({ type: "obs", op: "scene", name: "Juego" }))).toBe("clapperboard");
    expect(defaultIcon(item({ type: "obs", op: "mute-toggle", input: "@mic1" }))).toBe("mic-off");
    expect(defaultIcon(item({ type: "mic", op: "toggle" }))).toBe("mic");
    expect(defaultIcon(item({ type: "mic", op: "mute" }))).toBe("mic-off");
    const [folder, scenes] = parseDeck(deck([
      { id: "f", label: "F", color: "#000000", type: "folder", buttons: [] },
      { id: "s", label: "S", color: "#000000", type: "obs-scenes" },
    ]))[0]!.buttons;
    expect(defaultIcon(folder!)).toBe("folder");
    expect(defaultIcon(scenes!)).toBe("clapperboard");
  });

  it("el panel (model.js) resuelve igual que el servidor con la tabla que recibe", () => {
    const actions: unknown[] = [
      { type: "hotkey", keys: ["ctrl", "c"] },
      { type: "open", target: "notepad" },
      { type: "url", url: "https://example.com/" },
      { type: "text", text: "hola" },
      { type: "shell", cmd: "echo" },
      { type: "multi", steps: [{ wait: 10 }, { type: "media", key: "mute" }] },
      ...MEDIA_KEYS.map((key) => ({ type: "media", key })),
      ...OBS_OPS.map((op) => ({ type: "obs", op, name: "E", input: "@mic1" })),
      ...MIC_OPS.map((op) => ({ type: "mic", op })),
    ];
    const items = parseDeck(deck([
      ...actions.map((action, i) => ({ id: `b${i}`, label: "B", color: "#000000", action })),
      { id: "f", label: "F", color: "#000000", type: "folder", buttons: [] },
      { id: "s", label: "S", color: "#000000", type: "obs-scenes" },
    ]))[0]!.buttons;
    const wire = JSON.parse(JSON.stringify(DEFAULT_ICONS)) as Record<string, string | Record<string, string>>;
    for (const it of items) {
      const raw = serializeItem(it) as Parameters<typeof defaultIconName>[0];
      expect(defaultIconName(raw, wire), it.id).toBe(defaultIcon(it));
    }
    expect(defaultIconName({ id: "x", action: {} }, wire)).toBeNull();
    expect(defaultIconName({ id: "x", action: { type: "media", key: "__proto__" } }, wire)).toBeNull();
  });

  it("iconProblem del panel: sin icon o del set, nada; desconocido, aviso", () => {
    const names = new Set(iconSet().icons.keys());
    expect(iconProblem({ id: "a" }, names)).toBeNull();
    expect(iconProblem({ id: "a", icon: "play" }, names)).toBeNull();
    expect(iconProblem({ id: "a", icon: "no-existe" }, names)).toMatch(/desconocido/);
  });
});

describe("welcome: icon resuelto en cada botón y carpeta", () => {
  it("el elegido si está en el set; si no hay, el por defecto; también dentro de carpetas", () => {
    const [profile] = parseDeck(deck([
      btn("con", { icon: "star" }),
      btn("sin"),
      { id: "f", label: "F", color: "#000000", type: "folder", icon: "gamepad-2", buttons: [btn("dentro")] },
      { id: "m", label: "M", color: "#000000", icon: "zap", action: { type: "multi", steps: [{ type: "media", key: "mute" }] } },
    ]));
    const pub = toPublicProfile(profile!).buttons;
    expect(pub.map((b) => b.icon)).toEqual(["star", "volume-x", "gamepad-2", "zap"]);
    expect(pub[2]!.buttons![0]!.icon).toBe("volume-x");
  });

  it("la lista vieja (builds sin perfiles) no cambia: sin icon", () => {
    const profiles = parseDeck(deck([btn("a", { icon: "star" }), btn("b")]));
    expect(legacyButtons(profiles)).toEqual([
      { id: "a", label: "a", color: "#112233" },
      { id: "b", label: "b", color: "#112233" },
    ]);
  });

  it("todo botón del ejemplo llega con un icon del set", () => {
    const names = iconSet().icons;
    const walk = (list: ReturnType<typeof toPublic>[]): string[] =>
      list.flatMap((b) => [b.icon, ...walk(b.buttons ?? [])]);
    const { profiles } = loadButtons(copyExample());
    for (const profile of profiles) {
      for (const icon of walk(toPublicProfile(profile).buttons)) expect(names.has(icon), icon).toBe(true);
    }
  });
});

function copyExample(content?: unknown): string {
  const dir = tempDir();
  copyFileSync(EXAMPLE_FILE, join(dir, "buttons.example.json"));
  if (content !== undefined) writeFileSync(join(dir, BUTTONS_FILE), JSON.stringify(content, null, 2) + "\n");
  return dir;
}

describe("carga tolerante: un icon fuera del set no impide arrancar", () => {
  const withUnknown = deck([
    btn("raro", { icon: "no-existe" }),
    { id: "carpeta", label: "C", color: "#000000", type: "folder", icon: "tampoco", buttons: [btn("hondo", { icon: "nada" })] },
    { id: "escenas", label: "E", color: "#000000", type: "obs-scenes", icon: "nop" },
    btn("bien", { icon: "star" }),
  ]);

  it("loadButtons carga, informa los ids y el cliente recibe el por defecto", () => {
    const dir = copyExample(withUnknown);
    expect(() => loadButtons(dir)).not.toThrow();
    const loaded = loadButtons(dir);
    expect(loaded.unknownIcons).toEqual(["raro", "carpeta", "hondo", "escenas"]);
    const pub = toPublicProfile(loaded.profiles[0]!).buttons;
    expect(pub.map((b) => b.icon)).toEqual(["volume-x", "folder", "clapperboard", "star"]);
    expect(pub[1]!.buttons![0]!.icon).toBe("volume-x");
  });

  it("un buttons.local.json viejo sin icon carga sin avisos y el archivo no cambia", () => {
    const old = deck([btn("a"), { id: "f", label: "F", color: "#000000", type: "folder", buttons: [btn("b")] }]);
    const dir = copyExample(old);
    const before = readFileSync(join(dir, BUTTONS_FILE), "utf8");
    const loaded = loadButtons(dir);
    expect(loaded.unknownIcons).toEqual([]);
    expect(readFileSync(join(dir, BUTTONS_FILE), "utf8")).toBe(before);
    expect(JSON.stringify(serializeDeck(loaded.profiles))).not.toContain('"icon"');
  });

  it("una v1 con icon fuera del set también migra (tolerante)", () => {
    const loaded = loadButtons(copyExample({ buttons: [btn("viejo", { icon: "no-existe" })] }));
    expect(loaded.backup).toBeDefined();
    expect(loaded.unknownIcons).toEqual(["viejo"]);
  });

  it("start() arranca y avisa una vez por botón, con el id y sin rutas", async () => {
    const dir = copyExample(withUnknown);
    const out: string[] = [];
    const err: string[] = [];
    let server!: Server;
    expect(() => { server = start({
      dir,
      platform: createWindowsPlatform({
        account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
        runSync: () => ({ status: 0 }),
        loadRobot: () => {
          throw new Error("las pruebas no usan el teclado real");
        },
      }),
      print: (line) => out.push(line),
      printError: (line) => err.push(line),
      port: 0,
      listenHost: "127.0.0.1",
      panelPort: 0,
      hostName: "equipo-de-prueba",
      exit: () => {},
    }); }).not.toThrow();
    servers.push(server);
    if (!server.listening) await once(server, "listening");
    const warnings = out.filter((line) => line.includes("ícono que no está en el set"));
    expect(warnings).toHaveLength(4);
    for (const id of ["raro", "carpeta", "hondo", "escenas"]) {
      expect(warnings.filter((line) => line.includes(`"${id}"`))).toHaveLength(1);
    }
    for (const line of warnings) expect(line).not.toContain(dir);
    expect(err).toEqual([]);
    expect((server.address() as AddressInfo).port).toBeGreaterThan(0);
  });
});

describe("guardado estricto: un icon fuera del set no se guarda", () => {
  it("parseDeck estricto (por defecto) lo rechaza en botón, carpeta, obs-scenes y multi, con error claro", () => {
    const cases = [
      deck([btn("x", { icon: "no-existe" })]),
      deck([{ id: "f", label: "F", color: "#000000", type: "folder", icon: "no-existe", buttons: [] }]),
      deck([{ id: "f", label: "F", color: "#000000", type: "folder", buttons: [btn("y", { icon: "no-existe" })] }]),
      deck([{ id: "s", label: "S", color: "#000000", type: "obs-scenes", icon: "no-existe" }]),
      deck([{ id: "m", label: "M", color: "#000000", icon: "no-existe", action: { type: "multi", steps: [{ type: "media", key: "mute" }] } }]),
    ];
    for (const raw of cases) {
      expect(() => parseDeck(raw)).toThrow(/"icon" no es un ícono del set; elige uno de la lista o "Por defecto"/);
      expect(() => parseDeck(raw, "lenient")).not.toThrow();
    }
    // Formato inválido sigue siendo error también al leer.
    expect(() => parseDeck(deck([btn("x", { icon: "Mal!" })]), "lenient")).toThrow(/"icon" debe cumplir/);
  });

  it("un paso de multi no lleva icon: se descarta y no se guarda", () => {
    const [profile] = parseDeck(deck([
      { id: "m", label: "M", color: "#000000", action: { type: "multi", steps: [{ type: "media", key: "mute", icon: "no-existe" }] } },
    ]));
    expect(JSON.stringify(serializeDeck([profile!]))).not.toContain("no-existe");
  });

  function storeWith(content: unknown) {
    const dir = tempDir();
    const file = join(dir, BUTTONS_FILE);
    writeFileSync(file, JSON.stringify(content, null, 2) + "\n");
    const inUse: Profile[] = parseDeck(deck([btn("en-uso")]));
    const store = new DeckStore({ dir, inUse: () => inUse, renameRetryMs: 1 });
    return { store, read: () => readFileSync(file, "utf8") };
  }

  it("el panel lee el archivo con el icon desconocido tal cual (no lo borra en silencio)", () => {
    const t = storeWith(deck([btn("raro", { icon: "no-existe" }), btn("otro")]));
    const snapshot = t.store.read();
    expect(snapshot.error).toBeUndefined();
    expect(snapshot.doc.profiles[0]!.buttons[0]!.icon).toBe("no-existe");
  });

  it("guardar otra cosa con el icon desconocido en el archivo se rechaza y el archivo queda igual; con 'Por defecto' se guarda", async () => {
    const t = storeWith(deck([btn("raro", { icon: "no-existe" }), btn("otro")]));
    const before = t.read();
    const snapshot = t.store.read();
    const edited = structuredClone(snapshot.doc);
    edited.profiles[0]!.buttons[1]!.label = "Otro nombre";
    const err = await t.store.save(edited, snapshot.rev, false).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SaveError);
    expect((err as SaveError).code).toBe("invalid");
    expect((err as SaveError).message).toMatch(/botón #1: "icon" no es un ícono del set/);
    expect((err as SaveError).message).not.toContain("no-existe");
    expect(t.read()).toBe(before);

    delete edited.profiles[0]!.buttons[0]!.icon;
    const saved = await t.store.save(edited, snapshot.rev, false);
    expect(saved.profiles[0]!.buttons[1]!.label).toBe("Otro nombre");
    const written = JSON.parse(t.read()) as { profiles: { buttons: Record<string, unknown>[] }[] };
    expect(written.profiles[0]!.buttons[0]).not.toHaveProperty("icon");
  });

  it("guardar desde un archivo viejo sin icon no agrega icon a ningún botón", async () => {
    const t = storeWith(JSON.parse(readFileSync(EXAMPLE_FILE, "utf8").replace(/"icon": "[^"]+",\s*/g, "")));
    expect(t.read()).not.toContain('"icon"');
    const snapshot = t.store.read();
    const edited = structuredClone(snapshot.doc);
    edited.profiles[0]!.buttons[0]!.label = "Copiar 2";
    await t.store.save(edited, snapshot.rev, false);
    expect(t.read()).not.toContain('"icon"');
  });
});

describe("panel HTTP: /api/icons y /api/test", () => {
  async function panel() {
    const tested: unknown[] = [];
    const backend: PanelBackend = {
      allowShell: false,
      platform: "windows",
      readDeck: () => ({ doc: serializeDeck([{ id: "general", name: "General", buttons: [] }]), rev: "r1" }),
      saveDeck: async () => ({ rev: "r2", notified: 0 }),
      status: () => ({
        clients: 0,
        obs: { configured: false, connected: false, scenes: [] },
        screen: { active: false, captures: 0 },
        pairing: { active: false, remainingMs: 0, gen: 0, end: null },
      }),
      newPairCode: () => ({ code: "123456", ttlMs: 120_000, gen: 1 }),
      // Nunca ejecuta nada: solo anota. Ninguna prueba de aquí debería llegar a llamarla.
      async test(action) {
        tested.push(action);
      },
    };
    const server = createPanelServer({ backend, sleep: async () => {} });
    panels.push(server);
    await server.listen(0);
    return { server, tested };
  }

  it("/api/icons entrega figuras validadas y la tabla por defecto, nunca el texto del SVG", async () => {
    const p = await panel();
    const port = (p.server.server.address() as AddressInfo).port;
    const res = await get(port, p.server.token, "api/icons");
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body) as { source: string; icons: Record<string, { tag: string }[]>; defaults: unknown };
    expect(Object.keys(body.icons).sort()).toEqual([...iconSet().icons.keys()].sort());
    expect(body.defaults).toEqual(JSON.parse(JSON.stringify(DEFAULT_ICONS)));
    expect(res.body).not.toContain("<svg");
    expect(res.body).not.toContain("<path");
    // Sin token no se entrega.
    const sinToken = await get(port, "otro-token-cualquiera", "api/icons");
    expect(sinToken.status).toBe(403);
  });

  it("/api/test rechaza un icon fuera del set (también en una carpeta o una multi) sin ejecutar nada", async () => {
    const p = await panel();
    const port = (p.server.server.address() as AddressInfo).port;
    const MUTE = { type: "media", key: "mute" };
    for (const button of [
      { id: "b", label: "B", color: "#000000", icon: "no-existe", action: MUTE },
      { id: "m", label: "M", color: "#000000", icon: "no-existe", action: { type: "multi", steps: [MUTE] } },
      { id: "f", label: "F", color: "#000000", type: "folder", buttons: [{ id: "c", label: "C", color: "#000000", icon: "no-existe", action: MUTE }] },
    ]) {
      const res = await post(port, p.server.token, "api/test", { button });
      expect(res.status, button.id).toBe(400);
      expect(JSON.parse(res.body)).toMatchObject({ ok: false, error: "invalid" });
      expect(JSON.parse(res.body).message).toMatch(/"icon" no es un ícono del set/);
    }
    expect(p.tested).toEqual([]);
  });
});

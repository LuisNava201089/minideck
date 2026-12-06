// Perfiles, carpetas, multi y admin. Todo con dobles: no se abre ningún
// programa, no se pulsa ninguna tecla y no se pide ninguna elevación.
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SpawnOptions } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionError, abortableSleep, runAction } from "../src/actions.ts";
import type { ActionDeps, MultiProgress, SpawnFn } from "../src/actions.ts";
import {
  BUTTONS_BACKUP_FILE,
  BUTTONS_FILE,
  legacyButtons,
  loadButtons,
  normalizeUrl,
  parseButtons,
  parseDeck,
  toPublicProfile,
} from "../src/buttons.ts";
import type { Action, MultiStep, Profile } from "../src/buttons.ts";
import { INTERRUPT_WINDOW_MS, createInterruptHandler } from "../src/index.ts";
import { createLinuxPlatform } from "../src/platform/linux.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { MAX_PAYLOAD, encodeJson } from "../src/framing.ts";
import { hello, openClient, startServer, until } from "./helpers.ts";
import type { Client, Harness } from "./helpers.ts";

const windows = createWindowsPlatform({
  runSync: () => ({ status: 0 }),
  loadRobot: () => {
    throw new Error("las pruebas no usan el teclado real");
  },
});

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "minideck-test-"));
  tempDirs.push(dir);
  return dir;
}
const harnesses: Harness[] = [];
const clients: Client[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const client of clients.splice(0)) client.destroy();
  for (const h of harnesses.splice(0)) await h.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const mute: Action = { type: "media", key: "mute" };
const item = (id: string, action: unknown = mute) => ({ id, label: id, color: "#000000", action });
const folder = (id: string, buttons: unknown[]) => ({ id, label: id, color: "#000000", type: "folder", buttons });
const deck = (...buttons: unknown[]) => ({ version: 2, profiles: [{ id: "p", name: "P", buttons }] });
const multi = (steps: unknown[]) => ({ type: "multi", steps });

describe("migración v1 → v2", () => {
  const v1 = { buttons: [item("a"), item("b", { type: "url", url: "https://example.com/" })] };

  function write(content: string): string {
    const dir = tempDir();
    writeFileSync(join(dir, BUTTONS_FILE), content);
    return dir;
  }

  it("la lista plana pasa al perfil General y queda un respaldo idéntico", () => {
    const original = JSON.stringify(v1);
    const dir = write(original);
    const loaded = loadButtons(dir);
    expect(loaded.backup).toBe(BUTTONS_BACKUP_FILE);
    expect(loaded.profiles).toHaveLength(1);
    expect(loaded.profiles[0]).toMatchObject({ id: "general", name: "General" });
    expect(loaded.profiles[0]?.buttons.map((b) => b.id)).toEqual(["a", "b"]);
    expect(readFileSync(join(dir, BUTTONS_BACKUP_FILE), "utf8")).toBe(original);
    expect(JSON.parse(readFileSync(join(dir, BUTTONS_FILE), "utf8")).version).toBe(2);
    expect(readdirSync(dir).sort()).toEqual([BUTTONS_FILE, BUTTONS_BACKUP_FILE].sort());
    // La segunda carga ya es v2: no migra ni crea otro respaldo.
    expect(loadButtons(dir).backup).toBeUndefined();
    expect(readdirSync(dir)).toHaveLength(2);
  });

  it("nunca pisa un respaldo anterior", () => {
    const dir = write(JSON.stringify(v1));
    writeFileSync(join(dir, BUTTONS_BACKUP_FILE), "respaldo viejo");
    const loaded = loadButtons(dir);
    expect(loaded.backup).toBe("buttons.local.v1.2.bak.json");
    expect(readFileSync(join(dir, BUTTONS_BACKUP_FILE), "utf8")).toBe("respaldo viejo");
    expect(readFileSync(join(dir, "buttons.local.v1.2.bak.json"), "utf8")).toBe(JSON.stringify(v1));
  });

  it("un v1 con errores no se toca ni genera respaldo", () => {
    const bad = JSON.stringify({ buttons: [item("a"), item("a")] });
    const dir = write(bad);
    expect(() => loadButtons(dir)).toThrow(/repetido/);
    expect(readFileSync(join(dir, BUTTONS_FILE), "utf8")).toBe(bad);
    expect(existsSync(join(dir, BUTTONS_BACKUP_FILE))).toBe(false);
  });

  it("acepta el BOM del Bloc de notas y rechaza versiones desconocidas", () => {
    expect(loadButtons(write("\uFEFF" + JSON.stringify(v1))).profiles).toHaveLength(1);
    const dir = write(JSON.stringify({ version: 3, buttons: [] }));
    expect(() => loadButtons(dir)).toThrow(/version/);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it("v1 no admite carpetas, tampoco mezcladas con botones, y no migra", () => {
    const mixed = { buttons: [item("a"), folder("f", [])] };
    expect(() => parseButtons(mixed)).toThrow(/versión 2/);
    const dir = write(JSON.stringify(mixed));
    expect(() => loadButtons(dir)).toThrow(/versión 2/);
    expect(readdirSync(dir)).toHaveLength(1);
  });
});

describe("validación v2", () => {
  const nested = (levels: number): unknown => {
    let inner: unknown = item("hoja");
    for (let n = levels; n >= 1; n--) inner = folder(`f${n}`, [inner]);
    return inner;
  };

  it("carpetas: 3 niveles sí, 4 no", () => {
    expect(parseDeck(deck(nested(3)))).toHaveLength(1);
    expect(() => parseDeck(deck(nested(4)))).toThrow(/3 niveles/);
  });

  it("ids únicos en todo el archivo, también entre perfiles y carpetas", () => {
    expect(() => parseDeck(deck(item("a"), folder("f", [item("a")])))).toThrow(/repetido/);
    const two = { version: 2, profiles: [1, 2].map((n) => ({ id: `p${n}`, name: "P", buttons: [item("a")] })) };
    expect(() => parseDeck(two)).toThrow(/repetido/);
  });

  it("perfiles y carpetas mal formados", () => {
    const profile = { id: "p", name: "P", buttons: [] };
    for (const raw of [
      { version: 2, profiles: [] },
      { version: 2, profiles: [profile, profile] },
      { version: 2, profiles: [{ ...profile, name: "" }] },
      { version: 2, profiles: [{ ...profile, id: "Con Espacio" }] },
      { version: 2, profiles: Array.from({ length: 17 }, (_, n) => ({ ...profile, id: `p${n}` })) },
      deck({ ...(folder("f", []) as object), action: mute }),
      deck({ ...item("a"), type: "otra" }),
      deck({ id: "f", label: "f", color: "#000000", type: "folder" }),
      deck(...Array.from({ length: 257 }, (_, n) => item(`b${n}`))),
    ]) {
      expect(() => parseDeck(raw)).toThrow();
    }
  });

  it("multi: sin anidar, wait de 1 a 10000 ms, 1 a 20 pasos y alguna acción", () => {
    expect(parseDeck(deck(item("m", multi([mute, { wait: 10_000 }, mute]))))).toHaveLength(1);
    const bad: unknown[][] = [
      [multi([mute])],
      [mute, { wait: 10_001 }],
      [mute, { wait: 0 }],
      [mute, { wait: 1.5 }],
      [mute, { wait: "100" }],
      [{ ...mute, wait: 100 }],
      [{ wait: 100 }],
      [],
      Array.from({ length: 21 }, () => mute),
      [folder("f", [])],
      [{ type: "url", url: "file:///x" }],
    ];
    for (const steps of bad) {
      expect(() => parseDeck(deck(item("m", multi(steps)))), JSON.stringify(steps).slice(0, 80)).toThrow();
    }
    expect(() => parseDeck(deck(item("m", multi([multi([mute])]))))).toThrow(/multi dentro de multi/);
  });

  it("el welcome del archivo válido más grande cabe en un frame", () => {
    const label = "€".repeat(64);
    const profiles = parseDeck({
      version: 2,
      profiles: Array.from({ length: 16 }, (_, p) => ({
        id: `p${p}`.padEnd(64, "x"),
        name: label,
        buttons:
          p > 0 ? [] : Array.from({ length: 256 }, (_, n) => ({ ...item(`b${n}`.padEnd(64, "x")), label })),
      })),
    });
    const welcome = { type: "welcome", host: "h", buttons: legacyButtons(profiles), profiles: profiles.map((p) => toPublicProfile(p)) };
    expect(encodeJson(welcome).length).toBeLessThan(MAX_PAYLOAD / 4);
  });

  it("admin es un booleano estricto", () => {
    expect(() => parseDeck(deck(item("a", { type: "open", target: "x", admin: "true" })))).toThrow(/admin/);
  });

  it("url: solo http, https y steam; steam sin nada que parta argumentos", () => {
    expect(normalizeUrl("steam://open/games")).toBe("steam://open/games");
    expect(normalizeUrl("STEAM://run/10")).toBe("steam://run/10");
    for (const url of [
      "ftp://example.com/",
      "file:///etc/passwd",
      "ms-settings:display",
      "steam:open",
      'steam://run/10"-dev',
      'steam://a"b/c',
      "steam://run/10 -applaunch",
      "steam://run/10'x",
      "steam://run\\10",
      "steam://run/1\n0",
    ]) {
      expect(normalizeUrl(url), url).toBeNull();
    }
  });
});

/** Reloj y acciones falsas: cada espera queda pendiente hasta avanzarla. */
function fakeRun(overrides: Partial<ActionDeps> = {}) {
  const events: string[] = [];
  const spawns: { command: string; args: string[]; options: SpawnOptions }[] = [];
  const waits: { ms: number; done: () => void }[] = [];
  const spawn: SpawnFn = (command, args, options) => {
    spawns.push({ command, args, options });
    events.push(`abre ${args.at(-1)}`);
    const child = new EventEmitter() as EventEmitter & { unref(): void };
    child.unref = () => {};
    queueMicrotask(() => child.emit("spawn"));
    return child;
  };
  const deps: ActionDeps = {
    keyboard: { tap: (key) => events.push(`tecla ${key}`) },
    allowShell: false,
    platform: windows,
    spawn,
    exists: () => true,
    sleep: (ms) => {
      events.push(`espera ${ms}`);
      return new Promise((done) => waits.push({ ms, done }));
    },
    ...overrides,
  };
  return { deps, events, spawns, waits };
}

const workflow: MultiStep[] = [
  { type: "open", target: "editor" },
  { wait: 2000 },
  { type: "url", url: "https://example.com/" },
  { wait: 500 },
  { type: "media", key: "mute" },
];

describe("ejecución de multi", () => {
  it("en orden, respetando las esperas y avisando paso N/M", async () => {
    const run = fakeRun();
    const progress: MultiProgress[] = [];
    const done = runAction({ type: "multi", steps: workflow }, run.deps, { onProgress: (p) => progress.push(p) });
    await until(() => run.waits.length === 1);
    expect(run.events).toEqual(["abre editor", "espera 2000"]);
    run.waits[0]?.done();
    await until(() => run.waits.length === 2);
    run.waits[1]?.done();
    await done;
    expect(run.events).toEqual([
      "abre editor",
      "espera 2000",
      "abre https://example.com/",
      "espera 500",
      "tecla audio_mute",
    ]);
    expect(progress).toEqual([
      { step: 1, total: 3, waitMs: 0 },
      { step: 1, total: 3, waitMs: 2000 },
      { step: 2, total: 3, waitMs: 0 },
      { step: 2, total: 3, waitMs: 500 },
      { step: 3, total: 3, waitMs: 0 },
    ]);
  });

  it("se detiene en el primer paso que falla e indica cuál", async () => {
    const run = fakeRun({ exists: () => false });
    const steps: MultiStep[] = [mute as MultiStep, { type: "open", target: "C:\\no\\existe.exe" }, mute as MultiStep];
    const err = await runAction({ type: "multi", steps }, run.deps).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "not_found", step: 2, total: 3 });
    expect(run.events).toEqual(["tecla audio_mute"]);
  });

  it("un error cualquiera sale como action_failed, sin su mensaje", async () => {
    const run = fakeRun({
      keyboard: {
        tap: () => {
          throw new Error("detalle interno");
        },
      },
    });
    const err = (await runAction({ type: "multi", steps: [mute as MultiStep] }, run.deps).catch((e) => e)) as ActionError;
    expect(err).toBeInstanceOf(ActionError);
    expect(err.code).toBe("action_failed");
    expect(err.message).not.toContain("detalle");
  });

  it("abortada durante una espera, no ejecuta lo que falta", async () => {
    const run = fakeRun({ sleep: abortableSleep });
    const abort = new AbortController();
    vi.useFakeTimers();
    const done = runAction({ type: "multi", steps: workflow }, run.deps, { signal: abort.signal }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(100);
    abort.abort();
    expect(await done).toMatchObject({ code: "cancelled" });
    expect(vi.getTimerCount()).toBe(0);
    expect(run.events).toEqual(["abre editor"]);
  });

  it("abortada durante una acción, no empieza la siguiente aunque no haya espera", async () => {
    const abort = new AbortController();
    const taps: string[] = [];
    const run = fakeRun({
      keyboard: {
        tap: (key) => {
          taps.push(key);
          abort.abort();
        },
      },
    });
    const steps = [mute, mute] as MultiStep[];
    const err = await runAction({ type: "multi", steps }, run.deps, { signal: abort.signal }).catch((e) => e);
    expect(err).toMatchObject({ code: "cancelled", step: 2, total: 2 });
    expect(taps).toHaveLength(1);
  });

  it("abortableSleep termina a tiempo y respeta una señal ya abortada", async () => {
    vi.useFakeTimers();
    let finished = false;
    void abortableSleep(1000).then(() => (finished = true));
    await vi.advanceTimersByTimeAsync(999);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(finished).toBe(true);
    await expect(abortableSleep(1000, AbortSignal.abort())).rejects.toMatchObject({ code: "cancelled" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shell dentro de una multi sigue respetando allowShell", async () => {
    const run = fakeRun();
    const err = await runAction({ type: "multi", steps: [{ type: "shell", cmd: "echo" }] }, run.deps).catch((e) => e);
    expect(err.code).toBe("shell_disabled");
    expect(run.spawns).toHaveLength(0);
  });
});

describe("admin y rutas", () => {
  const target = "C:\\Carpeta con 'comillas' $(x)\\app.exe";

  it("pide RunAs y la ruta viaja solo por variable de entorno", async () => {
    const run = fakeRun();
    let asked = 0;
    await runAction({ type: "open", target, admin: true }, run.deps, { onElevate: () => asked++ });
    const [call] = run.spawns;
    expect(asked).toBe(1);
    expect(call?.command).toMatch(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
    expect(call?.args.join(" ")).toContain("RunAs");
    expect(call?.args.join(" ")).not.toContain("comillas");
    expect(call?.options.env?.MINIDECK_TARGET).toBe(target);
    expect(call?.options.env?.MINIDECK_DIR).toBe("C:\\Carpeta con 'comillas' $(x)");
    expect(call?.options.shell).toBe(false);
    expect(call?.options.detached).toBe(false);
    expect(call?.options.windowsHide).toBe(true);
  });

  it("sin ruta no fija carpeta de trabajo", async () => {
    const run = fakeRun();
    await runAction({ type: "open", target: "powershell", admin: true }, run.deps);
    expect(run.spawns[0]?.options.env?.MINIDECK_DIR).toBe("");
  });

  it("un .exe con ruta se abre desde su carpeta y sigue suelto", async () => {
    const run = fakeRun();
    await runAction({ type: "open", target: "C:\\Apps\\obs\\obs64.exe" }, run.deps);
    expect(run.spawns[0]?.options.cwd).toBe("C:\\Apps\\obs");
    expect(run.spawns[0]?.command).toMatch(/\\System32\\rundll32\.exe$/);
    expect(run.spawns[0]?.options.detached).toBe(true);
  });

  it("ruta inexistente: not_found sin lanzar nada, con o sin admin", async () => {
    for (const admin of [false, true]) {
      const run = fakeRun({ exists: () => false });
      await expect(runAction({ type: "open", target, admin }, run.deps)).rejects.toMatchObject({ code: "not_found" });
      expect(run.spawns).toHaveLength(0);
    }
  });

  it("las rutas de red no se consultan (podrían colgar el servidor)", () => {
    expect(windows.localPath("\\\\equipo\\recurso\\a.exe")).toBeNull();
    expect(windows.localPath("notepad")).toBeNull();
    expect(createMacosPlatform().localPath("/Applications/X.app")).toBe("/Applications/X.app");
  });

  it("fuera de Windows admin responde admin_unsupported", async () => {
    for (const platform of [createMacosPlatform(), createLinuxPlatform()]) {
      const run = fakeRun({ platform });
      await expect(runAction({ type: "open", target: "x", admin: true }, run.deps)).rejects.toMatchObject({
        code: "admin_unsupported",
      });
      expect(run.spawns).toHaveLength(0);
    }
  });
});

const profiles: Profile[] = parseDeck({
  version: 2,
  profiles: [
    {
      id: "general",
      name: "General",
      buttons: [
        item("mute"),
        folder("carpeta", [item("dentro")]),
        item("rutina", multi([mute, { wait: 10_000 }, mute])),
        item("otra", multi([mute])),
        item("admin", { type: "open", target: "C:\\Privado\\secreta\\app.exe", admin: true }),
      ],
    },
    { id: "dos", name: "Dos", buttons: [item("segundo")] },
  ],
});

async function deckHarness() {
  const run = fakeRun({ sleep: abortableSleep });
  const logs: string[] = [];
  const h = await startServer({
    profiles,
    log: (line) => logs.push(line),
    runAction: (action, context) => runAction(action, run.deps, context),
  });
  harnesses.push(h);
  const connect = async () => {
    const client = await openClient(h.port);
    clients.push(client);
    client.sendJson(hello(h.token));
    const welcome = await client.next();
    return { client, welcome };
  };
  return { h, run, logs, connect };
}

/** Lee hasta el primer result de `id`. */
async function resultOf(client: Client, id: string): Promise<Record<string, unknown>> {
  for (;;) {
    const msg = await client.next();
    if (msg === null) throw new Error("se cerró la conexión");
    if (msg.type === "result" && msg.id === id) return msg;
  }
}

describe("servidor: welcome", () => {
  it("manda profiles y, para builds viejos, buttons del primer perfil sin carpetas ni campos nuevos", async () => {
    const { connect } = await deckHarness();
    const { welcome } = await connect();
    const legacy = welcome?.buttons as Record<string, unknown>[];
    expect(legacy.map((b) => b.id)).toEqual(["mute", "rutina", "otra", "admin"]);
    for (const b of legacy) expect(Object.keys(b).sort()).toEqual(["color", "id", "label"]);
    const sent = welcome?.profiles as { id: string; buttons: Record<string, unknown>[] }[];
    expect(sent.map((p) => p.id)).toEqual(["general", "dos"]);
    expect(sent[0]?.buttons[1]).toMatchObject({ type: "folder", buttons: [{ id: "dentro" }] });
    expect(sent[0]?.buttons[2]).toMatchObject({ type: "multi", steps: 2 });
    expect(JSON.stringify(welcome)).not.toMatch(/action|target|secreta|admin":true/);
    expect(legacyButtons([])).toEqual([]);
  });

  it("se presionan botones de carpetas y de otros perfiles; una carpeta no", async () => {
    const { connect } = await deckHarness();
    const { client } = await connect();
    for (const id of ["dentro", "segundo"]) {
      client.sendJson({ type: "press", id });
      expect(await resultOf(client, id)).toMatchObject({ ok: true });
    }
    client.sendJson({ type: "press", id: "carpeta" });
    expect(await resultOf(client, "carpeta")).toMatchObject({ ok: false, error: "unknown_button" });
  });
});

describe("servidor: multi en curso", () => {
  it("manda progreso y los demás botones no esperan", async () => {
    const { connect, run } = await deckHarness();
    const { client } = await connect();
    client.sendJson({ type: "press", id: "rutina" });
    expect(await client.next()).toEqual({ type: "progress", id: "rutina", step: 1, total: 2, waitMs: 0 });
    expect(await client.next()).toEqual({ type: "progress", id: "rutina", step: 1, total: 2, waitMs: 10_000 });
    client.sendJson({ type: "press", id: "mute" });
    expect(await client.next()).toEqual({ type: "result", id: "mute", ok: true });
    expect(run.events.filter((e) => e === "tecla audio_mute")).toHaveLength(2);
  });

  it("una segunda multi responde busy, la misma u otra, desde cualquier conexión", async () => {
    const { connect } = await deckHarness();
    const a = await connect();
    const b = await connect();
    a.client.sendJson({ type: "press", id: "rutina" });
    await a.client.next();
    await a.client.next();
    a.client.sendJson({ type: "press", id: "rutina" });
    expect(await a.client.next()).toEqual({ type: "result", id: "rutina", ok: false, error: "busy" });
    b.client.sendJson({ type: "press", id: "otra" });
    expect(await b.client.next()).toEqual({ type: "result", id: "otra", ok: false, error: "busy" });
  });

  for (const [name, cut] of [
    ["se destruye", (c: Client) => c.destroy()],
    ["manda FIN", (c: Client) => c.socket.end()],
    ["manda un frame inválido", (c: Client) => c.sendRaw(Buffer.from([0x09, 0, 0, 0, 0]))],
  ] as const) {
    it(`si la conexión ${name}, no sigue la multi y el turno queda libre`, async () => {
      const { connect, run, logs } = await deckHarness();
      const a = await connect();
      a.client.sendJson({ type: "press", id: "rutina" });
      await a.client.next();
      await a.client.next();
      cut(a.client);
      await until(() => logs.some((line) => line.includes('"rutina" falló: cancelled')));
      expect(run.events).toEqual(["tecla audio_mute"]);
      const b = await connect();
      b.client.sendJson({ type: "press", id: "otra" });
      expect(await resultOf(b.client, "otra")).toMatchObject({ ok: true });
    });
  }

  it("press de multi y frame inválido en el mismo paquete: también se cancela", async () => {
    const { connect, run, logs } = await deckHarness();
    const { client } = await connect();
    client.sendRaw(Buffer.concat([encodeJson({ type: "press", id: "rutina" }), Buffer.from([0x09, 0, 0, 0, 0])]));
    await until(() => logs.some((line) => line.includes("cancelled")));
    expect(run.events.length).toBeLessThanOrEqual(1);
  });

  it("al fallar un paso el result lleva step/total y el turno queda libre", async () => {
    let calls = 0;
    const h = await startServer({
      profiles,
      runAction: async () => {
        if (++calls === 1) {
          const err = new ActionError("not_found", "x");
          err.step = 2;
          err.total = 2;
          throw err;
        }
      },
    });
    harnesses.push(h);
    const client = await openClient(h.port);
    clients.push(client);
    client.sendJson(hello(h.token));
    await client.next();
    client.sendJson({ type: "press", id: "rutina" });
    expect(await client.next()).toEqual({ type: "result", id: "rutina", ok: false, error: "not_found", step: 2, total: 2 });
    client.sendJson({ type: "press", id: "rutina" });
    expect(await client.next()).toEqual({ type: "result", id: "rutina", ok: true });
  });
});

describe("servidor: log de admin", () => {
  it("una línea con id e IP, sin la ruta", async () => {
    const { connect, logs } = await deckHarness();
    const { client } = await connect();
    client.sendJson({ type: "press", id: "admin" });
    await resultOf(client, "admin");
    const lines = logs.filter((line) => line.includes("elevación"));
    expect(lines).toEqual(['botón "admin": pide elevación (admin), cliente 127.0.0.1']);
    expect(logs.join("\n")).not.toMatch(/secreta|app\.exe/);
  });

  it("cada paso admin de una multi deja su línea", async () => {
    const run = fakeRun();
    let asked = 0;
    const steps: MultiStep[] = [1, 2].map(() => ({ type: "open", target: "x", admin: true }));
    await runAction({ type: "multi", steps }, run.deps, { onElevate: () => asked++ });
    expect(asked).toBe(2);
  });
});

describe("Ctrl+C dos veces", () => {
  it("el primero avisa; el segundo dentro de 2 s cierra; fuera de plazo vuelve a avisar", () => {
    let now = 0;
    let stops = 0;
    const out: string[] = [];
    const press = createInterruptHandler({ print: (l) => out.push(l), stop: () => stops++, now: () => now });
    press();
    expect(out).toEqual(["presiona Ctrl+C otra vez para salir"]);
    now = INTERRUPT_WINDOW_MS + 1;
    press();
    expect(stops).toBe(0);
    expect(out).toHaveLength(2);
    now += INTERRUPT_WINDOW_MS;
    press();
    expect(stops).toBe(1);
    expect(INTERRUPT_WINDOW_MS).toBe(2000);
  });
});

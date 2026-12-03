// Módulo OBS contra un OBS falso (test/fake-obs.ts) en un puerto efímero.
// Ninguna prueba toca el 4455 real: lo vigila test/setup/puerto-real.ts.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ActionError, runAction } from "../src/actions.ts";
import { MAX_OBS_NAME, obsInputs, parseDeck, toPublicProfile, usesObs } from "../src/buttons.ts";
import type { Action, ObsAction, Profile } from "../src/buttons.ts";
import { start } from "../src/index.ts";
import { MAX_OBS_SCENES, OBS_FILE, ObsBridge, loadObsConfig } from "../src/obs.ts";
import type { ObsBridgeOptions, ObsSocket, ObsState } from "../src/obs.ts";
import { selectPlatform } from "../src/platform/index.ts";
import { OBSWebSocket } from "obs-websocket-js/json";
import { FakeObs } from "./fake-obs.ts";
import { hello, openClient, sleep, startServer, until } from "./helpers.ts";
import type { Client, Harness } from "./helpers.ts";
import { REAL_OBS_PORT, takeRealPortAttempts } from "./setup/puerto-real.ts";

/** Contraseña aleatoria por prueba: en el repo no queda ninguna escrita. */
const newPassword = (): string => `pw-${randomBytes(12).toString("hex")}`;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function fakeObs(options: Parameters<typeof FakeObs.start>[0] = {}): Promise<FakeObs> {
  const fake = await FakeObs.start(options);
  cleanups.push(() => fake.stop());
  return fake;
}

interface Bridged {
  bridge: ObsBridge;
  logs: string[];
  states: ObsState[];
}

function bridgeTo(port: number, password: string, overrides: Partial<ObsBridgeOptions> = {}): Bridged {
  const logs: string[] = [];
  const states: ObsState[] = [];
  const bridge = new ObsBridge({
    config: { host: "127.0.0.1", port, password },
    inputs: ["@mic1"],
    log: (line) => logs.push(line),
    retryMinMs: 20,
    retryMaxMs: 200,
    callTimeoutMs: 1000,
    connectTimeoutMs: 1000,
    transitionMs: 2000,
    ...overrides,
  });
  bridge.subscribe((state) => states.push(state));
  cleanups.push(() => bridge.stop());
  return { bridge, logs, states };
}

async function connected(fake: FakeObs, overrides: Partial<ObsBridgeOptions> = {}): Promise<Bridged> {
  const b = bridgeTo(fake.port, fake.password, overrides);
  b.bridge.start();
  await until(() => b.bridge.connected);
  return b;
}

async function failsWith(promise: Promise<unknown>, code: string): Promise<void> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ActionError);
  expect((err as ActionError).code).toBe(code);
}

function expectNoSecret(secret: string, ...haystacks: unknown[]): void {
  for (const hay of haystacks) expect(JSON.stringify(hay)).not.toContain(secret);
}

// --------------------------------------------------------------------------

describe("obs.local.json", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const dirWith = (content?: string): string => {
    const dir = mkdtempSync(join(tmpdir(), "minideck-obs-"));
    dirs.push(dir);
    if (content !== undefined) writeFileSync(join(dir, OBS_FILE), content);
    return dir;
  };

  it("si no existe, el módulo queda apagado (null) sin error", () => {
    expect(loadObsConfig(dirWith())).toBeNull();
  });

  it("lee host, puerto y contraseña; con defaults 127.0.0.1:4455 y sin contraseña", () => {
    const password = newPassword();
    expect(loadObsConfig(dirWith(JSON.stringify({ host: "127.0.0.1", port: 4460, password })))).toEqual({
      host: "127.0.0.1",
      port: 4460,
      password,
    });
    expect(loadObsConfig(dirWith("﻿{}"))).toEqual({ host: "127.0.0.1", port: 4455, password: "" });
  });

  it("un archivo roto nunca muestra la contraseña en el error (JSON.parse de Node copia el texto)", () => {
    const password = newPassword();
    const cases = [
      `{"password": "${password}", "port": }`,
      `{"password": "${password}"`,
      JSON.stringify({ password, port: "4455" }),
      JSON.stringify({ password, host: "a b" }),
      JSON.stringify({ password: 12345, host: password }),
      JSON.stringify([password]),
    ];
    for (const content of cases) {
      const err = (() => {
        try {
          loadObsConfig(dirWith(content));
          return null;
        } catch (e) {
          return e as Error;
        }
      })();
      expect(err, content).toBeInstanceOf(Error);
      expect(err!.message).not.toContain(password);
      expect(err!.stack ?? "").not.toContain(password);
    }
  });

  it("al arrancar: sin archivo no se conecta a nada; con archivo inválido avisa sin valores y arranca igual", async () => {
    const password = newPassword();
    for (const content of [undefined, `{"password":"${password}",}`]) {
      const dir = dirWith(content);
      writeFileSync(
        join(dir, "buttons.local.json"),
        JSON.stringify({
          version: 2,
          profiles: [{ id: "stream", name: "Stream", buttons: [{ id: "tx", label: "Tx", color: "#DC2626", action: { type: "obs", op: "stream-toggle" } }] }],
        }),
      );
      const out: string[] = [];
      const err: string[] = [];
      const server = start({
        dir,
        platform: selectPlatform("linux"),
        port: 0,
        listenHost: "127.0.0.1",
        panelPort: 0,
        print: (line) => out.push(line),
        printError: (line) => err.push(line),
        exit: () => {},
      });
      await new Promise<void>((resolve) => server.once("listening", resolve));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      expectNoSecret(password, out, err);
      expect(out.join("\n")).toContain("Hay botones de OBS pero el módulo está apagado");
      if (content !== undefined) expect(err).toEqual([`OBS apagado: ${OBS_FILE} no es JSON válido`]);
      else expect(err).toEqual([]);
    }
  });
});

describe("botones de OBS (buttons.local.json)", () => {
  const deck = (buttons: unknown[]): Profile[] => parseDeck({ version: 2, profiles: [{ id: "s", name: "S", buttons }] });

  it("acepta las operaciones y la carpeta obs-scenes; el cliente recibe pistas, nunca la acción", () => {
    const profiles = deck([
      { id: "tx", label: "Tx", color: "#DC2626", action: { type: "obs", op: "stream-toggle" } },
      { id: "rec", label: "Rec", color: "#DC2626", action: { type: "obs", op: "record-toggle" } },
      { id: "pau", label: "Pausa", color: "#DC2626", action: { type: "obs", op: "record-pause" } },
      { id: "mic", label: "Mic", color: "#DC2626", action: { type: "obs", op: "mute-toggle", input: "@mic1" } },
      { id: "juego", label: "Juego", color: "#DC2626", action: { type: "obs", op: "scene", name: "Juego" } },
      { id: "escenas", label: "Escenas", color: "#DC2626", type: "obs-scenes" },
    ]);
    expect(toPublicProfile(profiles[0]!).buttons).toEqual([
      { id: "tx", label: "Tx", color: "#DC2626", icon: "radio", obs: "stream" },
      { id: "rec", label: "Rec", color: "#DC2626", icon: "circle-dot", obs: "record" },
      { id: "pau", label: "Pausa", color: "#DC2626", icon: "pause", obs: "pause" },
      { id: "mic", label: "Mic", color: "#DC2626", icon: "mic-off", obs: "mute", input: "@mic1" },
      { id: "juego", label: "Juego", color: "#DC2626", icon: "clapperboard", obs: "scene", scene: "Juego" },
      { id: "escenas", label: "Escenas", color: "#DC2626", icon: "clapperboard", type: "folder", source: "obs-scenes", buttons: [] },
    ]);
    expect(obsInputs(profiles[0]!.buttons)).toEqual(["@mic1"]);
    expect(usesObs(profiles[0]!.buttons)).toBe(true);
  });

  it("rechaza op desconocida, scene sin nombre, nombres de más de 256 y obs-scenes con botones", () => {
    const bad: unknown[] = [
      { type: "obs", op: "explotar" },
      { type: "obs", op: "scene" },
      { type: "obs", op: "scene", name: "x".repeat(MAX_OBS_NAME + 1) },
      { type: "obs", op: "mute-toggle", input: "" },
      { type: "obs", op: "mute-toggle", input: "a\nb" },
    ];
    for (const action of bad) {
      expect(() => deck([{ id: "b", label: "B", color: "#000000", action }])).toThrow();
    }
    expect(() => deck([{ id: "e", label: "E", color: "#000000", type: "obs-scenes", buttons: [] }])).toThrow(/se llena sola/);
    expect(() => deck([{ id: "b", label: "B", color: "#000000", action: { type: "obs", op: "scene", name: "x".repeat(MAX_OBS_NAME) } }])).not.toThrow();
  });

  it("sin módulo OBS, una acción obs responde obs_off", async () => {
    const deps = { keyboard: { tap: () => {} }, allowShell: false, platform: selectPlatform("linux") };
    await failsWith(runAction({ type: "obs", op: "stream-toggle" }, deps), "obs_off");
  });
});

describe("conexión con OBS", () => {
  it("con contraseña: se identifica, la contraseña no viaja en claro y el estado llega completo", async () => {
    const fake = await fakeObs({ password: newPassword(), scenes: ["Inicio", "Juego", "Pausa"], current: "Juego" });
    fake.inputs.set("Mic/Aux", true);
    const { bridge, logs, states } = await connected(fake);
    expect(bridge.current()).toEqual({
      connected: true,
      streaming: false,
      recording: false,
      paused: false,
      scene: "Juego",
      scenes: ["Inicio", "Juego", "Pausa"],
      muted: { "@mic1": true },
    });
    expect(states.at(-1)?.connected).toBe(true);
    expect(fake.identifies).toHaveLength(1);
    expectNoSecret(fake.password, fake.rawIn, logs, states);
    // Solo los eventos que hacen falta (General | Scenes | Inputs | Outputs).
    expect(fake.identifies[0]!.eventSubscriptions).toBe(1 | 4 | 8 | 64);
  });

  it("contraseña incorrecta: un solo aviso, sin la contraseña en ningún lado, y reintenta con la espera máxima", async () => {
    const fake = await fakeObs({ password: newPassword() });
    const wrong = newPassword();
    const { bridge, logs, states } = bridgeTo(fake.port, wrong, { retryMinMs: 20, retryMaxMs: 150 });
    bridge.start();
    await until(() => fake.identifies.length >= 3, 3000);
    expect(bridge.connected).toBe(false);
    expect(logs.filter((l) => l.includes("rechazó la contraseña"))).toHaveLength(1);
    expect(logs).toHaveLength(1);
    expectNoSecret(wrong, logs, states, fake.rawIn);
    expectNoSecret(fake.password, logs, states);
    // Entre intentos espera el máximo (150 ms), no el mínimo (20 ms).
    const before = fake.identifies.length;
    await sleep(100);
    expect(fake.identifies.length - before).toBeLessThanOrEqual(1);
    // Si la corrigen en OBS, entra solo.
    fake.password = wrong;
    await until(() => bridge.connected, 3000);
    expect(logs.at(-1)).toBe("OBS conectado");
  });

  it("OBS cerrado al arrancar: un aviso, reintentos con backoff creciente y conecta cuando OBS abre", async () => {
    const probe = await FakeObs.start();
    const port = probe.port;
    await probe.stop();
    let attempts = 0;
    const { bridge, logs } = bridgeTo(port, "", {
      retryMinMs: 20,
      retryMaxMs: 160,
      random: () => 1,
      createSocket: () => {
        attempts++;
        return new OBSWebSocket() as unknown as ObsSocket;
      },
    });
    bridge.start();
    await sleep(600);
    // Sin backoff, a 20 ms fijos serían ~30 intentos. Con 20,40,80,160,160… son ~7.
    expect(attempts).toBeGreaterThanOrEqual(4);
    expect(attempts).toBeLessThanOrEqual(10);
    expect(logs.filter((l) => l.startsWith("OBS no responde"))).toHaveLength(1);
    const fake = await FakeObs.start({}, port);
    cleanups.push(() => fake.stop());
    await until(() => bridge.connected, 3000);
  });

  it("OBS se cae y vuelve: pasa a desconectado, reconecta y pide el estado de nuevo (nada viejo)", async () => {
    const fake = await fakeObs({ scenes: ["A", "B"], current: "A" });
    const { bridge, states, logs } = await connected(fake);
    fake.streaming = true;
    fake.killAll();
    await until(() => states.at(-1)?.connected === false);
    expect(states.at(-1)).toMatchObject({ connected: false, streaming: false, scene: null, scenes: [] });
    await until(() => bridge.connected, 3000);
    expect(bridge.current()).toMatchObject({ connected: true, streaming: true, scene: "A" });
    expect(logs).toContain("OBS se desconectó; se reintenta en segundo plano");
  });

  it("stop: corta la conexión y no deja reintentos vivos", async () => {
    const fake = await fakeObs();
    const { bridge } = await connected(fake);
    await bridge.stop();
    await until(() => fake.connections === 0);
    fake.dropAll();
    await sleep(150);
    expect(fake.connections).toBe(0);
    await failsWith(bridge.run({ type: "obs", op: "stream-toggle" }), "obs_off");
  });
});

describe("acciones de OBS", () => {
  const toggle: ObsAction = { type: "obs", op: "stream-toggle" };

  it("stream, record, pausa y reanudar cambian el estado; start/stop sobre lo que ya está es ok", async () => {
    const fake = await fakeObs();
    const { bridge } = await connected(fake);
    await bridge.run({ type: "obs", op: "stream-start" });
    await until(() => bridge.current().streaming);
    await bridge.run({ type: "obs", op: "stream-start" });
    await failsWith(bridge.run({ type: "obs", op: "record-pause" }), "not_recording");
    await failsWith(bridge.run({ type: "obs", op: "record-pause-toggle" }), "not_recording");
    await bridge.run({ type: "obs", op: "record-toggle" });
    await until(() => bridge.current().recording);
    await bridge.run({ type: "obs", op: "record-pause" });
    await until(() => bridge.current().paused);
    await bridge.run({ type: "obs", op: "record-pause" });
    await bridge.run({ type: "obs", op: "record-resume" });
    await until(() => !bridge.current().paused);
    await bridge.run({ type: "obs", op: "record-pause-toggle" });
    await until(() => bridge.current().paused);
    await bridge.run({ type: "obs", op: "record-pause-toggle" });
    await until(() => !bridge.current().paused);
    await bridge.run({ type: "obs", op: "record-stop" });
    await bridge.run({ type: "obs", op: "stream-stop" });
    await until(() => !bridge.current().streaming && !bridge.current().recording);
    expect(fake.requests.filter((r) => r.type === "StartStream")).toHaveLength(1);
  });

  it("toggle doble rápido: el segundo es busy y OBS recibe un solo ToggleStream; tras STARTED vuelve a andar", async () => {
    const fake = await fakeObs({ outputDelayMs: 150 });
    const { bridge } = await connected(fake);
    const first = bridge.run(toggle);
    const second = failsWith(bridge.run(toggle), "busy");
    await first;
    await second;
    // Mientras OBS sigue en STARTING, otro toggle tampoco pasa.
    await failsWith(bridge.run(toggle), "busy");
    await until(() => bridge.current().streaming);
    await bridge.run(toggle);
    await until(() => !bridge.current().streaming);
    expect(fake.requests.filter((r) => r.type === "ToggleStream")).toHaveLength(2);
  });

  it("el busy de una salida no frena a la otra ni al micro", async () => {
    const fake = await fakeObs({ outputDelayMs: 150 });
    const { bridge } = await connected(fake);
    await bridge.run(toggle);
    await bridge.run({ type: "obs", op: "record-toggle" });
    await bridge.run({ type: "obs", op: "mute-toggle", input: "@mic1" });
    await until(() => bridge.current().streaming && bridge.current().recording && bridge.current().muted["@mic1"] === true);
  });

  it("OBS se cae a mitad de una acción: responde obs_disconnected al instante (no espera el plazo) y libera el busy", async () => {
    const fake = await fakeObs();
    const { bridge } = await connected(fake, { callTimeoutMs: 5000 });
    fake.hook = (type) => (type === "ToggleStream" ? "close" : undefined);
    const t0 = Date.now();
    await failsWith(bridge.run(toggle), "obs_disconnected");
    expect(Date.now() - t0).toBeLessThan(2000);
    fake.hook = () => {};
    await until(() => bridge.connected, 3000);
    await bridge.run(toggle);
    await until(() => bridge.current().streaming);
  });

  it("OBS colgado (no contesta): obs_timeout a los callTimeoutMs y la cola sigue", async () => {
    const fake = await fakeObs();
    const { bridge } = await connected(fake, { callTimeoutMs: 150 });
    fake.hook = (type) => (type === "ToggleRecord" ? "ignore" : undefined);
    await failsWith(bridge.run({ type: "obs", op: "record-toggle" }), "obs_timeout");
    await bridge.run({ type: "obs", op: "mute-toggle", input: "@mic1" });
    await until(() => bridge.current().muted["@mic1"] === true);
  });

  it("sin conexión: obs_disconnected sin intentar nada", async () => {
    const probe = await FakeObs.start();
    const port = probe.port;
    await probe.stop();
    const { bridge } = bridgeTo(port, "");
    bridge.start();
    await failsWith(bridge.run(toggle), "obs_disconnected");
  });

  it("escena renombrada: el estado sigue el nombre nuevo y el viejo da scene_not_found sin pedirle nada a OBS", async () => {
    const fake = await fakeObs({ scenes: ["Inicio", "Juego"], current: "Juego" });
    const { bridge } = await connected(fake);
    fake.renameScene("Juego", "Juego 2");
    await until(() => bridge.current().scene === "Juego 2");
    expect(bridge.current().scenes).toEqual(["Inicio", "Juego 2"]);
    const before = fake.requests.length;
    await failsWith(bridge.run({ type: "obs", op: "scene", name: "Juego" }), "scene_not_found");
    expect(fake.requests.length).toBe(before);
    await bridge.run({ type: "obs", op: "scene", name: "Inicio" });
    await until(() => bridge.current().scene === "Inicio");
  });

  it("escena borrada: sale de la lista; si OBS la borró sin avisar todavía, su 600 también es scene_not_found", async () => {
    const fake = await fakeObs({ scenes: ["Inicio", "Juego", "Pausa"], current: "Inicio" });
    const { bridge } = await connected(fake);
    fake.removeScene("Pausa");
    await until(() => !bridge.current().scenes.includes("Pausa"));
    await failsWith(bridge.run({ type: "obs", op: "scene", name: "Pausa" }), "scene_not_found");
    // Borrada en OBS sin que el evento haya llegado aún.
    fake.scenes = fake.scenes.filter((s) => s !== "Juego");
    await failsWith(bridge.run({ type: "obs", op: "scene", name: "Juego" }), "scene_not_found");
  });

  it("obsState.scenes trae como mucho 100 escenas", async () => {
    const scenes = Array.from({ length: 150 }, (_, i) => `Escena ${i + 1}`);
    const fake = await fakeObs({ scenes, current: "Escena 1" });
    const { bridge } = await connected(fake);
    expect(bridge.current().scenes).toHaveLength(MAX_OBS_SCENES);
    expect(bridge.current().scenes[0]).toBe("Escena 1");
  });

  it("micro: @mic1 se resuelve al input por defecto y lo sigue aunque lo renombren; un input inexistente es input_not_found", async () => {
    const fake = await fakeObs();
    const { bridge } = await connected(fake, { inputs: ["@mic1", "No existe"] });
    expect(bridge.current().muted).toEqual({ "@mic1": false });
    await bridge.run({ type: "obs", op: "mute-toggle", input: "@mic1" });
    await until(() => bridge.current().muted["@mic1"] === true);
    expect(fake.inputs.get("Mic/Aux")).toBe(true);
    fake.renameInput("Mic/Aux", "Micrófono");
    await sleep(50);
    await bridge.run({ type: "obs", op: "mute-toggle", input: "@mic1" });
    await until(() => bridge.current().muted["@mic1"] === false);
    expect(fake.inputs.get("Micrófono")).toBe(false);
    fake.setMute("Micrófono", true);
    await until(() => bridge.current().muted["@mic1"] === true);
    await failsWith(bridge.run({ type: "obs", op: "mute-toggle", input: "No existe" }), "input_not_found");
    fake.specials.mic1 = null;
    await failsWith(bridge.run({ type: "obs", op: "mute-toggle", input: "@mic2" }), "input_not_found");
  });
});

// --- servidor + iPad ----------------------------------------------------------

const STREAM_DECK = (): Profile[] =>
  parseDeck({
    version: 2,
    profiles: [
      {
        id: "stream",
        name: "Stream",
        buttons: [
          { id: "transmitir", label: "Transmitir", color: "#DC2626", action: { type: "obs", op: "stream-toggle" } },
          { id: "grabar", label: "Grabar", color: "#DC2626", action: { type: "obs", op: "record-toggle" } },
          { id: "mic", label: "Mic", color: "#DC2626", action: { type: "obs", op: "mute-toggle", input: "@mic1" } },
          { id: "escenas", label: "Escenas", color: "#DC2626", type: "obs-scenes" },
          { id: "copiar", label: "Copiar", color: "#112233", action: { type: "hotkey", keys: ["ctrl", "c"] } },
        ],
      },
    ],
  });

async function serverWith(bridge: ObsBridge): Promise<Harness> {
  const ran: Action[] = [];
  const h = await startServer({
    profiles: STREAM_DECK(),
    obs: bridge,
    runAction: async (action) => {
      ran.push(action);
      if (action.type === "obs") await bridge.run(action);
    },
  });
  cleanups.push(() => h.close());
  return h;
}

async function login(h: Harness): Promise<Client> {
  const client = await openClient(h.port);
  cleanups.push(() => client.destroy());
  client.sendJson(hello(h.token));
  expect((await client.next())?.type).toBe("welcome");
  return client;
}

/** Siguiente mensaje que cumpla la condición (descarta los demás). */
async function nextWhere(client: Client, match: (m: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  for (;;) {
    const msg = await client.next();
    if (msg === null) throw new Error("la conexión se cerró");
    if (match(msg)) return msg;
  }
}

describe("obsState y botones en el servidor", () => {
  it("tras el welcome llega el obsState completo; cada cambio llega a todos los clientes", async () => {
    const fake = await fakeObs({ password: newPassword(), scenes: ["A", "B"], current: "A" });
    const { bridge, logs } = await connected(fake);
    const h = await serverWith(bridge);
    const a = await login(h);
    const b = await login(h);
    const first = await a.next();
    expect(first).toEqual({ type: "obsState", ...bridge.current() });
    await b.next();
    a.sendJson({ type: "press", id: "transmitir" });
    expect(await nextWhere(a, (m) => m.type === "result")).toEqual({ type: "result", id: "transmitir", ok: true });
    await nextWhere(a, (m) => m.type === "obsState" && m.streaming === true);
    await nextWhere(b, (m) => m.type === "obsState" && m.streaming === true);
    expectNoSecret(fake.password, logs, first);
  });

  it("eventos mientras el iPad se reconecta: la conexión nueva recibe el estado al día", async () => {
    const fake = await fakeObs({ scenes: ["A", "B"], current: "A" });
    const { bridge } = await connected(fake);
    const h = await serverWith(bridge);
    const old = await login(h);
    await old.next();
    old.destroy();
    // Cambios en OBS con el iPad afuera.
    fake.setMute("Mic/Aux", true);
    fake.emit("CurrentProgramSceneChanged", { sceneName: "B" });
    fake.current = "B";
    await bridge.run({ type: "obs", op: "record-toggle" });
    await until(() => bridge.current().recording && bridge.current().scene === "B" && bridge.current().muted["@mic1"] === true);
    const fresh = await login(h);
    expect(await fresh.next()).toMatchObject({ type: "obsState", connected: true, recording: true, scene: "B", muted: { "@mic1": true } });
  });

  it("OBS desconectado: el iPad recibe connected:false y los botones responden obs_disconnected", async () => {
    const fake = await fakeObs();
    const { bridge } = await connected(fake, { retryMinMs: 5000, retryMaxMs: 5000 });
    const h = await serverWith(bridge);
    const client = await login(h);
    await client.next();
    fake.killAll();
    await nextWhere(client, (m) => m.type === "obsState" && m.connected === false);
    client.sendJson({ type: "press", id: "grabar" });
    expect(await nextWhere(client, (m) => m.type === "result")).toEqual({
      type: "result",
      id: "grabar",
      ok: false,
      error: "obs_disconnected",
    });
  });

  it("press con scene: valida un string de hasta 256 antes de comparar; nombre viejo = scene_not_found", async () => {
    const fake = await fakeObs({ scenes: ["A", "B"], current: "A" });
    const { bridge } = await connected(fake);
    const h = await serverWith(bridge);
    const client = await login(h);
    await client.next();
    const result = async (msg: Record<string, unknown>): Promise<Record<string, unknown>> => {
      client.sendJson(msg);
      return nextWhere(client, (m) => m.type === "result");
    };
    const before = fake.requests.length;
    expect(await result({ type: "press", id: "escenas", scene: "x".repeat(257) })).toMatchObject({ ok: false, error: "bad_request" });
    expect(await result({ type: "press", id: "escenas", scene: 7 })).toMatchObject({ ok: false, error: "bad_request" });
    expect(await result({ type: "press", id: "escenas", scene: "" })).toMatchObject({ ok: false, error: "bad_request" });
    expect(await result({ type: "press", id: "escenas", scene: { toString: "A" } })).toMatchObject({ error: "bad_request" });
    expect(await result({ type: "press", id: "copiar", scene: "A" })).toMatchObject({ error: "bad_request" });
    expect(await result({ type: "press", id: "nada", scene: "A" })).toMatchObject({ error: "unknown_button" });
    expect(await result({ type: "press", id: "escenas" })).toMatchObject({ error: "unknown_button" });
    expect(fake.requests.length).toBe(before);
    expect(await result({ type: "press", id: "escenas", scene: "B" })).toEqual({ type: "result", id: "escenas", scene: "B", ok: true });
    // El obsState de la escena puede llegar antes o después del result.
    await until(() => bridge.current().scene === "B");
    fake.renameScene("A", "A nueva");
    await nextWhere(client, (m) => m.type === "obsState" && Array.isArray(m.scenes) && m.scenes.includes("A nueva"));
    expect(await result({ type: "press", id: "escenas", scene: "A" })).toEqual({
      type: "result",
      id: "escenas",
      scene: "A",
      ok: false,
      error: "scene_not_found",
    });
  });

  it("un OBS colgado no frena los atajos de la misma conexión", async () => {
    const fake = await fakeObs();
    const { bridge } = await connected(fake, { callTimeoutMs: 800 });
    const h = await serverWith(bridge);
    const client = await login(h);
    await client.next();
    fake.hook = (type) => (type === "ToggleStream" ? "ignore" : undefined);
    client.sendJson({ type: "press", id: "transmitir" });
    client.sendJson({ type: "press", id: "copiar" });
    const t0 = Date.now();
    expect(await nextWhere(client, (m) => m.type === "result")).toEqual({ type: "result", id: "copiar", ok: true });
    expect(Date.now() - t0).toBeLessThan(500);
    expect(await nextWhere(client, (m) => m.type === "result")).toMatchObject({ id: "transmitir", error: "obs_timeout" });
  });
});

describe("guarda del puerto real de OBS", () => {
  it(`conectar a 127.0.0.1:${REAL_OBS_PORT} se bloquea y queda registrado (y haría fallar la prueba)`, () => {
    expect(() => connect({ host: "127.0.0.1", port: REAL_OBS_PORT })).toThrow(/puerto real de OBS/);
    expect(() => connect(REAL_OBS_PORT, "127.0.0.1")).toThrow(/puerto real de OBS/);
    expect(takeRealPortAttempts()).toHaveLength(2);
  });

  it("un ObsBridge apuntado al 4455 por error lo detecta la guarda aunque el puente se trague el error", async () => {
    const { bridge } = bridgeTo(REAL_OBS_PORT, "");
    bridge.start();
    await sleep(50);
    await bridge.stop();
    expect(takeRealPortAttempts().length).toBeGreaterThanOrEqual(1);
  });
});

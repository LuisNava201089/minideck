// Probar desde el panel: las acciones que mandan teclas (hotkey, media, o una
// multi que las tenga) esperan 3 s EN EL SERVIDOR, para que la persona pueda
// cambiar a la ventana de destino. /api/test responde al tiro (202) y el
// resultado queda en /api/status. Mientras hay una prueba pendiente o en
// curso, otra responde 409. Revisión adversarial: detener, cerrar y errores
// en cada momento de la espera.
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ActionError } from "../src/actions.ts";
import { serializeDeck } from "../src/buttons.ts";
import type { Action } from "../src/buttons.ts";
import { TEST_DELAY_MS, createPanelServer } from "../src/panel/http.ts";
import type { PanelBackend, PanelServer } from "../src/panel/http.ts";
import { until } from "./helpers.ts";
import { get, post } from "./panel-helpers.ts";

interface SleepCall {
  ms: number;
  resolve: () => void;
}

/** Un sleep que solo termina cuando la prueba lo dice (o se aborta). */
function controlledSleep() {
  const calls: SleepCall[] = [];
  const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      calls.push({ ms, resolve });
      signal?.addEventListener("abort", () => reject(new ActionError("cancelled", "x")), { once: true });
    });
  return { calls, sleep };
}

type Gate = { release: () => void; fail: (err: unknown) => void };

function fakeBackend() {
  const tested: Action[] = [];
  /** Si hay una puerta, test() espera a que la prueba la abra. */
  let gate: Gate | null = null;
  let holdNext = false;
  let failWith: unknown = null;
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
    async test(action) {
      tested.push(action);
      if (failWith !== null) {
        const err = failWith;
        failWith = null;
        throw err;
      }
      if (holdNext) {
        holdNext = false;
        await new Promise<void>((release, fail) => {
          gate = { release, fail };
        });
      }
    },
  };
  return {
    backend,
    tested,
    hold: () => (holdNext = true),
    gate: () => gate,
    failNext: (err: unknown) => (failWith = err),
  };
}

const panels: PanelServer[] = [];
afterEach(() => {
  for (const panel of panels.splice(0)) panel.close();
});

async function setup(options: { sleep?: boolean; testDelayMs?: number } = {}) {
  const fake = fakeBackend();
  const timing = controlledSleep();
  const panel = createPanelServer({
    backend: fake.backend,
    ...(options.sleep === false ? {} : { sleep: timing.sleep }),
    ...(options.testDelayMs === undefined ? {} : { testDelayMs: options.testDelayMs }),
  });
  panels.push(panel);
  await panel.listen(0);
  const port = (panel.server.address() as AddressInfo).port;
  const test = async (action: unknown) => {
    const res = await post(port, panel.token, "api/test", { button: { id: "b", label: "B", color: "#000000", action } });
    return { status: res.status, body: JSON.parse(res.body) as Record<string, unknown> };
  };
  const stop = async (body: unknown = {}) => (await post(port, panel.token, "api/test/stop", body)).status;
  const status = async () => JSON.parse((await get(port, panel.token, "api/status")).body).test as Record<string, unknown>;
  return { ...fake, ...timing, panel, port, test, stop, status };
}

const HOTKEY = { type: "hotkey", keys: ["ctrl", "s"] };
const MEDIA = { type: "media", key: "volup" };
const SCENE = { type: "obs", op: "scene", name: "Juego" };

describe("Probar: las teclas esperan 3 s en el servidor", () => {
  it("el retraso por defecto es de 3 s", () => {
    expect(TEST_DELAY_MS).toBe(3000);
  });

  it("hotkey: 202 al tiro, nada se ejecuta hasta que pasan los 3 s; después el resultado queda en status", async () => {
    const t = await setup();
    const res = await t.test(HOTKEY);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ ok: true, pending: true, seq: 1, delayMs: 3000 });
    expect(t.calls.map((call) => call.ms)).toEqual([3000]);
    expect(t.tested).toEqual([]);
    expect(await t.status()).toEqual({ pending: true, seq: 1, last: null });
    t.calls[0]!.resolve();
    await until(async () => (await t.status()).pending === false);
    expect(t.tested).toEqual([HOTKEY]);
    expect(await t.status()).toEqual({ pending: false, seq: 1, last: { seq: 1, ok: true } });
  });

  it("media y una multi con teclas también esperan; una sin teclas no", async () => {
    const t = await setup();
    for (const action of [MEDIA, { type: "multi", steps: [SCENE, { wait: 100 }, HOTKEY] }, { type: "multi", steps: [MEDIA] }]) {
      const res = await t.test(action);
      expect(res.status, JSON.stringify(action)).toBe(202);
      t.calls.at(-1)!.resolve();
      await until(async () => (await t.status()).pending === false);
    }
    expect(t.calls).toHaveLength(3);
    for (const action of [SCENE, { type: "multi", steps: [SCENE, { wait: 100 }] }, { type: "url", url: "https://example.com/" }]) {
      const res = await t.test(action);
      expect(res, JSON.stringify(action)).toEqual({ status: 200, body: { ok: true } });
    }
    expect(t.calls).toHaveLength(3);
  });

  it("con el sleep real también espera: pendiente antes, ejecutado después", async () => {
    const t = await setup({ sleep: false, testDelayMs: 150 });
    expect((await t.test(HOTKEY)).status).toBe(202);
    expect(t.tested).toEqual([]);
    expect((await t.status()).pending).toBe(true);
    await until(() => t.tested.length === 1, 2000);
    await until(async () => (await t.status()).pending === false);
  });

  it("otra prueba mientras hay una pendiente: 409 busy, y no se ejecuta ninguna de más", async () => {
    const t = await setup();
    expect((await t.test(HOTKEY)).status).toBe(202);
    for (const action of [HOTKEY, SCENE, MEDIA]) {
      expect(await t.test(action), JSON.stringify(action)).toEqual({ status: 409, body: { ok: false, error: "busy" } });
    }
    t.calls[0]!.resolve();
    await until(async () => (await t.status()).pending === false);
    expect(t.tested).toEqual([HOTKEY]);
  });

  it("otra prueba mientras una sin teclas sigue corriendo: también 409", async () => {
    const t = await setup();
    t.hold();
    const running = t.test(SCENE);
    await until(() => t.gate() !== null);
    expect(await t.test(HOTKEY)).toEqual({ status: 409, body: { ok: false, error: "busy" } });
    t.gate()!.release();
    expect(await running).toEqual({ status: 200, body: { ok: true } });
    expect((await t.test(SCENE)).status).toBe(200);
  });

  it("dos pedidos casi juntos: uno solo queda pendiente", async () => {
    const t = await setup();
    const results = await Promise.all([t.test(HOTKEY), t.test(HOTKEY), t.test(MEDIA)]);
    expect(results.map((r) => r.status).sort()).toEqual([202, 409, 409]);
    expect(t.calls).toHaveLength(1);
  });
});

describe("Probar: adversarial sobre la espera", () => {
  it("detener durante la espera: no se ejecuta, el resultado dice cancelled y se puede probar otra al tiro", async () => {
    const t = await setup();
    expect((await t.test(HOTKEY)).status).toBe(202);
    expect(await t.stop({ seq: 1 })).toBe(200);
    await until(async () => (await t.status()).pending === false);
    expect(await t.status()).toEqual({ pending: false, seq: 1, last: { seq: 1, ok: false, error: "cancelled" } });
    // Aunque el sleep "termine" después, la acción ya no corre.
    t.calls[0]!.resolve();
    const next = await t.test(MEDIA);
    expect(next.status).toBe(202);
    expect(next.body.seq).toBe(2);
    expect(t.tested).toEqual([]);
  });

  it("un detener viejo (de la cuenta anterior) no cancela la prueba nueva", async () => {
    const t = await setup();
    await t.test(HOTKEY);
    t.calls[0]!.resolve();
    await until(async () => (await t.status()).pending === false);
    expect((await t.test(MEDIA)).body.seq).toBe(2);
    await t.stop({ seq: 1 });
    t.calls[1]!.resolve();
    await until(async () => (await t.status()).pending === false);
    expect(await t.status()).toMatchObject({ last: { seq: 2, ok: true } });
    expect(t.tested).toEqual([HOTKEY, MEDIA]);
  });

  it("detener sin seq cancela la que esté pendiente", async () => {
    const t = await setup();
    await t.test(HOTKEY);
    await t.stop();
    await until(async () => (await t.status()).pending === false);
    expect(await t.status()).toMatchObject({ last: { seq: 1, ok: false, error: "cancelled" } });
  });

  it("cerrar el panel durante la espera: la acción nunca corre", async () => {
    const t = await setup();
    await t.test(HOTKEY);
    t.panel.close();
    t.calls[0]!.resolve();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(t.tested).toEqual([]);
  });

  it("si el sleep termina y en el mismo instante se cierra el panel, tampoco corre", async () => {
    const t = await setup();
    await t.test(HOTKEY);
    t.calls[0]!.resolve();
    t.panel.close();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(t.tested).toEqual([]);
  });

  it("un error de la acción queda como código (con el paso de la multi), sin mensaje ni rechazo suelto", async () => {
    const t = await setup();
    const err = new ActionError("not_found", "C:\\ruta\\secreta");
    err.step = 2;
    err.total = 3;
    t.failNext(err);
    await t.test({ type: "multi", steps: [HOTKEY, SCENE, SCENE] });
    t.calls[0]!.resolve();
    await until(async () => (await t.status()).pending === false);
    expect(await t.status()).toEqual({ pending: false, seq: 1, last: { seq: 1, ok: false, error: "not_found", step: 2, total: 3 } });
    t.failNext(new Error("C:\\otra\\ruta"));
    await t.test(MEDIA);
    t.calls[1]!.resolve();
    await until(async () => (await t.status()).pending === false);
    const last = await t.status();
    expect(last).toEqual({ pending: false, seq: 2, last: { seq: 2, ok: false, error: "action_failed" } });
    expect(JSON.stringify(last)).not.toContain("ruta");
  });

  it("un botón inválido nunca llega a esperar ni a ejecutarse", async () => {
    const t = await setup();
    expect((await t.test({ type: "hotkey", keys: ["ctrl", "nada"] })).status).toBe(400);
    expect(t.calls).toEqual([]);
    expect(await t.status()).toEqual({ pending: false, seq: 0, last: null });
  });
});

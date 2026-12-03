// Probar (panel) contra una multi del iPad, de punta a punta: arranque
// completo (src/index.ts), cliente TCP real y panel HTTP real. El teclado y el
// spawn son falsos: ninguna tecla ni proceso sale de verdad.
//
// Regla: una prueba del panel que manda teclas responde busy si hay una multi
// en curso EN EL MOMENTO DE EJECUTAR (después de la espera), y /api/status lo
// muestra como error busy. Así las teclas de Probar nunca caen en medio de
// una multi.
import { once } from "node:events";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SpawnFn } from "../src/actions.ts";
import { BUTTONS_FILE } from "../src/buttons.ts";
import { CONFIG_FILE } from "../src/config.ts";
import { panelOf, start } from "../src/index.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { hello, newToken, openClient, until } from "./helpers.ts";
import type { Client } from "./helpers.ts";
import { get, post } from "./panel-helpers.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const key = (name: string) => ({ type: "hotkey", keys: [name] });
const C = key("c");
const URL_ACTION = { type: "url", url: "https://example.com/" };

/** Arranque completo con un botón multi "ab": a → espera → b. */
async function boot(options: { waitMs: number; delayMs: number }) {
  const dir = mkdtempSync(join(tmpdir(), "minideck-multilock-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(join(import.meta.dirname, "..", "buttons.example.json"), join(dir, "buttons.example.json"));
  writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ token: newToken() }));
  writeFileSync(
    join(dir, BUTTONS_FILE),
    JSON.stringify({
      version: 2,
      profiles: [
        {
          id: "general",
          name: "General",
          buttons: [{ id: "ab", label: "AB", color: "#000000", action: { type: "multi", steps: [key("a"), { wait: options.waitMs }, key("b")] } }],
        },
      ],
    }),
  );
  /** Teclas que "salieron", en orden. */
  const taps: string[] = [];
  const spawned: string[] = [];
  const spawn: SpawnFn = (command) => {
    spawned.push(command);
    return {
      once(event: string, listener: () => void) {
        if (event === "spawn") queueMicrotask(listener);
        return this;
      },
      unref() {},
    } as ReturnType<SpawnFn>;
  };
  const server: Server = start({
    dir,
    platform: createWindowsPlatform({
      account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
      runSync: () => ({ status: 0 }),
      // Teclado falso: solo anota.
      loadRobot: () => ({ keyTap: (name) => void taps.push(name), typeString: (text) => void taps.push(`texto:${text}`) }),
      spawnPicker: () => {
        throw new Error("las pruebas no abren diálogos");
      },
    }),
    spawn,
    testDelayMs: options.delayMs,
    print: () => {},
    printError: () => {},
    port: 0,
    panelPort: 0,
    listenHost: "127.0.0.1",
    hostName: "equipo-de-prueba",
    exit: () => {},
  });
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  if (!server.listening) await once(server, "listening");
  const handle = panelOf(server);
  const panelPort = Number(new URL((await handle?.ready) ?? "").port);
  const token = handle?.panel.token ?? "";
  const deckToken = (JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8")) as { token: string }).token;

  const test = async (action: unknown) => {
    const res = await post(panelPort, token, "api/test", { button: { id: "t", label: "T", color: "#000000", action } });
    return { status: res.status, body: JSON.parse(res.body) as Record<string, unknown> };
  };
  const stop = async () => (await post(panelPort, token, "api/test/stop", {})).status;
  const fullStatus = async () => JSON.parse((await get(panelPort, token, "api/status")).body) as { clients: number; test: Record<string, unknown> };
  const status = async () => (await fullStatus()).test;
  /** Espera a que la prueba del panel termine y devuelve su resultado. */
  const settled = async () => {
    await until(async () => (await status()).pending === false, 5000);
    return (await status()).last;
  };
  /** Un iPad conectado. press() manda la pulsación; result() espera su resultado. */
  const ipad = async () => {
    const client: Client = await openClient((server.address() as AddressInfo).port);
    cleanups.push(() => client.destroy());
    client.sendJson(hello(deckToken));
    expect((await client.next())?.type).toBe("welcome");
    const result = async () => {
      for (;;) {
        const msg = await client.next();
        if (msg === null) throw new Error("se cerró la conexión");
        if (msg.type === "result") return msg;
      }
    };
    return { client, press: () => client.sendJson({ type: "press", id: "ab" }), result };
  };
  return { taps, spawned, test, stop, status, fullStatus, settled, ipad };
}

describe("Probar con teclas contra una multi del iPad", () => {
  it("caso del verificador: el iPad corre a → espera → b y en medio el panel prueba c: salen a, b (c nunca) y status dice busy", async () => {
    const t = await boot({ waitMs: 800, delayMs: 40 });
    const ipad = await t.ipad();
    ipad.press();
    await until(() => t.taps.length === 1);
    expect(t.taps).toEqual(["a"]);

    const res = await t.test(C);
    expect(res.status).toBe(202);
    expect(await t.settled()).toEqual({ seq: 1, ok: false, error: "busy" });
    // La prueba ya terminó y la multi sigue en su espera.
    expect(t.taps).toEqual(["a"]);

    expect(await ipad.result()).toMatchObject({ id: "ab", ok: true });
    expect(t.taps).toEqual(["a", "b"]);
  });

  it("la multi del iPad empieza durante los 3 s de espera de la prueba del panel: también busy, y salen solo a, b", async () => {
    const t = await boot({ waitMs: 900, delayMs: 350 });
    const ipad = await t.ipad();
    expect((await t.test(C)).status).toBe(202);
    ipad.press();
    await until(() => t.taps.length === 1);
    // La multi arrancó con la prueba todavía esperando.
    expect(await t.status()).toMatchObject({ pending: true, seq: 1 });

    expect(await t.settled()).toEqual({ seq: 1, ok: false, error: "busy" });
    expect(await ipad.result()).toMatchObject({ id: "ab", ok: true });
    expect(t.taps).toEqual(["a", "b"]);
  });
});

describe("Probar contra una multi: adversarial", () => {
  it("lo que cuenta es el momento de ejecutar: si la multi termina durante la espera, la prueba corre (a, b, c)", async () => {
    const t = await boot({ waitMs: 60, delayMs: 500 });
    const ipad = await t.ipad();
    ipad.press();
    await until(() => t.taps.length === 1);
    // Pedida con la multi en curso: se acepta igual, no es 409.
    expect((await t.test(C)).status).toBe(202);
    expect(await ipad.result()).toMatchObject({ ok: true });
    expect(await t.status()).toMatchObject({ pending: true });
    expect(await t.settled()).toEqual({ seq: 1, ok: true });
    expect(t.taps).toEqual(["a", "b", "c"]);
  });

  it("un busy del panel no suelta el candado del iPad: otra multi sigue recibiendo busy, y al terminar el panel vuelve a poder probar", async () => {
    const t = await boot({ waitMs: 900, delayMs: 20 });
    const first = await t.ipad();
    const second = await t.ipad();
    first.press();
    await until(() => t.taps.length === 1);

    // Tecla suelta, media y una multi con teclas: las tres rebotan.
    for (const action of [C, { type: "media", key: "volup" }, { type: "multi", steps: [C, { wait: 1 }, key("d")] }]) {
      expect((await t.test(action)).status, JSON.stringify(action)).toBe(202);
      expect(await t.settled(), JSON.stringify(action)).toMatchObject({ ok: false, error: "busy" });
    }
    // El candado sigue tomado por la primera multi.
    second.press();
    expect(await second.result()).toMatchObject({ id: "ab", ok: false, error: "busy" });
    expect(t.taps).toEqual(["a"]);

    expect(await first.result()).toMatchObject({ ok: true });
    expect(t.taps).toEqual(["a", "b"]);
    // El panel no quedó trabado.
    expect((await t.test(C)).status).toBe(202);
    expect(await t.settled()).toMatchObject({ seq: 4, ok: true });
    expect(t.taps).toEqual(["a", "b", "c"]);
  });

  it("detener la prueba durante su espera, con una multi en curso: queda cancelled (no busy) y la multi sigue entera", async () => {
    const t = await boot({ waitMs: 300, delayMs: 5000 });
    const ipad = await t.ipad();
    ipad.press();
    await until(() => t.taps.length === 1);
    expect((await t.test(C)).status).toBe(202);
    expect(await t.stop()).toBe(200);
    expect(await t.settled()).toEqual({ seq: 1, ok: false, error: "cancelled" });
    expect(await ipad.result()).toMatchObject({ ok: true });
    expect(t.taps).toEqual(["a", "b"]);
  });

  it("una prueba sin teclas no espera ni rebota por la multi; una multi sin teclas sí rebota, como antes", async () => {
    const t = await boot({ waitMs: 800, delayMs: 20 });
    const ipad = await t.ipad();
    ipad.press();
    await until(() => t.taps.length === 1);
    expect(await t.test(URL_ACTION)).toEqual({ status: 200, body: { ok: true } });
    expect(t.spawned).toHaveLength(1);
    expect(await t.test({ type: "multi", steps: [URL_ACTION] })).toEqual({ status: 200, body: { ok: false, error: "busy" } });
    expect(t.spawned).toHaveLength(1);
    expect(await ipad.result()).toMatchObject({ ok: true });
    expect(t.taps).toEqual(["a", "b"]);
  });

  it("si el iPad se desconecta a mitad de la multi, el candado se suelta y la prueba del panel corre (a, c; b nunca)", async () => {
    const t = await boot({ waitMs: 5000, delayMs: 20 });
    const ipad = await t.ipad();
    ipad.press();
    await until(() => t.taps.length === 1);
    ipad.client.destroy();
    await until(async () => (await t.fullStatus()).clients === 0);
    // La multi abortada termina (y suelta el candado) en el mismo turno en que el servidor ve el cierre.
    await until(async () => {
      expect((await t.test(C)).status).toBe(202);
      return ((await t.settled()) as { ok: boolean }).ok;
    });
    expect(t.taps).toEqual(["a", "c"]);
  });

  it("al revés: una multi con teclas probada desde el panel toma el candado y la multi del iPad recibe busy", async () => {
    const t = await boot({ waitMs: 50, delayMs: 20 });
    const ipad = await t.ipad();
    expect((await t.test({ type: "multi", steps: [C, { wait: 600 }, key("d")] })).status).toBe(202);
    await until(() => t.taps.length === 1);
    ipad.press();
    expect(await ipad.result()).toMatchObject({ id: "ab", ok: false, error: "busy" });
    expect(await t.settled()).toEqual({ seq: 1, ok: true });
    expect(t.taps).toEqual(["c", "d"]);
  });

  it("dos pruebas con teclas seguidas contra la misma multi: las dos busy, ninguna tecla de más", async () => {
    const t = await boot({ waitMs: 900, delayMs: 150 });
    const ipad = await t.ipad();
    ipad.press();
    await until(() => t.taps.length === 1);
    expect((await t.test(C)).status).toBe(202);
    // Mientras la primera espera, la segunda es 409 (una prueba a la vez), no una tecla.
    expect(await t.test(key("d"))).toEqual({ status: 409, body: { ok: false, error: "busy" } });
    expect(await t.settled()).toEqual({ seq: 1, ok: false, error: "busy" });
    expect((await t.test(key("d"))).status).toBe(202);
    expect(await t.settled()).toEqual({ seq: 2, ok: false, error: "busy" });
    expect(await ipad.result()).toMatchObject({ ok: true });
    expect(t.taps).toEqual(["a", "b"]);
  });
});

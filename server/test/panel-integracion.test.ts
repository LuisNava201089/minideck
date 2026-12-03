// Panel con el arranque completo (src/index.ts) en una carpeta temporal: OBS
// falso con contraseña, cliente TCP real. Lo central: ninguna respuesta del
// panel lleva el token del iPad ni la clave de OBS, y guardar llega al iPad
// conectado sin desconectarlo.
import { once } from "node:events";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FailureTracker } from "../src/auth.ts";
import { BUTTONS_FILE } from "../src/buttons.ts";
import { PAIR_MAX_FAILURES } from "../src/pairing.ts";
import { CONFIG_FILE } from "../src/config.ts";
import { OBS_FILE } from "../src/obs.ts";
import { panelOf, start } from "../src/index.ts";
import type { StartOptions } from "../src/index.ts";
import { PANEL_BACKUP_FILE } from "../src/panel/store.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { FakeObs } from "./fake-obs.ts";
import { hello, newToken, openClient, sleep, until } from "./helpers.ts";
import type { Client } from "./helpers.ts";
import { corsHeaders, get, post } from "./panel-helpers.ts";
import type { RawResponse } from "./panel-helpers.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function newDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "minideck-panel-int-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(join(import.meta.dirname, "..", "buttons.example.json"), join(dir, "buttons.example.json"));
  return dir;
}

function testPlatform() {
  return createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    runSync: () => ({ status: 0 }),
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
    spawnPicker: () => {
      throw new Error("las pruebas no abren diálogos");
    },
  });
}

async function boot(dir: string, extra: Partial<StartOptions> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const server: Server = start({
    dir,
    platform: testPlatform(),
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    port: 0,
    panelPort: 0,
    listenHost: "127.0.0.1",
    hostName: "equipo-de-prueba",
    exit: () => {},
    ...extra,
  });
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  if (!server.listening) await once(server, "listening");
  const handle = panelOf(server);
  const url = handle ? await handle.ready : null;
  const panelPort = url ? Number(new URL(url).port) : 0;
  const token = handle?.panel.token ?? "";
  return { server, out, err, url, panelPort, token, port: (server.address() as AddressInfo).port };
}

/** El próximo mensaje de ese tipo; se salta los demás (p. ej. un obsState por broadcast). */
async function nextOfType(client: Client, type: string, max = 20): Promise<Record<string, unknown>> {
  for (let i = 0; i < max; i++) {
    const msg = await client.next();
    if (msg === null) throw new Error(`la conexión se cerró esperando ${type}`);
    if (msg.type === type) return msg;
  }
  throw new Error(`no llegó ${type} en ${max} mensajes`);
}

describe("panel con el arranque completo", () => {
  it("ninguna respuesta lleva el token del iPad ni la clave de OBS; guardar llega al iPad sin desconectarlo", async () => {
    const dir = newDir();
    const password = newToken();
    const fake = await FakeObs.start({ password, scenes: ["Escena", "Juego"] });
    cleanups.push(() => fake.wss.close());
    writeFileSync(join(dir, OBS_FILE), JSON.stringify({ host: "127.0.0.1", port: fake.port, password }));
    const b = await boot(dir);
    const deckToken = (JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8")) as { token: string }).token;
    expect(b.url).toBe(`http://127.0.0.1:${b.panelPort}/${b.token}/`);
    // La URL del panel sale por consola; el token del iPad, solo en el primer arranque (no en la URL).
    expect(b.out.join("\n")).toContain(b.url);
    expect(b.url).not.toContain(deckToken);
    await until(() => fake.identifiedCount === 1);

    const responses: RawResponse[] = [];
    const track = async (res: Promise<RawResponse>) => {
      const got = await res;
      responses.push(got);
      return got;
    };

    // iPad conectado antes de guardar.
    const ipad = await openClient(b.port);
    cleanups.push(() => ipad.destroy());
    ipad.sendJson(hello(deckToken));
    expect((await ipad.next())?.type).toBe("welcome");
    expect((await nextOfType(ipad, "obsState")).type).toBe("obsState");

    // Estado.
    await until(async () => JSON.parse((await track(get(b.panelPort, b.token, "api/status"))).body).clients === 1);
    const status = JSON.parse((await track(get(b.panelPort, b.token, "api/status"))).body);
    expect(status).toMatchObject({ clients: 1, obs: { configured: true, connected: true, scenes: ["Escena", "Juego"] }, screen: { active: false } });

    // Leer y guardar con un botón nuevo y un mute-toggle nuevo.
    const deck = JSON.parse((await track(get(b.panelPort, b.token, "api/deck"))).body);
    expect(deck).toMatchObject({ allowShell: false, platform: "windows", canPickFile: true, error: null });
    deck.doc.profiles[0].buttons.push({ id: "nuevo", label: "Nuevo", color: "#123456", action: { type: "media", key: "next" } });
    deck.doc.profiles[3].buttons.push({ id: "mute-escritorio", label: "Escritorio", color: "#123456", action: { type: "obs", op: "mute-toggle", input: "@desktop1" } });
    fake.setMute("Audio del escritorio", true);
    const saved = await track(post(b.panelPort, b.token, "api/save", { doc: deck.doc, rev: deck.rev }));
    expect(saved.status).toBe(200);
    expect(JSON.parse(saved.body)).toMatchObject({ ok: true, notified: 1 });

    // El iPad recibe el welcome nuevo y el obsState con el input nuevo, sin
    // cortarse. Por tipo, no por orden: el mute de arriba manda un obsState
    // por broadcast que puede llegar antes o después del welcome.
    const welcome = await nextOfType(ipad, "welcome");
    expect(JSON.stringify(welcome)).toContain('"nuevo"');
    // Después del welcome nuevo llega siempre un obsState. La app no resetea
    // OBS con un welcome (DeckConnection solo entrega los perfiles), pero así
    // queda al día aunque el broadcast haya llegado antes.
    let muted: unknown;
    for (let i = 0; i < 5 && muted === undefined; i++) {
      const msg = await nextOfType(ipad, "obsState");
      muted = (msg.muted as Record<string, boolean>)["@desktop1"];
    }
    expect(muted).toBe(true);
    ipad.sendJson({ type: "ping" });
    expect((await nextOfType(ipad, "pong")).type).toBe("pong");

    // En disco: el archivo nuevo y el respaldo del anterior.
    expect(readFileSync(join(dir, BUTTONS_FILE), "utf8")).toContain('"mute-escritorio"');
    expect(existsSync(join(dir, PANEL_BACKUP_FILE))).toBe(true);

    // Guardar otra vez con la rev vieja: conflicto.
    const stale = await track(post(b.panelPort, b.token, "api/save", { doc: deck.doc, rev: deck.rev }));
    expect(stale.status).toBe(409);
    // Una config inválida: 400 con el motivo, sin tocar nada.
    const fresh = JSON.parse((await track(get(b.panelPort, b.token, "api/deck"))).body);
    const bad = await track(post(b.panelPort, b.token, "api/save", { doc: { version: 2, profiles: [] }, rev: fresh.rev }));
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body)).toMatchObject({ ok: false, error: "invalid" });
    // Un shell nuevo con allowShell en false: rechazado.
    fresh.doc.profiles[0].buttons.push({ id: "sh", label: "Sh", color: "#000000", action: { type: "shell", cmd: "calc" } });
    const shell = await track(post(b.panelPort, b.token, "api/save", { doc: fresh.doc, rev: fresh.rev }));
    expect(JSON.parse(shell.body)).toMatchObject({ ok: false, error: "shell_disabled" });

    // Probar: una escena de OBS (falso) se ejecuta de verdad; un shell no.
    const scene = await track(post(b.panelPort, b.token, "api/test", { button: { id: "t", label: "T", color: "#000000", action: { type: "obs", op: "scene", name: "Juego" } } }));
    expect(JSON.parse(scene.body)).toEqual({ ok: true });
    expect(fake.current).toBe("Juego");
    const notShell = await track(post(b.panelPort, b.token, "api/test", { button: { id: "t", label: "T", color: "#000000", action: { type: "shell", cmd: "calc" } } }));
    expect(JSON.parse(notShell.body)).toEqual({ ok: false, error: "shell_disabled" });

    // Emparejar sin reiniciar: el código del panel sirve en el protocolo del iPad.
    const pair = JSON.parse((await track(post(b.panelPort, b.token, "api/pair", {}))).body);
    expect(pair.code).toMatch(/^[0-9]{6}$/);
    expect(pair.ttlMs).toBeGreaterThan(110_000);
    const during = JSON.parse((await track(get(b.panelPort, b.token, "api/status"))).body);
    expect(during.pairing).toMatchObject({ active: true, gen: pair.gen, end: null });
    expect(b.out.join("\n")).not.toContain(pair.code);
    const newIpad = await openClient(b.port);
    cleanups.push(() => newIpad.destroy());
    newIpad.sendJson({ type: "pair", code: pair.code, client: "vitest", version: "0.3.0" });
    expect(await newIpad.next()).toMatchObject({ type: "paired", token: deckToken });
    newIpad.destroy();
    const after = JSON.parse((await track(get(b.panelPort, b.token, "api/status"))).body);
    expect(after.pairing).toMatchObject({ active: false, remainingMs: 0, gen: pair.gen, end: "used" });

    // Examinar…: el diálogo falla (en pruebas no se abre ninguno) y responde un código.
    const pick = await track(post(b.panelPort, b.token, "api/pick-file", {}));
    expect(JSON.parse(pick.body)).toEqual({ ok: false, error: "picker_failed" });

    // Lo central: nada de lo que respondió el panel lleva secretos.
    expect(responses.length).toBeGreaterThan(12);
    for (const res of responses) {
      const all = res.body + JSON.stringify(res.headers);
      expect(all).not.toContain(deckToken);
      expect(all).not.toContain(deckToken.slice(0, 16));
      expect(all).not.toContain(password);
      expect(all).not.toContain(password.slice(0, 16));
      expect(corsHeaders(res)).toEqual([]);
    }
    // Las páginas tampoco.
    for (const asset of ["", "panel.js", "model.js", "panel.css"]) {
      const res = await get(b.panelPort, b.token, asset);
      expect(res.status).toBe(200);
      expect(res.body).not.toContain(deckToken);
      expect(res.body).not.toContain(password);
    }
    ipad.destroy();
  });

  it("un código nuevo (otra pestaña) anula el anterior y el estado lo dice con gen", async () => {
    const dir = newDir();
    const b = await boot(dir);
    const first = JSON.parse((await post(b.panelPort, b.token, "api/pair", {})).body);
    const second = JSON.parse((await post(b.panelPort, b.token, "api/pair", {})).body);
    expect(second.gen).toBe(first.gen + 1);
    const status = JSON.parse((await get(b.panelPort, b.token, "api/status")).body);
    expect(status.pairing).toMatchObject({ active: true, gen: second.gen, end: null });
    if (first.code !== second.code) {
      const client = await openClient(b.port);
      cleanups.push(() => client.destroy());
      client.sendJson({ type: "pair", code: first.code, client: "vitest", version: "0.3.0" });
      expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
    }
  });

  it("un código pedido desde el panel se anula a los PAIR_MAX_FAILURES (10) intentos malos; un código nuevo reinicia la cuenta", async () => {
    expect(PAIR_MAX_FAILURES).toBe(10);
    // El tracker de IPs bloquearía 127.0.0.1 a los 5 fallos: uno con más
    // margen (solo inyectable por código) para llegar al tope del código.
    const b = await boot(newDir(), { tracker: new FailureTracker(1000), pairing: { generate: () => "424242" } });
    const attempt = async (code: string) => {
      const client = await openClient(b.port);
      cleanups.push(() => client.destroy());
      client.sendJson({ type: "pair", code, client: "vitest", version: "0.3.0" });
      const answer = await client.next();
      client.destroy();
      return answer;
    };
    const pairing = async () => JSON.parse((await get(b.panelPort, b.token, "api/status")).body).pairing;

    const first = JSON.parse((await post(b.panelPort, b.token, "api/pair", {})).body);
    for (let i = 0; i < PAIR_MAX_FAILURES - 1; i++) expect(await attempt("000000")).toEqual({ type: "error", error: "auth_failed" });
    expect(await pairing()).toMatchObject({ active: true, gen: first.gen, end: null });
    // Un código nuevo desde el panel: la cuenta vuelve a cero.
    const second = JSON.parse((await post(b.panelPort, b.token, "api/pair", {})).body);
    for (let i = 0; i < PAIR_MAX_FAILURES - 1; i++) await attempt("000000");
    expect(await pairing()).toMatchObject({ active: true, gen: second.gen, end: null });
    // El décimo intento malo con este código lo anula.
    await attempt("000000");
    expect(await pairing()).toMatchObject({ active: false, remainingMs: 0, gen: second.gen, end: "annulled" });
    // Y el código correcto ya no sirve.
    expect(await attempt("424242")).toEqual({ type: "error", error: "auth_failed", detail: "pairing_off" });
  });

  it("npm run pair (con su código de consola) también sube gen, para que el panel sepa", async () => {
    const b = await boot(newDir(), { pair: true });
    const status = JSON.parse((await get(b.panelPort, b.token, "api/status")).body);
    expect(status.pairing).toMatchObject({ active: true, gen: 1, end: null });
    const fromPanel = JSON.parse((await post(b.panelPort, b.token, "api/pair", {})).body);
    expect(fromPanel.gen).toBe(2);
  });

  it("npm run panel abre el navegador en la URL; \"panel\": false no abre nada", async () => {
    const opened: string[] = [];
    const b = await boot(newDir(), { openPanel: true, openBrowser: async (url) => void opened.push(url) });
    await until(() => opened.length === 1);
    expect(opened).toEqual([b.url]);

    const dir = newDir();
    writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ token: newToken(), panel: false }));
    const off = await boot(dir, { openPanel: true, openBrowser: async (url) => void opened.push(url) });
    expect(off.url).toBeNull();
    expect(panelOf(off.server)).toBeUndefined();
    await sleep(20);
    expect(opened).toHaveLength(1);
    expect(off.out.join("\n")).not.toContain("Panel de configuración");
  });

  it("con el puerto del panel ocupado avisa y el deck sigue funcionando", async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => blocker.close(() => resolve())));
    const busy = (blocker.address() as AddressInfo).port;
    const dir = newDir();
    const b = await boot(dir, { panelPort: busy });
    expect(b.url).toBeNull();
    expect(b.err.join("\n")).toContain(`El panel no pudo usar el puerto ${busy} (ocupado)`);
    const deckToken = (JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8")) as { token: string }).token;
    const client = await openClient(b.port);
    cleanups.push(() => client.destroy());
    client.sendJson(hello(deckToken));
    expect((await client.next())?.type).toBe("welcome");
    client.destroy();
  });

  it("el panel se cierra con el servidor", async () => {
    const b = await boot(newDir());
    const panel = panelOf(b.server)!.panel;
    await new Promise<void>((resolve) => b.server.close(() => resolve()));
    await until(() => !panel.server.listening);
  });

  it("al arrancar con botones mic no hace falta el panel; guardar el primero abre el micrófono", async () => {
    const dir = newDir();
    let created = 0;
    const platform = testPlatform();
    const b = await boot(dir, {
      platform: {
        ...platform,
        createMic: () => {
          created++;
          return { read: async () => false, apply: async () => true, close: () => {} };
        },
      },
    });
    await sleep(20);
    expect(created).toBe(0);
    const deck = JSON.parse((await get(b.panelPort, b.token, "api/deck")).body);
    deck.doc.profiles[0].buttons.push({ id: "mic-pc", label: "Mic", color: "#000000", action: { type: "mic", op: "toggle" } });
    expect((await post(b.panelPort, b.token, "api/save", { doc: deck.doc, rev: deck.rev })).status).toBe(200);
    expect(created).toBe(1);
  });
});

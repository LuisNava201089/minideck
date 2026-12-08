// Detener (npm run autostart:stop): primero el cierre ordenado por el panel
// (POST /<token>/api/apagar), y solo si no alcanza, a la fuerza sobre ESE PID
// confirmado como node.exe. Revisión adversarial de la ruta nueva del panel:
// una prueba por caso. Nada real: PID, reloj, tasklist y taskkill falsos; los
// pedidos HTTP van a un panel de la prueba en 127.0.0.1.
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cli, requestShutdown } from "../src/autostart.ts";
import type { CliDeps } from "../src/autostart.ts";
import { CONFIG_FILE, PANEL_URL_FILE, PID_FILE } from "../src/data-files.ts";
import { panelOf, start } from "../src/index.ts";
import type { AutostartTools } from "../src/platform/index.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { writePanelUrl, writePidFile } from "../src/runtime-files.ts";
import { raw, sameOrigin } from "./panel-helpers.ts";
import { until } from "./helpers.ts";

const APP_DIR = join(import.meta.dirname, "..");

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-stop-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeWindows(stops: string[] = []) {
  const base = createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    env: {},
    runSync: () => ({ status: 0 }),
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
  });
  // nvidia-smi y el PowerShell de red falsos: registran cuándo se los mata.
  return {
    ...base,
    createMetrics: () => ({
      gpu: { start() {}, stop: () => void stops.push("nvidia-smi") },
      net: { start() {}, stop: () => void stops.push("powershell-red") },
      disks: null,
    }),
  };
}

async function bootPanel(onShutdown?: () => void, stops: string[] = []) {
  const dir = tempDir();
  const server: Server = start({
    dir,
    appDir: APP_DIR,
    platform: fakeWindows(stops),
    print: () => {},
    printError: () => {},
    port: 0,
    listenHost: "127.0.0.1",
    panelPort: 0,
    exit: () => {},
    onShutdown,
  });
  cleanups.push(() => new Promise<void>((resolve) => (server.listening ? server.close(() => resolve()) : resolve())));
  const url = (await panelOf(server)!.ready)!;
  const port = Number(new URL(url).port);
  return { dir, server, url, port, token: panelOf(server)!.panel.token };
}

describe("POST /<token>/api/apagar", () => {
  it("cierre ordenado: responde ok, mata nvidia-smi y el PowerShell de red, y avisa una sola vez", async () => {
    let calls = 0;
    const stops: string[] = [];
    const { port, token } = await bootPanel(() => void calls++, stops);
    const res = await raw(port, { method: "POST", path: `/${token}/api/apagar`, headers: sameOrigin(port), body: "{}" });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true });
    await until(() => calls === 1);
    expect(stops).toEqual(expect.arrayContaining(["nvidia-smi", "powershell-red"]));
    // Un segundo pedido (doble clic, reintento) no repite el cierre.
    await raw(port, { method: "POST", path: `/${token}/api/apagar`, headers: sameOrigin(port), body: "{}" }).catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toBe(1);
  });

  it("start() sin onShutdown (pruebas, uso suelto): unsupported y no cierra nada", async () => {
    const { server, port, token } = await bootPanel(undefined);
    const res = await raw(port, { method: "POST", path: `/${token}/api/apagar`, headers: sameOrigin(port), body: "{}" });
    expect(JSON.parse(res.body)).toEqual({ ok: false, error: "unsupported" });
    expect(server.listening).toBe(true);
  });

  const attacks: [string, (port: number, token: string) => Parameters<typeof raw>[1]][] = [
    ["por GET", (_p, token) => ({ path: `/${token}/api/apagar` })],
    ["sin token", (port) => ({ method: "POST", path: "/api/apagar", headers: sameOrigin(port), body: "{}" })],
    ["con otro token", (port) => ({ method: "POST", path: `/${"A".repeat(43)}/api/apagar`, headers: sameOrigin(port), body: "{}" })],
    ["sin Origin", (port, token) => ({ method: "POST", path: `/${token}/api/apagar`, headers: { ...sameOrigin(port), origin: null }, body: "{}" })],
    ["con Origin ajeno", (port, token) => ({ method: "POST", path: `/${token}/api/apagar`, headers: { ...sameOrigin(port), origin: "http://evil.example" }, body: "{}" })],
    ["con Host ajeno (DNS rebinding)", (port, token) => ({ method: "POST", path: `/${token}/api/apagar`, headers: { ...sameOrigin(port), host: `evil.example:${port}` }, body: "{}" })],
    ["desde otro sitio (same-site)", (port, token) => ({ method: "POST", path: `/${token}/api/apagar`, headers: { ...sameOrigin(port), "sec-fetch-site": "same-site" }, body: "{}" })],
    ["como formulario (text/plain)", (port, token) => ({ method: "POST", path: `/${token}/api/apagar`, headers: { ...sameOrigin(port), "content-type": "text/plain" }, body: "{}" })],
  ];
  for (const [name, build] of attacks) {
    it(`${name}: 403 y el servidor sigue`, async () => {
      let calls = 0;
      const { server, port, token } = await bootPanel(() => void calls++);
      const res = await raw(port, build(port, token));
      expect(res.status).toBe(403);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(calls).toBe(0);
      expect(server.listening).toBe(true);
    });
  }
});

describe("requestShutdown", () => {
  it("contra el panel real: true y el panel recibe el pedido", async () => {
    let calls = 0;
    const { url } = await bootPanel(() => void calls++);
    expect(await requestShutdown(url)).toBe(true);
    await until(() => calls === 1);
  });

  it("nadie escuchando, o un servidor que no contesta ok: false, sin lanzar", async () => {
    const token = "A".repeat(43);
    const http = createServer((_req, res) => res.end("hola"));
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const port = (http.address() as AddressInfo).port;
    cleanups.push(() => new Promise<void>((resolve) => http.close(() => resolve())));
    expect(await requestShutdown(`http://127.0.0.1:${port}/${token}/`)).toBe(false);
    await new Promise<void>((resolve) => http.close(() => resolve()));
    expect(await requestShutdown(`http://127.0.0.1:${port}/${token}/`)).toBe(false);
  });

  it("una URL que no es la del panel ni se intenta", async () => {
    expect(await requestShutdown("http://evil.example/x/")).toBe(false);
  });
});

const HOUR = 3_600_000;
const NOW = 10 * HOUR;
const URL_OK = `http://127.0.0.1:47801/${"Abc_-123".repeat(5)}xyz/`;

interface StopWorld {
  /** Vivo hasta que algo lo mata: "apagar" (cierre ordenado) o "taskkill". */
  diesOn: "apagar" | "taskkill" | "nunca";
  isNode?: boolean;
  autostart?: boolean;
  /** Sin tools de arranque (macOS). */
  noTools?: boolean;
  startedAt?: number;
  portBusy?: boolean;
  noPid?: boolean;
  /** Lo que contesta schtasks /Query: si la tarea MiniDeck está instalada. Default true. */
  installed?: boolean;
}

function stopDeps(world: StopWorld) {
  const dir = tempDir();
  const events: string[] = [];
  let alive = true;
  if (!world.noPid) writePidFile(dir, { pid: 4242, startedAt: world.startedAt ?? NOW - HOUR, autostart: world.autostart ?? true });
  writePanelUrl(dir, URL_OK, createWindowsPlatform({ account: "x\\y", env: {}, runSync: () => ({ status: 0 }) }), () => {});
  const tools: AutostartTools = {
    install: () => ({ ok: true }),
    remove: () => ({ existed: true }),
    isInstalled: () => world.installed ?? true,
    endTask: () => void events.push("schtasks /End"),
    isNodeProcess: (pid) => (events.push(`tasklist ${pid}`), world.isNode ?? true),
    killTree: (pid) => {
      events.push(`taskkill ${pid}`);
      if (world.diesOn === "taskkill") alive = false;
      return true;
    },
  };
  const out: string[] = [];
  const err: string[] = [];
  const deps: CliDeps = {
    dir,
    appDir: APP_DIR,
    platform: world.noTools ? createMacosPlatform() : { ...createMacosPlatform(), autostart: tools },
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    probe: {
      now: () => NOW,
      uptimeMs: () => 5 * HOUR,
      isAlive: (pid) => pid === 4242 && alive,
      probePort: async () => world.portBusy ?? false,
      selfPid: 1,
    },
    async requestShutdown(url) {
      events.push(`apagar ${url === URL_OK ? "url-ok" : url}`);
      if (world.diesOn === "apagar") alive = false;
      return true;
    },
    open: () => {
      throw new Error("stop no abre nada");
    },
    sleep: async () => {},
    nodePath: "C:\\node\\node.exe",
    waitMs: 1000,
    pollMs: 100,
  };
  return { deps, dir, events, out, err };
}

describe("npm run autostart:stop", () => {
  it("cierre ordenado: pide apagar por el panel, espera, limpia y no mata nada", async () => {
    const { deps, dir, events, out } = stopDeps({ diesOn: "apagar" });
    expect(await cli("stop", deps)).toBe(0);
    expect(events).toEqual(["apagar url-ok"]);
    expect(out.join("\n")).toMatch(/detenido/i);
    expect(out.join("\n")).toMatch(/iniciar sesión/i);
    expect(existsSync(join(dir, PID_FILE))).toBe(false);
    expect(existsSync(join(dir, PANEL_URL_FILE))).toBe(false);
  });

  it("no se cierra a tiempo (autostart): termina la tarea y mata el árbol de ESE node", async () => {
    const { deps, events, out } = stopDeps({ diesOn: "taskkill" });
    expect(await cli("stop", deps)).toBe(0);
    expect(events).toEqual(["apagar url-ok", "tasklist 4242", "schtasks /End", "taskkill 4242"]);
    expect(out.join("\n")).toMatch(/a la fuerza/i);
  });

  it("no se cierra a tiempo (consola): mata el árbol, sin tocar la tarea", async () => {
    const { deps, events } = stopDeps({ diesOn: "taskkill", autostart: false });
    expect(await cli("stop", deps)).toBe(0);
    expect(events).toEqual(["apagar url-ok", "tasklist 4242", "taskkill 4242"]);
  });

  it("el PID ya no es node.exe: no mata nada y lo dice", async () => {
    const { deps, events, err } = stopDeps({ diesOn: "nunca", isNode: false });
    expect(await cli("stop", deps)).toBe(1);
    expect(events).toEqual(["apagar url-ok", "tasklist 4242"]);
    expect(err.join("\n")).toMatch(/no se toca|no es MiniDeck/i);
  });

  it("ni a la fuerza muere: 1 y lo dice", async () => {
    const { deps, events } = stopDeps({ diesOn: "nunca" });
    expect(await cli("stop", deps)).toBe(1);
    expect(events.at(-1)).toBe("taskkill 4242");
  });

  it("sin herramientas de arranque (macOS) y sin cierre: no hay fuerza, 1", async () => {
    const { deps, events } = stopDeps({ diesOn: "nunca", noTools: true });
    expect(await cli("stop", deps)).toBe(1);
    expect(events).toEqual(["apagar url-ok"]);
  });

  it("no está corriendo: lo dice, limpia los archivos viejos y no pide ni mata nada", async () => {
    const { deps, dir, events, out } = stopDeps({ diesOn: "nunca", noPid: true });
    expect(await cli("stop", deps)).toBe(0);
    expect(events).toEqual([]);
    expect(out.join("\n")).toMatch(/no está corriendo/);
    expect(existsSync(join(dir, PANEL_URL_FILE))).toBe(false);
  });

  it("con la tarea instalada: detenido y no corriendo dicen cómo arrancar la tarea, no npm start", async () => {
    for (const world of [{ diesOn: "apagar" as const }, { diesOn: "taskkill" as const }, { diesOn: "nunca" as const, noPid: true }]) {
      const { deps, out } = stopDeps({ ...world, installed: true });
      expect(await cli("stop", deps)).toBe(0);
      const text = out.join("\n");
      expect(text, world.diesOn).toContain("Arráncalo con: schtasks /Run /TN MiniDeck");
      expect(text, world.diesOn).not.toContain("npm start");
    }
  });

  it("sin la tarea (o sin herramientas de arranque): dicen npm start", async () => {
    for (const world of [
      { diesOn: "apagar" as const, installed: false, autostart: false },
      { diesOn: "nunca" as const, noPid: true, installed: false },
      { diesOn: "apagar" as const, noTools: true, autostart: false },
    ]) {
      const { deps, out } = stopDeps(world);
      expect(await cli("stop", deps)).toBe(0);
      const text = out.join("\n");
      expect(text).toContain("Arráncalo con: npm start");
      expect(text).not.toContain("schtasks");
    }
  });

  it("PID de antes de reiniciar el PC: es basura, no se mata aunque haya un proceso con ese número", async () => {
    const { deps, dir, events } = stopDeps({ diesOn: "nunca", startedAt: 1 * HOUR });
    expect(await cli("stop", deps)).toBe(0);
    expect(events).toEqual([]);
    expect(existsSync(join(dir, PID_FILE))).toBe(false);
  });

  it("puerto ocupado sin PID de MiniDeck: no se toca ese proceso", async () => {
    const { deps, events, err } = stopDeps({ diesOn: "nunca", noPid: true, portBusy: true });
    writeFileSync(join(deps.dir, CONFIG_FILE), JSON.stringify({ port: 47800 }));
    expect(await cli("stop", deps)).toBe(1);
    expect(events).toEqual([]);
    expect(err.join("\n")).toMatch(/puerto/);
  });
});

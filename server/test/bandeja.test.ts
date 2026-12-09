// Modo --bandeja (I1): node lanzado por la bandeja del instalador. Todo va al
// log, se detiene cerrando stdin (el mismo cierre ordenado que /api/apagar) y
// "ya hay otro MiniDeck" sale con 4. Nada real: stdin es un PassThrough, exit
// y findRunning son falsos, la plataforma es la de Windows con runSync falso
// (ni icacls ni teclado), nvidia-smi y el PowerShell de red son falsos, el log
// va a una carpeta temporal y todo escucha en 127.0.0.1 con puertos efímeros.
// process.exit está interceptado: si el código lo llamara en vez del exit
// falso, la prueba falla por aserción en lugar de terminar el proceso.
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { Server as NetServer, createServer } from "node:net";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_FILE, LOGS_DIR, PANEL_URL_FILE, PID_FILE } from "../src/data-files.ts";
import * as index from "../src/index.ts";
import { main, panelOf, run } from "../src/index.ts";
import type { MainDeps, StartOptions } from "../src/index.ts";
import * as instance from "../src/instance.ts";
import { runModeOf } from "../src/instance.ts";
import { createFileLogger } from "../src/logger.ts";
import * as model from "../src/panel/public/model.js";
import type { Platform } from "../src/platform/index.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { raw, sameOrigin } from "./panel-helpers.ts";
import { sleep, until } from "./helpers.ts";

const APP_DIR = join(import.meta.dirname, "..");
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const cleanups: (() => Promise<void> | void)[] = [];
/** Llamadas a process.exit de verdad (interceptadas): siempre deben ser cero. */
let realExits: unknown[] = [];
let signalsBefore: Map<string, unknown[]>;

beforeEach(() => {
  realExits = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    realExits.push(code);
  }) as never);
  signalsBefore = new Map(SIGNALS.map((signal) => [signal, process.listeners(signal)]));
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  // run() engancha señales del proceso: se sueltan las que dejó cada prueba.
  for (const signal of SIGNALS) {
    for (const listener of process.listeners(signal)) {
      if (!signalsBefore.get(signal)!.includes(listener)) process.off(signal, listener as () => void);
    }
  }
  vi.restoreAllMocks();
  expect(realExits, "el código llamó a process.exit de verdad").toEqual([]);
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-bandeja-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Espera la condición; si no se cumple, sigue (la aserción de después dice qué faltó). */
async function settle(condition: () => boolean, ms = 3000): Promise<void> {
  await until(condition, ms).catch(() => {});
}

function fakeWindows(stops: string[] = [], overrides: Partial<Platform> = {}): Platform {
  const base = createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    env: {},
    runSync: () => ({ status: 0 }),
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
    spawnPicker: () => {
      throw new Error("las pruebas no abren diálogos");
    },
  });
  return {
    ...base,
    createMetrics: () => ({
      gpu: { start() {}, stop: () => void stops.push("nvidia-smi") },
      net: { start() {}, stop: () => void stops.push("powershell-red") },
      disks: null,
    }),
    ...overrides,
  };
}

function allLogs(dir: string): string {
  const logs = join(dir, LOGS_DIR);
  if (!existsSync(logs)) return "";
  return readdirSync(logs)
    .map((name) => readFileSync(join(logs, name), "utf8"))
    .join("\n");
}

interface TrayOptions {
  argv?: string[];
  /** true = otro MiniDeck corriendo. Promesa = la comprobación tarda. */
  running?: boolean | Promise<boolean>;
  stops?: string[];
  platform?: Partial<Platform>;
  /** Puerto del deck (default: efímero). */
  port?: number;
  /** Se llama justo después de arrancar (antes de que escuche). */
  afterRun?: (stdin: PassThrough) => void;
}

/**
 * main() en modo bandeja con el run() real, pero con puertos efímeros y SIEMPRE
 * en 127.0.0.1 (nunca en la red), y con stdin, exit y findRunning falsos.
 */
function bootTray(options: TrayOptions = {}) {
  const data = tempDir();
  const stdin = new PassThrough();
  const consoleLines: string[] = [];
  const exits: number[] = [];
  const servers: Server[] = [];
  const started: StartOptions[] = [];
  const stops = options.stops ?? [];
  const deps: MainDeps = {
    platform: fakeWindows(stops, options.platform),
    appDir: APP_DIR,
    print: (line) => consoleLines.push(line),
    printError: (line) => consoleLines.push(line),
    exit: (code) => void exits.push(code),
    stdin,
    findRunning: async () => await (options.running ?? false),
    createLogger: (dir) => createFileLogger({ dir: join(dir, LOGS_DIR) }),
    run: (startOptions) => {
      started.push(startOptions);
      const server = run({
        ...startOptions,
        port: options.port ?? 0,
        panelPort: 0,
        listenHost: "127.0.0.1",
        hostName: "equipo-de-prueba",
      });
      servers.push(server);
      options.afterRun?.(stdin);
      return server;
    },
  };
  cleanups.push(async () => {
    stdin.destroy();
    for (const server of servers) {
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  const done = main(options.argv ?? ["--bandeja", "--data-dir", data], deps);
  return { data, stdin, consoleLines, exits, servers, started, stops, done };
}

async function panelUp(tray: ReturnType<typeof bootTray>) {
  await settle(() => tray.servers.length === 1);
  expect(tray.servers).toHaveLength(1);
  const handle = panelOf(tray.servers[0]!)!;
  const url = (await handle.ready)!;
  await settle(() => existsSync(join(tray.data, PANEL_URL_FILE)) && existsSync(join(tray.data, PID_FILE)));
  expect(existsSync(join(tray.data, PID_FILE))).toBe(true);
  return { url, port: Number(new URL(url).port), token: handle.panel.token };
}

function count(text: string, pattern: RegExp): number {
  return text.match(new RegExp(pattern.source, "g"))?.length ?? 0;
}

describe("modo --bandeja: flags y códigos", () => {
  it("--bandeja es su propio modo, sin consola; EXIT_ALREADY_RUNNING es 4", () => {
    expect(runModeOf(["--bandeja", "--data-dir", "C:\\datos"])).toBe("bandeja");
    expect((instance as Record<string, unknown>).EXIT_ALREADY_RUNNING).toBe(4);
    expect((index as Record<string, unknown>).EXIT_ALREADY_RUNNING).toBe(4);
    const quiet = (index as Record<string, unknown>).quietMode as ((mode: string) => boolean) | undefined;
    expect(typeof quiet).toBe("function");
    // Sin consola a la vista: autostart y bandeja (error fatal al log y salida 1).
    expect(["start", "panel", "pair", "autostart", "bandeja"].filter((mode) => quiet?.(mode))).toEqual(["autostart", "bandeja"]);
  });

  it("sin --data-dir: una línea de error, sale con 1 y no crea nada", async () => {
    const app = tempDir();
    const lines: string[] = [];
    const exits: number[] = [];
    const calls: string[] = [];
    await main(["--bandeja"], {
      platform: fakeWindows(),
      appDir: app,
      print: (line) => lines.push(line),
      printError: (line) => lines.push(line),
      exit: (code) => void exits.push(code),
      run: () => void calls.push("run"),
      stdin: new PassThrough(),
      findRunning: async () => (calls.push("findRunning"), false),
      createLogger: (dir) => (calls.push("createLogger"), createFileLogger({ dir: join(dir, LOGS_DIR) })),
    });
    expect(exits).toEqual([1]);
    expect(calls).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("--data-dir");
    expect(lines[0]).not.toMatch(/npm run/);
    expect(readdirSync(app)).toEqual([]);
  });

  it("con otro MiniDeck corriendo: mensaje al log, sale con 4 y no arranca", async () => {
    const tray = bootTray({ running: true });
    await tray.done;
    expect(tray.exits).toEqual([4]);
    expect(tray.started).toEqual([]);
    expect(tray.consoleLines).toEqual([]);
    const text = allLogs(tray.data);
    expect(text).toMatch(/ya está corriendo/);
    expect(text).not.toMatch(/npm run/);
  });

  it("los demás modos con otro MiniDeck siguen saliendo con 0", async () => {
    for (const argv of [[], ["--panel"], ["--pair"], ["--autostart"]]) {
      const exits: number[] = [];
      await main(argv, {
        platform: fakeWindows(),
        appDir: tempDir(),
        print: () => {},
        printError: () => {},
        exit: (code) => void exits.push(code),
        run: () => {},
        findRunning: async () => true,
      });
      expect(exits, argv.join(" ") || "npm start").toEqual([0]);
    }
  });

  it("--solo-local (cualquier modo): el deck escucha en 127.0.0.1; sin él, en todas las interfaces", async () => {
    const data = tempDir();
    const cases: [string[], string | undefined][] = [
      [["--solo-local"], "127.0.0.1"],
      [["--pair", "--solo-local"], "127.0.0.1"],
      [["--autostart", "--solo-local"], "127.0.0.1"],
      [["--bandeja", "--solo-local", "--data-dir", data], "127.0.0.1"],
      [[], undefined],
      [["--bandeja", "--data-dir", data], undefined],
    ];
    for (const [argv, host] of cases) {
      const started: StartOptions[] = [];
      await main(argv, {
        platform: fakeWindows(),
        appDir: tempDir(),
        print: () => {},
        printError: () => {},
        exit: () => {},
        // Espía: no arranca nada (ni en la red ni en 127.0.0.1).
        run: (options) => void started.push(options),
        stdin: new PassThrough(),
        findRunning: async () => false,
      });
      expect(started, argv.join(" ")).toHaveLength(1);
      expect(started[0]!.listenHost, argv.join(" ")).toBe(host);
    }
  });

  it("--bandeja pasa stdin, sin pair ni navegador, y con el exit de main", async () => {
    const data = tempDir();
    const stdin = new PassThrough();
    const exit = (): void => {};
    const started: StartOptions[] = [];
    await main(["--bandeja", "--data-dir", data], {
      platform: fakeWindows(),
      appDir: tempDir(),
      print: () => {},
      printError: () => {},
      exit,
      run: (options) => void started.push(options),
      stdin,
      findRunning: async () => false,
    });
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ dir: data, pair: false, openPanel: false, autostart: false, runtimeFiles: true });
    expect(started[0]!.bandeja).toBe(true);
    expect(started[0]!.stdin).toBe(stdin);
    expect(started[0]!.exit).toBe(exit);
  });
});

describe("modo --bandeja: cierre por stdin", () => {
  it("stdin 'end': cierre ordenado (métricas, servidor), sale con 0 y borra PID y URL", async () => {
    const tray = bootTray();
    await panelUp(tray);
    tray.stdin.end();
    await settle(() => tray.exits.length > 0);
    expect(tray.exits).toEqual([0]);
    expect(tray.stops).toEqual(expect.arrayContaining(["nvidia-smi", "powershell-red"]));
    expect(tray.servers[0]!.listening).toBe(false);
    expect(existsSync(join(tray.data, PID_FILE))).toBe(false);
    expect(existsSync(join(tray.data, PANEL_URL_FILE))).toBe(false);
    expect(allLogs(tray.data)).toMatch(/cierre ordenado/);
  });

  it("stdin 'close' (la bandeja murió de golpe): el mismo cierre, sale con 0", async () => {
    const tray = bootTray();
    await panelUp(tray);
    tray.stdin.destroy();
    await settle(() => tray.exits.length > 0);
    expect(tray.exits).toEqual([0]);
    expect(tray.servers[0]!.listening).toBe(false);
    expect(existsSync(join(tray.data, PID_FILE))).toBe(false);
  });

  it("stdin se cierra dos veces ('end' y después 'close'): un solo cierre", async () => {
    const tray = bootTray();
    await panelUp(tray);
    tray.stdin.end();
    await settle(() => tray.exits.length > 0);
    tray.stdin.destroy();
    await sleep(100);
    expect(tray.exits).toEqual([0]);
    expect(count(allLogs(tray.data), /cierre ordenado/)).toBe(1);
  });

  it("stdin y /api/apagar a la vez: un solo cierre y una sola salida con 0", async () => {
    const tray = bootTray();
    const { port, token } = await panelUp(tray);
    const request = raw(port, { method: "POST", path: `/${token}/api/apagar`, headers: sameOrigin(port), body: "{}" }).catch(() => null);
    tray.stdin.end();
    await request;
    await settle(() => tray.exits.length > 0);
    await sleep(100);
    expect(tray.exits).toEqual([0]);
    expect(count(allLogs(tray.data), /cierre ordenado/)).toBe(1);
  });

  it("/api/apagar solo (en modo bandeja): sale con 0 por el exit de main, sin npm run en el log", async () => {
    const tray = bootTray();
    const { port, token } = await panelUp(tray);
    const res = await raw(port, { method: "POST", path: `/${token}/api/apagar`, headers: sameOrigin(port), body: "{}" });
    expect(JSON.parse(res.body)).toEqual({ ok: true });
    await settle(() => tray.exits.length > 0);
    expect(tray.exits).toEqual([0]);
    const text = allLogs(tray.data);
    expect(text).toMatch(/cierre ordenado/);
    expect(text).not.toMatch(/npm run/);
  });

  it("stdin cerrado mientras se comprueba si hay otro MiniDeck: sale con 0 sin arrancar", async () => {
    let answer!: (value: boolean) => void;
    const tray = bootTray({ running: new Promise<boolean>((resolve) => (answer = resolve)) });
    tray.stdin.end();
    await sleep(50);
    answer(false);
    await tray.done;
    await settle(() => tray.exits.length > 0);
    expect(tray.exits).toEqual([0]);
    expect(tray.started).toEqual([]);
    expect(existsSync(join(tray.data, PID_FILE))).toBe(false);
    expect(existsSync(join(tray.data, PANEL_URL_FILE))).toBe(false);
  });

  it("stdin cerrado antes de que el servidor escuche: sale con 0 sin dejar PID ni URL", async () => {
    const tray = bootTray({ afterRun: (stdin) => stdin.end() });
    await settle(() => tray.exits.length > 0);
    // Lo que el panel o el deck hubieran escrito tarde, también se espera.
    await sleep(300);
    expect(tray.exits).toEqual([0]);
    expect(tray.servers).toHaveLength(1);
    expect(tray.servers[0]!.listening).toBe(false);
    expect(existsSync(join(tray.data, PID_FILE))).toBe(false);
    expect(existsSync(join(tray.data, PANEL_URL_FILE))).toBe(false);
  });
});

describe("modo --bandeja: mensajes", () => {
  it("primer arranque: todo al log (nada a la consola), sin npm run, sin URL ni tokens", async () => {
    const tray = bootTray();
    const { url, port, token } = await panelUp(tray);
    // Un código desde el panel: tampoco llega al log.
    const pair = await raw(port, { method: "POST", path: `/${token}/api/pair`, headers: sameOrigin(port), body: "{}" });
    const code = (JSON.parse(pair.body) as { code: string }).code;
    expect(code).toMatch(/^\d{6}$/);
    tray.stdin.end();
    await settle(() => tray.exits.length > 0);
    expect(tray.exits).toEqual([0]);

    const deckToken = (JSON.parse(readFileSync(join(tray.data, CONFIG_FILE), "utf8")) as { token: string }).token;
    const text = allLogs(tray.data);
    expect(tray.consoleLines).toEqual([]);
    expect(text).toContain("Empareja el iPad desde el ícono de MiniDeck en la bandeja: Emparejar iPad.");
    expect(text).toContain("Panel listo: ábrelo desde el ícono de MiniDeck en la bandeja.");
    expect(text).toMatch(/escuchando/);
    expect(text).not.toMatch(/npm run/);
    expect(text).not.toContain(deckToken);
    expect(text).not.toContain(token);
    expect(text).not.toContain(url);
    expect(text).not.toContain(code);
    expect(text).not.toMatch(/https?:\/\/\S+\//);
  });

  it("puerto del deck ocupado: variante de bandeja, sin npm run, sale con 1", async () => {
    const busy = createServer();
    await new Promise<void>((resolve) => busy.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => busy.close(() => resolve())));
    const tray = bootTray({ port: (busy.address() as AddressInfo).port });
    await settle(() => tray.exits.length > 0);
    expect(tray.exits).toEqual([1]);
    const text = allLogs(tray.data);
    expect(text).toMatch(/ya está en uso/);
    expect(text).toMatch(/bandeja/);
    expect(text).not.toMatch(/npm run/);
    expect(tray.consoleLines).toEqual([]);
  });

  it("si no se puede escribir la URL del panel: aviso sin npm run", async () => {
    // Config ya creada: así el único archivo privado que se intenta es el de la URL.
    const data = tempDir();
    writeFileSync(join(data, CONFIG_FILE), JSON.stringify({ token: randomBytes(32).toString("hex") }));
    const tray = bootTray({
      argv: ["--bandeja", "--data-dir", data],
      platform: {
        writePrivateFile: () => {
          throw Object.assign(new Error("EPERM: sin permiso de prueba"), { code: "EPERM" });
        },
      },
    });
    await settle(() => tray.servers.length === 1);
    expect(tray.servers).toHaveLength(1);
    await panelOf(tray.servers[0]!)!.ready;
    await sleep(50);
    const text = allLogs(data);
    expect(text).toContain(PANEL_URL_FILE);
    expect(text).not.toMatch(/npm run/);
    expect(existsSync(join(data, PANEL_URL_FILE))).toBe(false);
  });

  it("config con otro puerto: una línea de aviso del firewall; con 47800, ninguna", async () => {
    const warning = "La regla del firewall del instalador es para el puerto 47800; con otro puerto el iPad no conectará.";
    for (const [configPort, expected] of [[47999, 1], [47800, 0]] as const) {
      const data = tempDir();
      writeFileSync(join(data, CONFIG_FILE), JSON.stringify({ token: randomBytes(32).toString("hex"), port: configPort }));
      const tray = bootTray({ argv: ["--bandeja", "--data-dir", data] });
      await settle(() => tray.servers.length === 1);
      await panelOf(tray.servers[0]!)?.ready;
      await sleep(20);
      expect(count(allLogs(data), new RegExp(warning.replace(/[.;]/g, "\\$&"))), String(configPort)).toBe(expected);
    }
  });
});

// Revisión adversarial: orden de eventos, cierres dobles, errores a mitad y entradas hostiles.
describe("modo --bandeja: casos de borde", () => {
  it("stdin falla (pipe roto): mismo cierre ordenado con 0, sin error sin atrapar", async () => {
    const tray = bootTray();
    await panelUp(tray);
    tray.stdin.destroy(Object.assign(new Error("pipe roto de prueba"), { code: "EPIPE" }));
    await settle(() => tray.exits.length > 0);
    expect(tray.exits).toEqual([0]);
    expect(tray.servers[0]!.listening).toBe(false);
    // Un error que llega después de detenerse tampoco tumba el proceso.
    expect(() => tray.stdin.emit("error", new Error("tarde"))).not.toThrow();
  });

  it("lo que la bandeja escriba por stdin se descarta y no detiene nada", async () => {
    const tray = bootTray();
    await panelUp(tray);
    for (let i = 0; i < 200; i++) tray.stdin.write(`${"x".repeat(1000)}\n{"type":"stop"}\nsalir\n`);
    await sleep(100);
    expect(tray.exits).toEqual([]);
    expect(tray.servers[0]!.listening).toBe(true);
    expect(allLogs(tray.data)).not.toMatch(/cierre ordenado/);
  });

  it("/api/apagar primero y stdin después: un solo cierre", async () => {
    const tray = bootTray();
    const { port, token } = await panelUp(tray);
    await raw(port, { method: "POST", path: `/${token}/api/apagar`, headers: sameOrigin(port), body: "{}" });
    await settle(() => tray.exits.length > 0);
    tray.stdin.end();
    await sleep(100);
    expect(tray.exits).toEqual([0]);
    expect(count(allLogs(tray.data), /cierre ordenado/)).toBe(1);
  });

  it("start(): si el cierre tarda (el servidor sigue arriba), stdin después de /api/apagar no repite el cierre", async () => {
    // Sin run(): el onShutdown espía no cierra nada, así stdin sigue mirado
    // cuando llega su fin. Solo la guarda de start() evita el segundo cierre.
    const stdin = new PassThrough();
    const lines: string[] = [];
    let shutdowns = 0;
    const stops: string[] = [];
    const server = index.start({
      dir: tempDir(),
      appDir: APP_DIR,
      platform: fakeWindows(stops),
      print: (line) => lines.push(line),
      printError: (line) => lines.push(line),
      port: 0,
      listenHost: "127.0.0.1",
      panelPort: 0,
      exit: () => {},
      bandeja: true,
      stdin,
      onShutdown: () => void shutdowns++,
    });
    cleanups.push(() => new Promise<void>((resolve) => (server.listening ? server.close(() => resolve()) : resolve())));
    const url = (await panelOf(server)!.ready)!;
    const port = Number(new URL(url).port);
    const token = panelOf(server)!.panel.token;
    const res = await raw(port, { method: "POST", path: `/${token}/api/apagar`, headers: sameOrigin(port), body: "{}" });
    expect(JSON.parse(res.body)).toEqual({ ok: true });
    await settle(() => shutdowns > 0);
    expect(shutdowns).toBe(1);
    stdin.end();
    await sleep(100);
    expect(server.listening).toBe(true);
    expect(shutdowns).toBe(1);
    expect(lines.filter((line) => /cierre ordenado/.test(line))).toHaveLength(1);
  });

  it("start() escucha de verdad en listenHost (127.0.0.1) y, sin él, pide todas las interfaces", async () => {
    // listen espía: solo deja abrir de verdad en 127.0.0.1; cualquier otro host
    // se anota y NO se abre (nunca se escucha en la red).
    const original = NetServer.prototype.listen;
    const calls: { server: unknown; host: unknown }[] = [];
    vi.spyOn(NetServer.prototype, "listen").mockImplementation(function (this: NetServer, ...args: unknown[]) {
      calls.push({ server: this, host: args[1] });
      if (args[1] === "127.0.0.1") return (original as (...a: unknown[]) => NetServer).apply(this, args);
      return this;
    } as never);
    const boot = (listenHost?: string) => {
      const server = index.start({
        dir: tempDir(),
        appDir: APP_DIR,
        platform: fakeWindows(),
        print: () => {},
        printError: () => {},
        port: 0,
        panelPort: 0,
        ...(listenHost ? { listenHost } : {}),
        exit: () => {},
      });
      cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
      return server;
    };
    const local = boot("127.0.0.1");
    await settle(() => local.listening);
    expect(calls.filter((c) => c.server === local).map((c) => c.host)).toEqual(["127.0.0.1"]);
    expect(local.listening).toBe(true);
    expect((local.address() as AddressInfo).address).toBe("127.0.0.1");
    const all = boot();
    expect(calls.filter((c) => c.server === all).map((c) => c.host)).toEqual(["0.0.0.0"]);
    expect(all.listening).toBe(false);
  });

  it("otro MiniDeck corriendo y stdin cerrado mientras se comprobaba: solo 4 (nunca además 0)", async () => {
    let answer!: (value: boolean) => void;
    const tray = bootTray({ running: new Promise<boolean>((resolve) => (answer = resolve)) });
    tray.stdin.end();
    await sleep(50);
    answer(true);
    await tray.done;
    await sleep(50);
    expect(tray.exits).toEqual([4]);
    expect(tray.started).toEqual([]);
  });

  it("la comprobación falla y stdin ya se cerró: sale con 0 sin arrancar", async () => {
    let fail!: (err: Error) => void;
    const tray = bootTray({ running: new Promise<boolean>((_resolve, reject) => (fail = reject)) });
    tray.stdin.destroy();
    await sleep(50);
    fail(new Error("falla de prueba"));
    await tray.done;
    expect(tray.exits).toEqual([0]);
    expect(tray.started).toEqual([]);
  });

  it("--data-dir sin ruta: error, sale con 1 y no crea nada", async () => {
    const app = tempDir();
    const exits: number[] = [];
    const lines: string[] = [];
    await main(["--bandeja", "--data-dir"], {
      platform: fakeWindows(),
      appDir: app,
      print: (line) => lines.push(line),
      printError: (line) => lines.push(line),
      exit: (code) => void exits.push(code),
      run: () => {
        throw new Error("no debía arrancar");
      },
      stdin: new PassThrough(),
      findRunning: async () => false,
    });
    expect(exits).toEqual([1]);
    expect(lines.join("\n")).toContain("--data-dir");
    expect(readdirSync(app)).toEqual([]);
  });

  it("--bandeja gana a --autostart si vienen los dos (nunca mensajes de npm)", () => {
    expect(runModeOf(["--autostart", "--bandeja"])).toBe("bandeja");
    expect(runModeOf(["--bandeja", "--pair", "--panel"])).toBe("bandeja");
  });
});

describe("panel: #emparejar", () => {
  const decide = (model as Record<string, unknown>).panelHashAction as ((hash: unknown) => string | null) | undefined;

  it("model.js decide 'emparejar' solo con el fragmento exacto #emparejar", () => {
    expect(typeof decide).toBe("function");
    expect(decide?.("#emparejar")).toBe("emparejar");
    for (const other of ["", "#", "emparejar", "#Emparejar", "#EMPAREJAR", "#emparejar ", " #emparejar", "#emparejar/",
      "#emparejar?x=1", "#emparejar&", "#emparejarx", "##emparejar", "#%65mparejar", "#pair", null, undefined, 42]) {
      expect(decide?.(other), String(other)).toBeNull();
    }
  });

  it("panel.js solo llama a model.js con location.hash y limpia el fragmento con history.replaceState", () => {
    const source = readFileSync(join(APP_DIR, "src", "panel", "public", "panel.js"), "utf8");
    expect(source).toMatch(/panelHashAction\(\s*location\.hash\s*\)/);
    expect(source).toMatch(/history\.replaceState\(/);
    // La decisión no se repite en panel.js.
    expect(source).not.toContain('"#emparejar"');
  });
});

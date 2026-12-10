// Una sola instancia: si ya hay un MiniDeck (archivo de PID vivo o puerto
// ocupado), npm start / panel / pair lo dicen y salen sin arrancar nada.
// PID y reloj falsos; el puerto ocupado es un servidor de la prueba en 127.0.0.1.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_FILE, PID_FILE } from "../src/data-files.ts";
import { main } from "../src/index.ts";
import type { StartOptions } from "../src/index.ts";
import { configuredPort, defaultProbeDeps, probeLocalPort, runModeOf, runningInstance, runningMessage } from "../src/instance.ts";
import type { ProbeDeps } from "../src/instance.ts";
import { isFresh, readPidRecord, removePidFile, writePidFile } from "../src/runtime-files.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-inst-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const HOUR = 3_600_000;
const NOW = 1_000 * HOUR;
/** Hora de inicio del proceso anotada en el registro (formato nuevo, C8). */
const PROCESS_START = NOW - HOUR - 700;

/**
 * Reloj fijo: el equipo arrancó hace 2 h. La consulta de procesos falsa dice
 * que el PID es node.exe y arrancó a PROCESS_START (confirmado si el registro lo anota).
 */
function probe(overrides: Partial<ProbeDeps> = {}): ProbeDeps & { probed: number[] } {
  const probed: number[] = [];
  return {
    now: () => NOW,
    uptimeMs: () => 2 * HOUR,
    isAlive: () => true,
    nodeStartMs: () => PROCESS_START,
    probePort: async (port) => (probed.push(port), false),
    selfPid: 1,
    ...overrides,
    probed,
  };
}

describe("archivo de PID", () => {
  it("se escribe, se lee y solo lo borra su dueño", () => {
    const dir = tempDir();
    writePidFile(dir, { pid: 4242, startedAt: NOW - HOUR, autostart: true });
    expect(readPidRecord(dir)).toEqual({ pid: 4242, startedAt: NOW - HOUR, autostart: true });
    removePidFile(dir, 999);
    expect(readPidRecord(dir)).not.toBeNull();
    removePidFile(dir, 4242);
    expect(readPidRecord(dir)).toBeNull();
  });

  it("basura, campos raros o PID no entero: como si no existiera", () => {
    const dir = tempDir();
    for (const text of ["no es json", "[]", '{"pid":"4242","startedAt":1,"autostart":false}', '{"pid":-3,"startedAt":1,"autostart":false}',
      '{"pid":1.5,"startedAt":1,"autostart":false}', '{"pid":7,"startedAt":"ayer","autostart":false}', '{"pid":7,"startedAt":1}']) {
      writeFileSync(join(dir, PID_FILE), text);
      expect(readPidRecord(dir), text).toBeNull();
    }
  });

  it("fresco solo si es posterior al arranque del equipo", () => {
    const boot = NOW - 2 * HOUR;
    expect(isFresh({ pid: 7, startedAt: boot + 1000, autostart: false }, NOW, 2 * HOUR)).toBe(true);
    // De antes de reiniciar el PC: el PID puede ser hoy de cualquier otro proceso.
    expect(isFresh({ pid: 7, startedAt: boot - 1000, autostart: false }, NOW, 2 * HOUR)).toBe(false);
  });
});

describe("runningInstance", () => {
  it("PID fresco y vivo: 'pid', sin mirar el puerto", async () => {
    const dir = tempDir();
    writePidFile(dir, { pid: 4242, startedAt: NOW - HOUR, autostart: true, processStart: PROCESS_START });
    const deps = probe();
    expect(await runningInstance(dir, deps)).toBe("pid");
    expect(deps.probed).toEqual([]);
  });

  it("PID muerto, de otro arranque del equipo o el propio: se ignora y se mira el puerto", async () => {
    const dir = tempDir();
    const cases: [number, number, boolean][] = [
      [4242, NOW - HOUR, false], // muerto
      [4242, NOW - 3 * HOUR, true], // anterior al arranque del equipo
      [1, NOW - HOUR, true], // es este mismo proceso
    ];
    for (const [pid, startedAt, alive] of cases) {
      writePidFile(dir, { pid, startedAt, autostart: false });
      const deps = probe({ isAlive: () => alive });
      expect(await runningInstance(dir, deps)).toBeNull();
      expect(deps.probed).toEqual([47800]);
    }
  });

  it("puerto ocupado: 'port' (el de la config si hay)", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ token: "c".repeat(64), port: 47999 }));
    const deps = probe({ probePort: async () => true });
    expect(await runningInstance(dir, deps)).toBe("port");
    expect(configuredPort(dir)).toBe(47999);
  });

  it("sin config o con config rota: 47800", () => {
    const dir = tempDir();
    expect(configuredPort(dir)).toBe(47800);
    writeFileSync(join(dir, CONFIG_FILE), "{ rota");
    expect(configuredPort(dir)).toBe(47800);
  });

  it("probeLocalPort: true con algo escuchando en 127.0.0.1, false si no", async () => {
    const server = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    expect(await probeLocalPort(port)).toBe(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await probeLocalPort(port)).toBe(false);
  });
});

describe("mensajes", () => {
  it("cada modo dice qué hacer, sin rutas", () => {
    expect(runModeOf([])).toBe("start");
    expect(runModeOf(["--panel"])).toBe("panel");
    expect(runModeOf(["--pair"])).toBe("pair");
    expect(runModeOf(["--autostart"])).toBe("autostart");
    for (const mode of ["start", "panel", "pair", "autostart"] as const) {
      const text = runningMessage(mode);
      expect(text, mode).toMatch(/ya está corriendo/);
      expect(text, mode).not.toMatch(/[\\/]/);
    }
    expect(runningMessage("start")).toMatch(/npm run abrir-panel/);
    expect(runningMessage("start")).toMatch(/npm run autostart:stop/);
    expect(runningMessage("panel")).toMatch(/npm run abrir-panel/);
    expect(runningMessage("pair")).toMatch(/Emparejar/);
    expect(runningMessage("pair")).toMatch(/npm run autostart:stop/);
  });
});

function fakeWindows() {
  return createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    env: {},
    runSync: () => ({ status: 0 }),
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
  });
}

describe("main con otra instancia viva", () => {
  for (const [argv, mode] of [[[], "start"], [["--panel"], "panel"], [["--pair"], "pair"]] as const) {
    it(`npm ${mode === "start" ? "start" : `run ${mode}`}: mensaje claro, sale con 0 y no arranca`, async () => {
      const app = tempDir();
      const out: string[] = [];
      const err: string[] = [];
      const exits: number[] = [];
      const started: StartOptions[] = [];
      const asked: string[] = [];
      await main([...argv], {
        platform: fakeWindows(),
        appDir: app,
        print: (line) => out.push(line),
        printError: (line) => err.push(line),
        exit: (code) => void exits.push(code),
        run: (options) => void started.push(options),
        findRunning: async (dir) => (asked.push(dir), true),
      });
      expect(asked).toEqual([app]);
      expect(started).toEqual([]);
      expect(exits).toEqual([0]);
      expect([...out, ...err].join("\n")).toBe(runningMessage(mode));
    });
  }

  it("sin otra instancia: arranca con los archivos de ejecución", async () => {
    const app = tempDir();
    const started: StartOptions[] = [];
    const exits: number[] = [];
    await main(["--panel"], {
      platform: fakeWindows(),
      appDir: app,
      print: () => {},
      printError: () => {},
      exit: (code) => void exits.push(code),
      run: (options) => void started.push(options),
      findRunning: async () => false,
    });
    expect(exits).toEqual([]);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ dir: app, openPanel: true, runtimeFiles: true, autostart: false });
  });

  it("--autostart: sin pair, sin abrir navegador ni stdin, en modo autostart", async () => {
    const app = tempDir();
    const started: StartOptions[] = [];
    await main(["--autostart"], {
      platform: fakeWindows(),
      appDir: app,
      print: () => {},
      printError: () => {},
      exit: () => {},
      run: (options) => void started.push(options),
      findRunning: async () => false,
      stdin: process.stdin,
    });
    expect(started[0]).toMatchObject({ autostart: true, pair: false, openPanel: false, stdin: undefined });
  });

  it("si la comprobación falla, arranca igual (el puerto ocupado lo frena después)", async () => {
    const app = tempDir();
    const started: StartOptions[] = [];
    await main([], {
      platform: fakeWindows(),
      appDir: app,
      print: () => {},
      printError: () => {},
      exit: () => {},
      run: (options) => void started.push(options),
      findRunning: async () => {
        throw new Error("falla de prueba");
      },
    });
    expect(started).toHaveLength(1);
  });

  it("el PID que escribe start() lo ve la siguiente comprobación", async () => {
    // Ida y vuelta real entre writePidFile y runningInstance.
    const dir = tempDir();
    writePidFile(dir, { pid: 4242, startedAt: NOW - 60_000, autostart: false, processStart: PROCESS_START });
    expect(JSON.parse(readFileSync(join(dir, PID_FILE), "utf8"))).toEqual({
      pid: 4242,
      startedAt: NOW - 60_000,
      autostart: false,
      processStart: PROCESS_START,
    });
    expect(await runningInstance(dir, probe())).toBe("pid");
  });
});

// C8 (plan, sección 11): un PID solo cuenta como MiniDeck corriendo si está
// CONFIRMADO (node.exe y hora de inicio a ±2000 ms de la anotada). Si no, decide
// solo el puerto. Consulta de procesos falsa: nada real.
describe("C8: PID no confirmado = no cuenta como corriendo; decide el puerto", () => {
  function recordWithStart(dir: string, processStart?: number): void {
    writePidFile(dir, { pid: 4242, startedAt: NOW - HOUR, autostart: false, ...(processStart === undefined ? {} : { processStart }) });
  }

  it("readPidRecord: formato nuevo con la hora de inicio; el viejo se sigue leyendo sin ella", () => {
    const dir = tempDir();
    recordWithStart(dir, PROCESS_START);
    expect(readPidRecord(dir)).toEqual({ pid: 4242, startedAt: NOW - HOUR, autostart: false, processStart: PROCESS_START });
    writeFileSync(join(dir, PID_FILE), JSON.stringify({ pid: 4242, startedAt: NOW - HOUR, autostart: false }));
    const old = readPidRecord(dir);
    expect(old).toEqual({ pid: 4242, startedAt: NOW - HOUR, autostart: false });
    expect(old).not.toHaveProperty("processStart");
    // Una hora rota no se inventa: queda como registro viejo (no confirmado).
    for (const bad of ['"ayer"', "null", "1.5e400", "-1"]) {
      writeFileSync(join(dir, PID_FILE), `{"pid":4242,"startedAt":${NOW - HOUR},"autostart":false,"processStart":${bad}}`);
      expect(readPidRecord(dir), bad).toEqual({ pid: 4242, startedAt: NOW - HOUR, autostart: false });
    }
  });

  it("PID reutilizado por otro node.exe que arrancó después, puerto libre: no corre", async () => {
    const dir = tempDir();
    recordWithStart(dir, PROCESS_START);
    const deps = probe({ nodeStartMs: () => PROCESS_START + 60_000 });
    expect(await runningInstance(dir, deps)).toBeNull();
    expect(deps.probed).toEqual([47800]);
  });

  it("PID reutilizado y puerto ocupado: 'port' (decide el puerto, no el PID)", async () => {
    const dir = tempDir();
    recordWithStart(dir, PROCESS_START);
    const deps = probe({ nodeStartMs: () => PROCESS_START + 60_000 });
    deps.probePort = async (port) => (deps.probed.push(port), true);
    expect(await runningInstance(dir, deps)).toBe("port");
    expect(deps.probed).toEqual([47800]);
  });

  it("PID de otro programa (la consulta no lo da como node.exe): decide el puerto", async () => {
    const dir = tempDir();
    recordWithStart(dir, PROCESS_START);
    const deps = probe({ nodeStartMs: () => null });
    expect(await runningInstance(dir, deps)).toBeNull();
    expect(deps.probed).toEqual([47800]);
  });

  it("registro viejo sin hora, PID vivo: no confirmado, decide el puerto", async () => {
    const dir = tempDir();
    recordWithStart(dir);
    const deps = probe();
    expect(await runningInstance(dir, deps)).toBeNull();
    expect(deps.probed).toEqual([47800]);
  });

  it("la consulta de procesos falla (lanza) o no existe en el sistema: no confirmado", async () => {
    const dir = tempDir();
    recordWithStart(dir, PROCESS_START);
    const throwing = probe({
      nodeStartMs: () => {
        throw new Error("consulta falsa que falla");
      },
    });
    expect(await runningInstance(dir, throwing)).toBeNull();
    expect(throwing.probed).toEqual([47800]);
    const without = probe();
    delete without.nodeStartMs;
    expect(await runningInstance(dir, without)).toBeNull();
    expect(without.probed).toEqual([47800]);
  });

  it("tolerancia: ±2000 ms confirma; ±2001 no", async () => {
    const dir = tempDir();
    recordWithStart(dir, PROCESS_START);
    for (const delta of [2_000, -2_000, 0]) {
      const deps = probe({ nodeStartMs: () => PROCESS_START + delta });
      expect(await runningInstance(dir, deps), String(delta)).toBe("pid");
    }
    for (const delta of [2_001, -2_001]) {
      const deps = probe({ nodeStartMs: () => PROCESS_START + delta });
      expect(await runningInstance(dir, deps), String(delta)).toBeNull();
      expect(deps.probed, String(delta)).toEqual([47800]);
    }
  });

  it("la consulta se hace sobre el PID anotado", async () => {
    const dir = tempDir();
    recordWithStart(dir, PROCESS_START);
    const asked: number[] = [];
    const deps = probe({ nodeStartMs: (pid) => (asked.push(pid), PROCESS_START) });
    expect(await runningInstance(dir, deps)).toBe("pid");
    expect(asked).toEqual([4242]);
  });

  it("PID no confirmado con el puerto ocupado: 'port' y el registro no se borra", async () => {
    const dir = tempDir();
    recordWithStart(dir, PROCESS_START);
    const deps = probe({ nodeStartMs: () => PROCESS_START + 60_000, probePort: async () => true });
    expect(await runningInstance(dir, deps)).toBe("port");
    expect(readPidRecord(dir)).not.toBeNull();
  });

  it("defaultProbeDeps usa la consulta de procesos del sistema (Platform.nodeProcessStart)", () => {
    const asked: number[] = [];
    const platform = { ...createWindowsPlatform({ env: {}, runSync: () => ({ status: 0 }) }), nodeProcessStart: (pid: number) => (asked.push(pid), 123) };
    const deps = defaultProbeDeps(platform);
    expect(deps.nodeStartMs?.(4242)).toBe(123);
    expect(asked).toEqual([4242]);
  });
});

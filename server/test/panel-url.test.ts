// Panel sin consola: la URL del panel (con su token) vive en un archivo de la
// carpeta de datos, privado (icacls falso), y npm run abrir-panel la abre sin
// mostrarla. Navegador falso: nunca se abre nada de verdad.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cli } from "../src/autostart.ts";
import type { CliDeps } from "../src/autostart.ts";
import { PANEL_URL_FILE, PANEL_URL_TMP_FILE, PID_FILE } from "../src/data-files.ts";
import { panelOf, start } from "../src/index.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { readPanelUrl, readPidRecord, removePanelUrl, validPanelUrl, writePanelUrl, writePidFile } from "../src/runtime-files.ts";
import { until } from "./helpers.ts";

const APP_DIR = join(import.meta.dirname, "..");
const TOKEN = "Abc_-123".repeat(5) + "xyz";
const URL_OK = `http://127.0.0.1:47801/${TOKEN}/`;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-url-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** installed: lo que contesta schtasks /Query /TN MiniDeck (falso: nada real). */
function fakeWindows(installed = true) {
  const runs: string[][] = [];
  const platform = createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    env: {},
    runSync: (_command, args) => {
      runs.push(args);
      if (args[0] === "/Query") return { status: installed ? 0 : 1 };
      return { status: 0 };
    },
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
  });
  return { platform, runs };
}

describe("validPanelUrl", () => {
  it("solo http://127.0.0.1:<puerto>/<token de 43>/", () => {
    expect(validPanelUrl(URL_OK)).toBe(URL_OK);
    for (const bad of [
      `https://127.0.0.1:47801/${TOKEN}/`,
      `http://localhost:47801/${TOKEN}/`,
      `http://127.0.0.2:47801/${TOKEN}/`,
      `http://127.0.0.1:47801/${TOKEN}`,
      `http://127.0.0.1:47801/${TOKEN}/api/apagar`,
      `http://127.0.0.1:47801/${TOKEN.slice(1)}/`,
      `http://127.0.0.1:0/${TOKEN}/`,
      `http://127.0.0.1:70000/${TOKEN}/`,
      `http://evil.example/${TOKEN}/`,
      `file:///C:/Windows/System32/calc.exe`,
      `${URL_OK} --algo`,
      ` ${URL_OK}`,
      "",
    ]) {
      expect(validPanelUrl(bad), bad).toBeNull();
    }
  });
});

describe("archivo de la URL", () => {
  it("se escribe privado (icacls sobre el temporal) y se renombra; sin temporal suelto", () => {
    const dir = tempDir();
    const { platform, runs } = fakeWindows();
    writePanelUrl(dir, URL_OK, platform, () => {});
    expect(JSON.parse(readFileSync(join(dir, PANEL_URL_FILE), "utf8"))).toEqual({ url: URL_OK });
    expect(existsSync(join(dir, PANEL_URL_TMP_FILE))).toBe(false);
    expect(runs).toEqual([
      [join(dir, PANEL_URL_TMP_FILE), "/grant:r", "EQUIPO-DE-PRUEBA\\usuario-de-prueba:F"],
      [join(dir, PANEL_URL_TMP_FILE), "/inheritance:r"],
    ]);
    // Reemplaza a uno anterior (y a un temporal viejo).
    writeFileSync(join(dir, PANEL_URL_TMP_FILE), "viejo");
    const other = `http://127.0.0.1:47802/${TOKEN}/`;
    writePanelUrl(dir, other, platform, () => {});
    expect(readPanelUrl(dir)).toBe(other);
  });

  it("readPanelUrl: null si falta, si no es JSON o si la URL no pasa la validación", () => {
    const dir = tempDir();
    expect(readPanelUrl(dir)).toBeNull();
    writeFileSync(join(dir, PANEL_URL_FILE), "basura");
    expect(readPanelUrl(dir)).toBeNull();
    writeFileSync(join(dir, PANEL_URL_FILE), JSON.stringify({ url: "http://evil.example/x/" }));
    expect(readPanelUrl(dir)).toBeNull();
  });

  it("removePanelUrl con URL: solo borra si es la misma (no la de otro arranque)", () => {
    const dir = tempDir();
    const { platform } = fakeWindows();
    writePanelUrl(dir, URL_OK, platform, () => {});
    removePanelUrl(dir, `http://127.0.0.1:47802/${TOKEN}/`);
    expect(readPanelUrl(dir)).toBe(URL_OK);
    removePanelUrl(dir, URL_OK);
    expect(existsSync(join(dir, PANEL_URL_FILE))).toBe(false);
  });
});

describe("start() con runtimeFiles", () => {
  it("escribe PID y URL al arrancar y los borra al cerrar", async () => {
    const dir = tempDir();
    const server: Server = start({
      dir,
      appDir: APP_DIR,
      platform: fakeWindows().platform,
      print: () => {},
      printError: () => {},
      runtimeFiles: true,
      port: 0,
      listenHost: "127.0.0.1",
      panelPort: 0,
      exit: () => {},
    });
    const url = await panelOf(server)!.ready;
    await until(() => existsSync(join(dir, PANEL_URL_FILE)) && existsSync(join(dir, PID_FILE)));
    expect(readPanelUrl(dir)).toBe(url);
    expect(readPidRecord(dir)).toMatchObject({ pid: process.pid, autostart: false });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(existsSync(join(dir, PANEL_URL_FILE))).toBe(false);
    expect(existsSync(join(dir, PID_FILE))).toBe(false);
  });

  it("C8: el registro del PID anota la hora de inicio del propio proceso (ms, ±2000 de la que da el sistema)", async () => {
    const dir = tempDir();
    const server: Server = start({
      dir,
      appDir: APP_DIR,
      platform: fakeWindows().platform,
      print: () => {},
      printError: () => {},
      runtimeFiles: true,
      port: 0,
      listenHost: "127.0.0.1",
      panelPort: 0,
      exit: () => {},
    });
    cleanups.push(() => new Promise<void>((resolve) => (server.listening ? server.close(() => resolve()) : resolve())));
    await panelOf(server)!.ready;
    await until(() => existsSync(join(dir, PID_FILE)));
    const processStart = readPidRecord(dir)?.processStart;
    expect(typeof processStart).toBe("number");
    // La hora de arranque de ESTE proceso, no la de ahora (start() corre mucho después).
    expect(Math.abs(processStart! - (Date.now() - process.uptime() * 1000))).toBeLessThanOrEqual(2_000);
    expect(Number.isInteger(processStart)).toBe(true);
  });

  it("cerrado antes de que el panel termine de arrancar: no queda ni PID ni URL", async () => {
    const dir = tempDir();
    const server: Server = start({
      dir,
      appDir: APP_DIR,
      platform: fakeWindows().platform,
      print: () => {},
      printError: () => {},
      runtimeFiles: true,
      port: 0,
      listenHost: "127.0.0.1",
      panelPort: 0,
      exit: () => {},
    });
    const closed = new Promise<void>((resolve) => server.once("close", () => resolve()));
    server.close();
    await closed;
    // ready puede no resolver nunca (el panel se cerró antes de escuchar): se espera un rato.
    await Promise.race([panelOf(server)!.ready, new Promise((resolve) => setTimeout(resolve, 200))]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(existsSync(join(dir, PANEL_URL_FILE))).toBe(false);
    expect(existsSync(join(dir, PID_FILE))).toBe(false);
  });

  it("sin runtimeFiles (las demás pruebas, start() suelto): no escribe nada de eso", async () => {
    const dir = tempDir();
    const server: Server = start({
      dir,
      appDir: APP_DIR,
      platform: fakeWindows().platform,
      print: () => {},
      printError: () => {},
      port: 0,
      listenHost: "127.0.0.1",
      panelPort: 0,
      exit: () => {},
    });
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    await panelOf(server)!.ready;
    expect(existsSync(join(dir, PANEL_URL_FILE))).toBe(false);
    expect(existsSync(join(dir, PID_FILE))).toBe(false);
  });

  it("modo --autostart: la URL no se imprime, se avisa de npm run abrir-panel", async () => {
    const dir = tempDir();
    const lines: string[] = [];
    const server: Server = start({
      dir,
      appDir: APP_DIR,
      platform: fakeWindows().platform,
      print: (line) => lines.push(line),
      printError: (line) => lines.push(line),
      autostart: true,
      runtimeFiles: true,
      port: 0,
      listenHost: "127.0.0.1",
      panelPort: 0,
      exit: () => {},
    });
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const url = (await panelOf(server)!.ready)!;
    await until(() => existsSync(join(dir, PID_FILE)));
    expect(lines.join("\n")).not.toContain(url);
    expect(lines.join("\n")).toMatch(/npm run abrir-panel/);
    expect(readPidRecord(dir)).toMatchObject({ autostart: true });
  });
});

const HOUR = 3_600_000;

function openDeps(dir: string, alive = true, installed = true): CliDeps & { out: string[]; err: string[]; opened: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const opened: string[] = [];
  return {
    dir,
    appDir: APP_DIR,
    platform: fakeWindows(installed).platform,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    probe: { now: () => 10 * HOUR, uptimeMs: () => 5 * HOUR, isAlive: () => alive, probePort: async () => false, selfPid: 1 },
    requestShutdown: async () => false,
    open: (url) => void opened.push(url),
    sleep: async () => {},
    nodePath: "C:\\node\\node.exe",
    out,
    err,
    opened,
  };
}

describe("npm run abrir-panel", () => {
  it("con MiniDeck corriendo: abre la URL sin mostrarla", async () => {
    const dir = tempDir();
    writePidFile(dir, { pid: 4242, startedAt: 9 * HOUR, autostart: true });
    writePanelUrl(dir, URL_OK, fakeWindows().platform, () => {});
    const deps = openDeps(dir);
    expect(await cli("abrir-panel", deps)).toBe(0);
    expect(deps.opened).toEqual([URL_OK]);
    expect([...deps.out, ...deps.err].join("\n")).not.toContain(TOKEN);
  });

  it("sin MiniDeck corriendo (PID muerto o viejo): lo dice y no abre nada", async () => {
    const dir = tempDir();
    writePanelUrl(dir, URL_OK, fakeWindows().platform, () => {});
    writePidFile(dir, { pid: 4242, startedAt: 9 * HOUR, autostart: true });
    const dead = openDeps(dir, false);
    expect(await cli("abrir-panel", dead)).toBe(1);
    expect(dead.opened).toEqual([]);
    expect(dead.err.join("\n")).toMatch(/no está corriendo/);

    writePidFile(dir, { pid: 4242, startedAt: 1 * HOUR, autostart: true });
    const stale = openDeps(dir, true);
    expect(await cli("abrir-panel", stale)).toBe(1);
    expect(stale.opened).toEqual([]);
  });

  it("sin MiniDeck corriendo y con la tarea instalada: dice cómo arrancar la tarea, no npm start", async () => {
    const dir = tempDir();
    const deps = openDeps(dir, false, true);
    expect(await cli("abrir-panel", deps)).toBe(1);
    const text = deps.err.join("\n");
    expect(text).toContain("Arráncalo con: schtasks /Run /TN MiniDeck");
    expect(text).not.toContain("npm start");
  });

  it("sin MiniDeck corriendo y sin la tarea: dice npm start", async () => {
    const dir = tempDir();
    const deps = openDeps(dir, false, false);
    expect(await cli("abrir-panel", deps)).toBe(1);
    const text = deps.err.join("\n");
    expect(text).toContain("Arráncalo con: npm start");
    expect(text).not.toContain("schtasks");
  });

  it("corriendo pero sin URL válida (panel apagado o archivo tocado): no abre nada", async () => {
    const dir = tempDir();
    writePidFile(dir, { pid: 4242, startedAt: 9 * HOUR, autostart: true });
    writeFileSync(join(dir, PANEL_URL_FILE), JSON.stringify({ url: "file:///C:/Windows/System32/calc.exe" }));
    const deps = openDeps(dir);
    expect(await cli("abrir-panel", deps)).toBe(1);
    expect(deps.opened).toEqual([]);
    expect(deps.err.join("\n")).toMatch(/panel/);
    expect(deps.err.join("\n")).not.toContain("calc");
  });
});

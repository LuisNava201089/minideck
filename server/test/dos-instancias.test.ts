// Repo e instalado conviviendo: aviso de dos configs (modo repo) y mensaje de
// puerto ocupado. Carpetas temporales, APPDATA falso, icacls falso y puertos
// ocupados por un servidor de la propia prueba en 127.0.0.1.
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUTTONS_EXAMPLE_FILE } from "../src/buttons.ts";
import { CONFIG_FILE } from "../src/data-files.ts";
import { otherInstallNotice, panelOf, start } from "../src/index.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";

const EXAMPLE = join(import.meta.dirname, "..", BUTTONS_EXAMPLE_FILE);

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-dos-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeWindows(env: Record<string, string | undefined> = {}) {
  const runs: string[][] = [];
  const platform = createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    env,
    runSync: (_command, args) => {
      runs.push(args);
      return { status: 0 };
    },
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
    spawnPicker: () => {
      throw new Error("las pruebas no abren diálogos");
    },
  });
  return { platform, runs };
}

describe("aviso de dos configs (modo repo)", () => {
  it("con config en la carpeta del instalado: una línea, sin ruta ni contenido, sin tocar nada", () => {
    const appData = tempDir();
    const installed = join(appData, "MiniDeck");
    mkdirSync(installed);
    const file = join(installed, CONFIG_FILE);
    writeFileSync(file, JSON.stringify({ token: "b".repeat(64), port: 47800 }));
    const before = { bytes: readFileSync(file), mtime: statSync(file).mtimeMs, dirMtime: statSync(installed).mtimeMs };
    const { platform, runs } = fakeWindows({ APPDATA: appData });

    const notice = otherInstallNotice(platform);
    expect(notice).not.toBeNull();
    expect(notice!.split("\n")).toHaveLength(1);
    expect(notice).toMatch(/instalación/);
    expect(notice).toMatch(/no se aplican/);
    expect(notice).not.toContain(appData);
    expect(notice).not.toContain("bbbb");
    expect(runs).toEqual([]);
    expect(readFileSync(file).equals(before.bytes)).toBe(true);
    expect(statSync(file).mtimeMs).toBe(before.mtime);
    expect(statSync(installed).mtimeMs).toBe(before.dirMtime);
  });

  it("sin instalación, sin config o sin APPDATA: sin aviso y sin crear nada", () => {
    const appData = tempDir();
    expect(otherInstallNotice(fakeWindows({ APPDATA: appData }).platform)).toBeNull();
    mkdirSync(join(appData, "MiniDeck"));
    expect(otherInstallNotice(fakeWindows({ APPDATA: appData }).platform)).toBeNull();
    expect(otherInstallNotice(fakeWindows({}).platform)).toBeNull();
    expect(otherInstallNotice(fakeWindows({ APPDATA: "relativa" }).platform)).toBeNull();
  });
});

describe("puerto ocupado", () => {
  async function busyPort(): Promise<number> {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => blocker.close(() => resolve())));
    return (blocker.address() as AddressInfo).port;
  }

  function boot(port: number, panelPort: number) {
    const dir = tempDir();
    copyFileSync(EXAMPLE, join(dir, BUTTONS_EXAMPLE_FILE));
    const err: string[] = [];
    const exits: number[] = [];
    const server: Server = start({
      dir,
      platform: fakeWindows().platform,
      print: () => {},
      printError: (line) => err.push(line),
      port,
      panelPort,
      listenHost: "127.0.0.1",
      hostName: "equipo-de-prueba",
      exit: (code) => void exits.push(code),
    });
    cleanups.push(() => new Promise<void>((resolve) => (server.listening ? server.close(() => resolve()) : resolve())));
    return { server, err, exits };
  }

  it("deck: sugiere otro MiniDeck abierto, el instalado o el del repo", async () => {
    const busy = await busyPort();
    const b = boot(busy, 0);
    await once(b.server, "error");
    const text = b.err.join("\n");
    expect(text).toContain(`El puerto ${busy} ya está en uso`);
    expect(text).toMatch(/otro MiniDeck abierto/);
    expect(text).toMatch(/instalado/);
    expect(text).toMatch(/repo/);
    expect(b.exits).toEqual([1]);
  });

  it("panel: el mismo aviso, y el deck sigue", async () => {
    const busy = await busyPort();
    const b = boot(0, busy);
    expect(await panelOf(b.server)!.ready).toBeNull();
    const text = b.err.join("\n");
    expect(text).toContain(`El panel no pudo usar el puerto ${busy} (ocupado)`);
    expect(text).toMatch(/otro MiniDeck abierto/);
    expect(text).toMatch(/instalado/);
    expect(text).toMatch(/repo/);
    if (!b.server.listening) await once(b.server, "listening");
    expect(b.exits).toEqual([]);
  });
});

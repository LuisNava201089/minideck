import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SpawnOptions } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { ActionError, runAction } from "../src/actions.ts";
import type { ActionDeps, SpawnFn } from "../src/actions.ts";
import { isFolder, loadButtons, parseButtons, parseDeck, pressableButtons } from "../src/buttons.ts";
import type { Action } from "../src/buttons.ts";
import { DEFAULT_PORT, loadOrCreateConfig as loadOrCreateConfigOn } from "../src/config.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { hello, openClient, startServer } from "./helpers.ts";

const windows = createWindowsPlatform({
  // Nunca se ejecuta icacls de verdad ni se carga el teclado nativo.
  runSync: () => ({ status: 0 }),
  loadRobot: () => {
    throw new Error("las pruebas no usan el teclado real");
  },
});
const macos = createMacosPlatform({
  loadRobot: () => {
    throw new Error("las pruebas no usan el teclado real");
  },
});

const loadOrCreateConfig = (dir: string) => loadOrCreateConfigOn(dir, windows);

interface SpawnCall {
  command: string;
  args: string[];
  options: SpawnOptions;
}

function fakeDeps(overrides: Partial<ActionDeps> = {}) {
  const spawns: SpawnCall[] = [];
  const taps: { key: string; modifiers: string[] }[] = [];
  const spawn: SpawnFn = (command, args, options) => {
    spawns.push({ command, args, options });
    const child = new EventEmitter() as EventEmitter & { unref(): void };
    child.unref = () => {};
    queueMicrotask(() => child.emit("spawn"));
    return child;
  };
  const deps: ActionDeps = {
    keyboard: { tap: (key, modifiers) => taps.push({ key, modifiers }) },
    allowShell: false,
    platform: windows,
    spawn,
    // Las rutas de estas pruebas no existen en disco.
    exists: () => true,
    ...overrides,
  };
  return { deps, spawns, taps };
}

async function catchAction(action: Action, deps: ActionDeps): Promise<ActionError> {
  try {
    await runAction(action, deps);
  } catch (err) {
    expect(err).toBeInstanceOf(ActionError);
    return err as ActionError;
  }
  throw new Error("se esperaba ActionError");
}

function button(action: unknown, id = "b1"): unknown {
  return { buttons: [{ id, label: "Botón", color: "#000000", action }] };
}

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "minideck-test-"));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("shell deshabilitado por defecto", () => {
  it("la config recién creada trae allowShell:false, puerto 47800 y token de 32 bytes", () => {
    const dir = tempDir();
    const first = loadOrCreateConfig(dir);
    expect(first.created).toBe(true);
    expect(first.config.allowShell).toBe(false);
    expect(first.config.port).toBe(DEFAULT_PORT);
    expect(DEFAULT_PORT).toBe(47800);
    expect(first.config.token).toMatch(/^[0-9a-f]{64}$/);

    // Segundo arranque: mismo token, y ya no se marca como recién creado.
    const second = loadOrCreateConfig(dir);
    expect(second.created).toBe(false);
    expect(second.config).toEqual(first.config);
  });

  it("cada instalación genera un token distinto", () => {
    expect(loadOrCreateConfig(tempDir()).config.token).not.toBe(
      loadOrCreateConfig(tempDir()).config.token,
    );
  });

  it('solo el booleano true habilita shell ("true", 1 o ausente no)', () => {
    const base = loadOrCreateConfig(tempDir()).config;
    for (const [value, expected] of [
      [undefined, false],
      [false, false],
      ["true", false],
      [1, false],
      [true, true],
    ] as const) {
      const dir = tempDir();
      writeFileSync(
        join(dir, "config.local.json"),
        JSON.stringify({ port: base.port, token: base.token, allowShell: value }),
      );
      expect(loadOrCreateConfig(dir).config.allowShell, String(value)).toBe(expected);
    }
  });

  it("rechaza config con token ausente/corto o puerto inválido", () => {
    const token = loadOrCreateConfig(tempDir()).config.token;
    for (const bad of [{ port: 47800 }, { token: "corto" }, { token, port: 0 }, { token, port: "80" }, { token, port: 70000 }, []]) {
      const dir = tempDir();
      writeFileSync(join(dir, "config.local.json"), JSON.stringify(bad));
      expect(() => loadOrCreateConfig(dir)).toThrow();
    }
  });

  it("runAction devuelve error y no lanza ningún proceso", async () => {
    const { deps, spawns } = fakeDeps();
    const err = await catchAction({ type: "shell", cmd: "echo hola" }, deps);
    expect(err.code).toBe("shell_disabled");
    expect(spawns).toHaveLength(0);
  });

  it("con allowShell:true sí usa un shell", async () => {
    const { deps, spawns } = fakeDeps({ allowShell: true });
    await runAction({ type: "shell", cmd: "echo hola" }, deps);
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.command).toBe("echo hola");
    expect(spawns[0]?.options.shell).toBe(true);
  });

  it("de punta a punta: press de un botón shell → result con error", async () => {
    const { deps, spawns } = fakeDeps();
    const h = await startServer({ runAction: (action) => runAction(action, deps) });
    const client = await openClient(h.port);
    client.sendJson(hello(h.token));
    await client.next();
    client.sendJson({ type: "press", id: "consola" });
    expect(await client.next()).toEqual({
      type: "result",
      id: "consola",
      ok: false,
      error: "shell_disabled",
    });
    expect(spawns).toHaveLength(0);
    client.destroy();
    await client.closed;
    await h.close();
  });
});

describe("open y url: sin shell, con array de argumentos", () => {
  const nasty = "https://example.com/?q=a&b=c|d;calc.exe";

  it("url en Windows", async () => {
    const { deps, spawns } = fakeDeps();
    await runAction({ type: "url", url: nasty }, deps);
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.command).toBe("rundll32.exe");
    expect(spawns[0]?.args).toEqual(["url.dll,FileProtocolHandler", nasty]);
    expect(spawns[0]?.options.shell).toBe(false);
  });

  it("url en macOS", async () => {
    const { deps, spawns } = fakeDeps({ platform: macos });
    await runAction({ type: "url", url: nasty }, deps);
    expect(spawns[0]?.command).toBe("open");
    expect(spawns[0]?.args).toEqual([nasty]);
    expect(spawns[0]?.options.shell).toBe(false);
  });

  it("url que no es http(s) se rechaza aunque llegue hasta runAction", async () => {
    const { deps, spawns } = fakeDeps();
    for (const url of ["file:///C:/Windows/system32/calc.exe", "javascript:alert(1)", "no es url"]) {
      expect((await catchAction({ type: "url", url }, deps)).code).toBe("bad_action");
    }
    expect(spawns).toHaveLength(0);
  });

  it("open pasa el target como un único argumento", async () => {
    const target = "C:\\Carpeta con espacios\\a & b.txt";
    const win = fakeDeps();
    await runAction({ type: "open", target }, win.deps);
    expect(win.spawns[0]?.command).toBe("rundll32.exe");
    expect(win.spawns[0]?.args).toEqual(["url.dll,FileProtocolHandler", target]);
    expect(win.spawns[0]?.options.shell).toBe(false);

    const macApp = fakeDeps({ platform: macos });
    await runAction({ type: "open", target: "Safari" }, macApp.deps);
    expect(macApp.spawns[0]?.args).toEqual(["-a", "Safari"]);

    const macFile = fakeDeps({ platform: macos });
    await runAction({ type: "open", target: "/tmp/un archivo.pdf" }, macFile.deps);
    expect(macFile.spawns[0]?.args).toEqual(["/tmp/un archivo.pdf"]);
    expect(macFile.spawns[0]?.options.shell).toBe(false);
  });

  it("si el proceso no arranca, el error no lleva la ruta al cliente", async () => {
    const spawn: SpawnFn = () => {
      const child = new EventEmitter() as EventEmitter & { unref(): void };
      child.unref = () => {};
      queueMicrotask(() => child.emit("error", new Error("spawn ENOENT")));
      return child;
    };
    const { deps } = fakeDeps({ spawn });
    await expect(runAction({ type: "open", target: "no-existe" }, deps)).rejects.not.toBeInstanceOf(
      ActionError,
    );
  });
});

describe("hotkey y media", () => {
  it("hotkey traduce modificadores y tecla final", async () => {
    const { deps, taps, spawns } = fakeDeps();
    await runAction({ type: "hotkey", keys: ["ctrl", "shift", "s"] }, deps);
    await runAction({ type: "hotkey", keys: ["win", "d"] }, deps);
    await runAction({ type: "hotkey", keys: ["f5"] }, deps);
    await runAction({ type: "hotkey", keys: ["alt", "esc"] }, deps);
    expect(taps).toEqual([
      { key: "s", modifiers: ["control", "shift"] },
      { key: "d", modifiers: ["command"] },
      { key: "f5", modifiers: [] },
      { key: "escape", modifiers: ["alt"] },
    ]);
    expect(spawns).toHaveLength(0);
  });

  it("hotkey con tecla fuera de la lista blanca no pulsa nada", async () => {
    const { deps, taps } = fakeDeps();
    for (const keys of [["ctrl", "audio_mute"], ["__proto__"], ["a", "b"], []]) {
      expect((await catchAction({ type: "hotkey", keys }, deps)).code).toBe("bad_action");
    }
    expect(taps).toHaveLength(0);
  });

  it("media traduce las seis teclas", async () => {
    const { deps, taps } = fakeDeps();
    for (const key of ["playpause", "next", "prev", "volup", "voldown", "mute"] as const) {
      await runAction({ type: "media", key }, deps);
    }
    expect(taps.map((tap) => tap.key)).toEqual([
      "audio_play",
      "audio_next",
      "audio_prev",
      "audio_vol_up",
      "audio_vol_down",
      "audio_mute",
    ]);
  });
});

describe("validación de buttons.local.json", () => {
  it("el archivo de ejemplo es válido, trae 5 perfiles, una carpeta y todos los tipos", () => {
    const raw: unknown = JSON.parse(
      readFileSync(join(import.meta.dirname, "..", "buttons.example.json"), "utf8"),
    );
    const profiles = parseDeck(raw);
    expect(profiles).toHaveLength(5);
    expect(profiles.some((p) => p.buttons.some(isFolder))).toBe(true);
    const types = new Set(profiles.flatMap((p) => pressableButtons(p.buttons)).map((b) => b.action.type));
    expect([...types].sort()).toEqual(["hotkey", "media", "multi", "obs", "open", "shell", "text", "url"]);
  });

  it("si falta buttons.local.json se crea desde el ejemplo", () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "buttons.example.json"),
      JSON.stringify(button({ type: "media", key: "mute" })),
    );
    const first = loadButtons(dir);
    expect(first.created).toBe(true);
    expect(first.profiles[0]?.buttons).toHaveLength(1);
    expect(loadButtons(dir).created).toBe(false);
  });

  it("rechaza ids que no sean [a-z0-9_-]{1,64} o repetidos", () => {
    const action = { type: "media", key: "mute" };
    for (const id of ["", "Con Mayus", "a b", "a;calc", "../x", "a\n", "x".repeat(65), 7, null]) {
      expect(() => parseButtons(button(action, id as string)), String(id)).toThrow();
    }
    const twice = { buttons: [0, 1].map(() => ({ id: "dup", label: "x", color: "#000000", action })) };
    expect(() => parseButtons(twice)).toThrow(/repetido/);
    expect(parseButtons(button(action, "ok_id-1"))).toHaveLength(1);
  });

  it("rechaza label, color y forma general inválidos", () => {
    const action = { type: "media", key: "mute" };
    const base = { id: "a", label: "A", color: "#000000", action };
    for (const patch of [{ label: "" }, { label: 5 }, { label: "x".repeat(65) }, { color: "rojo" }, { color: "#fff" }]) {
      expect(() => parseButtons({ buttons: [{ ...base, ...patch }] })).toThrow();
    }
    for (const raw of [null, [], {}, { buttons: "no" }, { buttons: [null] }]) {
      expect(() => parseButtons(raw)).toThrow();
    }
  });

  it("rechaza acciones inválidas", () => {
    const bad: unknown[] = [
      null,
      { type: "desconocido" },
      { type: "hotkey" },
      { type: "hotkey", keys: [] },
      { type: "hotkey", keys: ["ctrl", "no-existe"] },
      { type: "hotkey", keys: ["a", "b"] },
      { type: "hotkey", keys: ["ctrl", "alt", "shift", "win", "cmd", "a"] },
      { type: "open" },
      { type: "open", target: "" },
      { type: "open", target: "-a Calculator" },
      { type: "open", target: "notepad\r\ncalc" },
      { type: "url", url: "file:///etc/passwd" },
      { type: "url", url: "javascript:alert(1)" },
      { type: "url", url: "ejemplo" },
      { type: "url" },
      { type: "media", key: "stop" },
      { type: "media" },
      { type: "shell" },
      { type: "shell", cmd: "" },
    ];
    for (const action of bad) {
      expect(() => parseButtons(button(action)), JSON.stringify(action)).toThrow();
    }
  });

  it("normaliza mayúsculas en hotkey y la URL", () => {
    const [hot] = parseButtons(button({ type: "hotkey", keys: ["Ctrl", "Shift", "S"] }));
    expect(hot?.action).toEqual({ type: "hotkey", keys: ["ctrl", "shift", "s"] });
    const [url] = parseButtons(button({ type: "url", url: "HTTPS://Example.com/a b" }));
    expect(url?.action).toEqual({ type: "url", url: "https://example.com/a%20b" });
  });
});

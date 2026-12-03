// Panel: la lógica pura del navegador (model.js) y las piezas chicas del
// servidor que agregó el panel (pick-file, config, pairing, OBS en caliente).
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { parseDeck } from "../src/buttons.ts";
import { CONFIG_FILE, DEFAULT_PANEL_PORT, loadOrCreateConfig } from "../src/config.ts";
import { ObsBridge } from "../src/obs.ts";
import { PairingSession } from "../src/pairing.ts";
import { runPicker } from "../src/platform/pick-file.ts";
import type { PickerProcess } from "../src/platform/pick-file.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import { PICK_FILE_SCRIPT, createWindowsPlatform } from "../src/platform/windows.ts";
import {
  ALLOWED_KEYS,
  cloneWithNewIds,
  collectIds,
  comboFromEvent,
  dangerReasons,
  defaultAction,
  formatKeys,
  hasShell,
  hotkeyProblem,
  keyFromCode,
  parseKeys,
  sendsKeys,
  slugify,
  textColorOn,
  uniqueId,
} from "../src/panel/public/model.js";
import { FakeObs } from "./fake-obs.ts";
import { until } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ev = (code: string, mods: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {}) => ({
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

/** El servidor acepta este hotkey. */
function serverAccepts(keys: unknown): boolean {
  try {
    parseDeck({ version: 2, profiles: [{ id: "p", name: "P", buttons: [{ id: "b", label: "B", color: "#000000", action: { type: "hotkey", keys } }] }] });
    return true;
  } catch {
    return false;
  }
}

describe("model.js: grabar atajos", () => {
  it("usa event.code: no depende del idioma del teclado", () => {
    expect(keyFromCode("KeyA")).toBe("a");
    expect(keyFromCode("Digit7")).toBe("7");
    expect(keyFromCode("Numpad3")).toBe("3");
    expect(keyFromCode("F24")).toBe("f24");
    expect(keyFromCode("F25")).toBeNull();
    expect(keyFromCode("ArrowLeft")).toBe("left");
    expect(keyFromCode("Escape")).toBe("esc");
    expect(keyFromCode("NumpadEnter")).toBe("enter");
    expect(keyFromCode("MetaLeft")).toBe("win");
    expect(keyFromCode("Semicolon")).toBeNull();
    expect(keyFromCode("IntlBackslash")).toBeNull();
  });

  it("arma la combinación en orden y termina con la primera tecla que no es modificador", () => {
    expect(comboFromEvent(ev("ControlLeft", { ctrlKey: true }))).toEqual({ keys: ["ctrl"], done: false, unsupported: false });
    expect(comboFromEvent(ev("ShiftLeft", { ctrlKey: true, shiftKey: true }))).toEqual({ keys: ["ctrl", "shift"], done: false, unsupported: false });
    expect(comboFromEvent(ev("KeyS", { shiftKey: true, ctrlKey: true }))).toEqual({ keys: ["ctrl", "shift", "s"], done: true, unsupported: false });
    expect(comboFromEvent(ev("F5"))).toEqual({ keys: ["f5"], done: true, unsupported: false });
    // AltGr en Windows llega como ctrl + alt.
    expect(comboFromEvent(ev("Digit2", { ctrlKey: true, altKey: true })).keys).toEqual(["ctrl", "alt", "2"]);
    expect(comboFromEvent(ev("Semicolon", { ctrlKey: true })).unsupported).toBe(true);
  });

  it("todo lo que graba o se escribe a mano y el panel da por bueno, el servidor también lo acepta (y al revés)", () => {
    for (const key of ALLOWED_KEYS) {
      expect(serverAccepts([key]), key).toBe(true);
      expect(hotkeyProblem([key]), key).toBeNull();
    }
    const samples: unknown[] = [
      ["ctrl", "c"], ["ctrl", "shift", "alt", "win", "f12"], ["s", "ctrl"], [], ["ctrl", "nada"], ["a", "b"],
      ["ctrl", "alt", "shift", "win", "ctrl", "x"], parseKeys("Ctrl + Shift + S"), parseKeys("cmd+option+esc"),
    ];
    for (const keys of samples) expect(hotkeyProblem(keys) === null, JSON.stringify(keys)).toBe(serverAccepts(keys));
    expect(parseKeys(" Ctrl+ shift +S ")).toEqual(["ctrl", "shift", "s"]);
    expect(parseKeys("command+option+escape")).toEqual(["win", "alt", "esc"]);
    expect(formatKeys(["ctrl", "win", "f5"])).toBe("Ctrl + Win + F5");
    expect(formatKeys(["win", "alt", "s"], "macos")).toBe("Cmd + Option + S");
  });
});

describe("model.js: ids, peligros y colores", () => {
  it("slugify da ids válidos y uniqueId no repite", () => {
    expect(slugify("Botón Ñandú — Grabar!")).toBe("boton-nandu-grabar");
    expect(slugify("!!!")).toBe("boton");
    expect(slugify("x".repeat(80))).toHaveLength(40);
    const taken = new Set(["a", "a-2"]);
    expect(uniqueId("a", taken)).toBe("a-3");
    expect(taken.has("a-3")).toBe(true);
  });

  it("duplicar una carpeta renueva los ids de todo lo de adentro y el resultado valida", () => {
    const folder = { id: "f", label: "F", color: "#000000", type: "folder", buttons: [{ id: "x", label: "X", color: "#000000", action: { type: "media", key: "mute" } }] };
    const doc = { version: 2 as const, profiles: [{ id: "p", name: "P", buttons: [folder] as Record<string, unknown>[] & { id: string }[] }] };
    const copy = cloneWithNewIds(folder, collectIds(doc));
    doc.profiles[0]!.buttons.push(copy);
    expect(copy.id).toBe("f-copia");
    expect((copy.buttons as { id: string }[])[0]!.id).toBe("x-copia");
    expect(() => parseDeck(doc)).not.toThrow();
    const again = cloneWithNewIds(copy, collectIds(doc));
    expect(again.id).toBe("f-copia-2");
  });

  it("marca como peligrosos shell y admin, también dentro de multis y carpetas", () => {
    const shell = { id: "s", action: { type: "shell", cmd: "x" } };
    const admin = { id: "a", action: { type: "open", target: "x", admin: true } };
    const multi = { id: "m", action: { type: "multi", steps: [{ wait: 10 }, { type: "shell", cmd: "x" }] } };
    const folder = { id: "f", type: "folder", buttons: [admin] };
    expect(dangerReasons(shell)).toHaveLength(1);
    expect(dangerReasons(admin)).toHaveLength(1);
    expect(dangerReasons(multi)).toHaveLength(1);
    expect(dangerReasons(folder)).toHaveLength(1);
    expect(dangerReasons({ id: "n", action: { type: "open", target: "x" } })).toEqual([]);
    expect(hasShell(multi)).toBe(true);
    expect(hasShell(admin)).toBe(false);
    expect(sendsKeys({ id: "k", action: { type: "multi", steps: [{ type: "hotkey", keys: ["a"] }] } })).toBe(true);
    // Media también es una tecla (el servidor la retrasa igual que un atajo).
    expect(sendsKeys({ id: "k", action: { type: "media", key: "mute" } })).toBe(true);
    expect(sendsKeys({ id: "k", action: { type: "multi", steps: [{ type: "media", key: "next" }] } })).toBe(true);
    expect(sendsKeys({ id: "k", action: { type: "obs", op: "scene", name: "x" } })).toBe(false);
  });

  it("las acciones por defecto de cada tipo pasan el validador (salvo las que hay que escribir)", () => {
    for (const type of ["hotkey", "media", "mic", "obs", "multi"]) {
      expect(() => parseDeck({ version: 2, profiles: [{ id: "p", name: "P", buttons: [{ id: "b", label: "B", color: "#000000", action: defaultAction(type) }] }] }), type).not.toThrow();
    }
  });

  it("el texto se lee sobre colores claros y oscuros", () => {
    expect(textColorOn("#FFFFFF")).toBe("#111318");
    expect(textColorOn("#F59E0B")).toBe("#111318");
    expect(textColorOn("#1F2937")).toBe("#ffffff");
    expect(textColorOn("nada")).toBe("#ffffff");
  });
});

/** Un proceso falso para el diálogo de archivos. */
function fakePicker(output: string, code: number | null) {
  const calls: { command: string; args: string[] }[] = [];
  let killed = false;
  const spawn = (command: string, args: string[]): PickerProcess => {
    calls.push({ command, args });
    const child = new EventEmitter() as EventEmitter & PickerProcess;
    const stdout = new PassThrough();
    Object.assign(child, { stdout, kill: () => (killed = true) });
    setTimeout(() => {
      stdout.end(output);
      stdout.on("end", () => child.emit("close", code));
      stdout.resume();
    });
    return child;
  };
  return { spawn, calls, killed: () => killed };
}

describe("Examinar… (diálogo del sistema)", () => {
  it("devuelve la ruta elegida, o null si se canceló", async () => {
    expect(await runPicker(fakePicker("C:\\Programas\\Música\\app.exe", 0).spawn, "x", [])).toBe("C:\\Programas\\Música\\app.exe");
    expect(await runPicker(fakePicker("aviso\r\nC:\\a.exe\r\n", 0).spawn, "x", [])).toBe("C:\\a.exe");
    expect(await runPicker(fakePicker("", 0).spawn, "x", [])).toBeNull();
    expect(await runPicker(fakePicker("C:\\a.exe", 1).spawn, "x", [])).toBeNull();
    expect(await runPicker(fakePicker("x".repeat(2000), 0).spawn, "x", [])).toBeNull();
  });

  it("lee líneas con \\n solo, recorta espacios, acepta hasta 1024 caracteres y deja de leer pasados 64 KiB", async () => {
    expect(await runPicker(fakePicker("aviso\n  /Applications/App.app  \n", 0).spawn, "x", [])).toBe("/Applications/App.app");
    const exact = "C:\\" + "a".repeat(1021);
    expect(await runPicker(fakePicker(exact, 0).spawn, "x", [])).toBe(exact);
    expect(await runPicker(fakePicker(exact + "a", 0).spawn, "x", [])).toBeNull();

    // Lo que llegue después del tope no se lee (ni crece la memoria).
    const flood = (): PickerProcess => {
      const child = new EventEmitter() as EventEmitter & PickerProcess;
      const stdout = new PassThrough();
      Object.assign(child, { stdout, kill: () => {} });
      setTimeout(() => {
        stdout.write("C:\\primero.exe\n" + "\n".repeat(64 * 1024));
        setTimeout(() => {
          stdout.end("C:\\despues-del-tope.exe\n");
          stdout.on("end", () => child.emit("close", 0));
        }, 5);
      });
      return child;
    };
    expect(await runPicker(flood, "x", [])).toBe("C:\\primero.exe");
  });

  it("si el proceso falla después de lanzarse (evento error), rechaza", async () => {
    const failing = (): PickerProcess => {
      const child = new EventEmitter() as EventEmitter & PickerProcess;
      Object.assign(child, { stdout: new PassThrough(), kill: () => {} });
      setTimeout(() => child.emit("error", new Error("ENOENT")));
      return child;
    };
    await expect(runPicker(failing, "x", [])).rejects.toThrow("ENOENT");
  });

  it("si el programa no se puede lanzar rechaza; si nadie elige, se cierra solo", async () => {
    await expect(runPicker(() => { throw new Error("no existe"); }, "x", [])).rejects.toThrow("no existe");
    const slow = fakePicker("C:\\a.exe", 0);
    const never = (command: string, args: string[]): PickerProcess => {
      slow.calls.push({ command, args });
      const child = new EventEmitter() as EventEmitter & PickerProcess;
      Object.assign(child, { stdout: new PassThrough(), kill: () => child.emit("close", null) });
      return child;
    };
    expect(await runPicker(never, "x", [], 20)).toBeNull();
  });

  it("Windows: PowerShell por ruta completa, con -EncodedCommand y sin shell; macOS: osascript y sin la barra final", async () => {
    const win = fakePicker("C:\\a.exe", 0);
    expect(await createWindowsPlatform({ spawnPicker: win.spawn }).pickFile!()).toBe("C:\\a.exe");
    const call = win.calls[0]!;
    expect(call.command).toMatch(/[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i);
    expect(call.args.slice(0, 3)).toEqual(["-NoProfile", "-STA", "-EncodedCommand"]);
    expect(Buffer.from(call.args[3]!, "base64").toString("utf16le")).toBe(PICK_FILE_SCRIPT);
    const mac = fakePicker("/Applications/Safari.app/\n", 0);
    expect(await createMacosPlatform({ spawnPicker: mac.spawn }).pickFile!()).toBe("/Applications/Safari.app");
    expect(mac.calls[0]!.command).toBe("/usr/bin/osascript");
  });
});

describe("config.local.json: panel y panelPort", () => {
  const platform = createWindowsPlatform({ runSync: () => ({ status: 0 }), account: "EQUIPO\\prueba" });
  const load = (content: Record<string, unknown>) => {
    const dir = mkdtempSync(join(tmpdir(), "minideck-cfg-"));
    dirs.push(dir);
    writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ token: "t".repeat(64), ...content }));
    return loadOrCreateConfig(dir, platform).config;
  };

  it("encendido por defecto en 47801; solo el booleano false lo apaga", () => {
    expect(load({})).toMatchObject({ panel: true, panelPort: DEFAULT_PANEL_PORT });
    expect(load({ panel: false }).panel).toBe(false);
    expect(load({ panelPort: 50000 }).panelPort).toBe(50000);
    // Si el deck ya usa el 47801, el panel toma otro sin chocar.
    expect(load({ port: DEFAULT_PANEL_PORT }).panelPort).toBe(DEFAULT_PANEL_PORT + 1);
    for (const panel of ["false", 0, null]) expect(() => load({ panel }), String(panel)).toThrow(/"panel"/);
    for (const panelPort of [0, 70000, "47801", 1.5, 47800]) expect(() => load({ panelPort }), String(panelPort)).toThrow(/"panelPort"/);
  });
});

describe("pairing: tiempo restante para la cuenta regresiva", () => {
  it("cuenta hacia abajo y vuelve a 0 al usarse o vencer", () => {
    let now = 1000;
    const session = new PairingSession({ now: () => now, ttlMs: 120_000, generate: () => "123456" });
    expect(session.remainingMs()).toBe(0);
    session.newCode();
    expect(session.remainingMs()).toBe(120_000);
    now += 30_000;
    expect(session.remainingMs()).toBe(90_000);
    expect(session.tryConsume("123456")).toBe("ok");
    expect(session.remainingMs()).toBe(0);
    session.newCode();
    now += 120_000;
    expect(session.remainingMs()).toBe(0);
    session.stop();
  });
});

describe("OBS: setInputs en caliente", () => {
  it("un mute-toggle nuevo se consulta y aparece en muted; uno borrado desaparece", async () => {
    const fake = await FakeObs.start({ inputs: { "Mic/Aux": true, "Audio del escritorio": false } });
    const bridge = new ObsBridge({ config: { host: "127.0.0.1", port: fake.port, password: "" }, inputs: ["@mic1"] });
    const states: Record<string, boolean>[] = [];
    bridge.subscribe((state) => states.push(state.muted));
    bridge.start();
    await until(() => bridge.connected && bridge.current().muted["@mic1"] === true);
    bridge.setInputs(["@mic1", "@desktop1"]);
    await until(() => bridge.current().muted["@desktop1"] === false);
    bridge.setInputs(["@desktop1"]);
    expect(bridge.current().muted).toEqual({ "@desktop1": false });
    expect(states.at(-1)).toEqual({ "@desktop1": false });
    await bridge.stop();
    fake.wss.close();
  });

  it("sin conexión solo cambia la lista: al conectar se consultan los nuevos", async () => {
    const fake = await FakeObs.start({ inputs: { "Mic/Aux": true, "Audio del escritorio": true } });
    const bridge = new ObsBridge({ config: { host: "127.0.0.1", port: fake.port, password: "" }, inputs: [] });
    bridge.setInputs(["@desktop1"]);
    expect(bridge.current().muted).toEqual({});
    bridge.start();
    await until(() => bridge.current().muted["@desktop1"] === true);
    await bridge.stop();
    fake.wss.close();
  });
});

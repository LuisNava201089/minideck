// La guarda de test/setup/teclado-real.ts: ninguna prueba carga el teclado
// real. Se comprueba con aserciones sobre la carga bloqueada; el módulo
// nativo nunca llega a cargarse.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRobotKeyboard } from "../src/platform/robot.ts";
import { isRealKeyboardRequest, REAL_KEYBOARD_MODULE, takeKeyboardAttempts } from "./setup/teclado-real.ts";

const ROOT = join(import.meta.dirname, "..");

afterEach(() => void takeKeyboardAttempts());

describe("guarda: ninguna prueba carga el teclado real", () => {
  it.each(["vitest.config.ts", "vitest.ataque.config.ts"])("%s la carga en setupFiles", (file) => {
    const text = readFileSync(join(ROOT, file), "utf8");
    expect(text).toContain('"test/setup/teclado-real.ts"');
  });

  it("require del módulo de teclado se bloquea antes de cargarlo y queda anotado", () => {
    const req = createRequire(import.meta.url);
    expect(() => req(REAL_KEYBOARD_MODULE)).toThrow("prueba bloqueada: intentó cargar el teclado real");
    expect(takeKeyboardAttempts()).toEqual([REAL_KEYBOARD_MODULE]);
  });

  it("el cargador por defecto de src/platform/robot.ts queda bloqueado (typeText y tap)", () => {
    const keyboard = createRobotKeyboard();
    expect(() => keyboard.typeText("x")).toThrow("prueba bloqueada");
    expect(() => keyboard.tap("a", [])).toThrow("prueba bloqueada");
    expect(takeKeyboardAttempts()).toHaveLength(2);
  });

  it("aunque el código bajo prueba se trague el error, el intento queda anotado", () => {
    try {
      createRobotKeyboard().typeText("x");
    } catch {
      // tragado, como haría un catch del código bajo prueba
    }
    expect(takeKeyboardAttempts()).toHaveLength(1);
  });

  it("reconoce el nombre y las rutas dentro del paquete, y nada más", () => {
    expect(isRealKeyboardRequest("@jitsi/robotjs")).toBe(true);
    expect(isRealKeyboardRequest("C:\\x\\node_modules\\@jitsi\\robotjs\\index.js")).toBe(true);
    expect(isRealKeyboardRequest("/x/node_modules/@jitsi/robotjs")).toBe(true);
    expect(isRealKeyboardRequest("@jitsi/robotjs/build/x.node")).toBe(true);
    expect(isRealKeyboardRequest("robotjs")).toBe(false);
    expect(isRealKeyboardRequest("node:fs")).toBe(false);
    expect(isRealKeyboardRequest(undefined)).toBe(false);
  });
});

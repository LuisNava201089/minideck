// Ninguna prueba puede teclear de verdad en el equipo: las acciones usan un
// teclado falso inyectado (loadRobot / keyboard). Esta guarda intercepta la
// carga del módulo nativo de teclado (@jitsi/robotjs) por cualquier require
// (también createRequire, que es lo que usa src/platform/robot.ts); si alguien
// lo pide, falla ANTES de cargarlo y hace fallar la prueba que lo pidió
// (aunque el código bajo prueba se trague el error).
import Module from "node:module";
import { afterEach, expect } from "vitest";

export const REAL_KEYBOARD_MODULE = "@jitsi/robotjs";

/** true si `request` pide el módulo de teclado real (por nombre o por ruta dentro del paquete). */
export function isRealKeyboardRequest(request: unknown): boolean {
  if (typeof request !== "string") return false;
  const normalized = request.replace(/\\/g, "/");
  return normalized === REAL_KEYBOARD_MODULE || normalized.includes(`/${REAL_KEYBOARD_MODULE}/`) ||
    normalized.startsWith(`${REAL_KEYBOARD_MODULE}/`) || normalized.endsWith(`/${REAL_KEYBOARD_MODULE}`);
}

const attempts: string[] = [];

type Loader = ((request: string, ...rest: unknown[]) => unknown) & { guarded?: boolean };
const mod = Module as unknown as { _load: Loader };

if (!mod._load.guarded) {
  const original = mod._load;
  const guarded: Loader = function (this: unknown, request: string, ...rest: unknown[]): unknown {
    if (isRealKeyboardRequest(request)) {
      attempts.push(request);
      throw new Error(`prueba bloqueada: intentó cargar el teclado real (${REAL_KEYBOARD_MODULE})`);
    }
    return original.call(this, request, ...rest);
  };
  guarded.guarded = true;
  mod._load = guarded;
}

/** Solo para la prueba que verifica la guarda: vacía lo registrado. */
export function takeKeyboardAttempts(): string[] {
  return attempts.splice(0);
}

afterEach(() => {
  const found = attempts.splice(0);
  expect(found, "alguna prueba intentó cargar el teclado real").toEqual([]);
});

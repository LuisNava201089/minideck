// Ninguna prueba puede tocar el OBS real del equipo (puerto 4455): todas usan
// un OBS falso en un puerto efímero inyectado. Esta guarda intercepta toda
// conexión TCP saliente del proceso de pruebas; si alguna apunta al 4455 la
// corta ANTES de abrir el socket y hace fallar la prueba que la pidió (aunque
// el código bajo prueba se trague el error y reintente).
import { Socket } from "node:net";
import { afterEach, expect } from "vitest";

export const REAL_OBS_PORT = 4455;

const attempts: string[] = [];
const original = Socket.prototype.connect;

/** Puerto de destino en cualquiera de las firmas de Socket#connect. */
function targetPort(args: unknown[]): number | null {
  let first = args[0];
  // Node a veces llama con [options, cb] envuelto en un array normalizado.
  if (Array.isArray(first)) first = first[0];
  if (typeof first === "number" || typeof first === "string") {
    const port = Number(first);
    return Number.isInteger(port) ? port : null;
  }
  if (typeof first === "object" && first !== null && "port" in first) {
    const port = Number((first as { port: unknown }).port);
    return Number.isInteger(port) ? port : null;
  }
  return null;
}

if (!(Socket.prototype.connect as { guarded?: boolean }).guarded) {
  const guarded = function (this: Socket, ...args: unknown[]): Socket {
    if (targetPort(args) === REAL_OBS_PORT) {
      attempts.push(new Error("conexión al puerto real de OBS").stack ?? "");
      throw new Error(`prueba bloqueada: intentó conectar al puerto real de OBS (${REAL_OBS_PORT})`);
    }
    return (original as (...a: unknown[]) => Socket).apply(this, args);
  } as typeof Socket.prototype.connect & { guarded?: boolean };
  guarded.guarded = true;
  Socket.prototype.connect = guarded;
}

/** Solo para la prueba que verifica la guarda: vacía lo registrado. */
export function takeRealPortAttempts(): string[] {
  return attempts.splice(0);
}

afterEach(() => {
  const found = attempts.splice(0);
  expect(found, "alguna prueba intentó conectar al OBS real (127.0.0.1:4455)").toEqual([]);
});

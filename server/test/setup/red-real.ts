// Ninguna prueba puede salir a la red real: ni DNS del sistema ni conexiones
// fuera de loopback. Las pruebas usan transportes y resolutores falsos; las
// que necesitan sockets reales escuchan y conectan en 127.0.0.1.
//
// Tres capas, todas anotan el intento y lanzan ANTES de que salga nada:
// - dns.lookup / dns.promises.lookup / resolve*: solo "localhost".
// - Socket#connect a una IP literal: solo loopback.
// - Socket#connect a un nombre: si trae su propio lookup, se envuelve y cada
//   dirección que entregue debe ser loopback (un lookup que falla no conecta).
import dns from "node:dns";
import { isIP, Socket } from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { afterEach, expect } from "vitest";

// En el global: el módulo dns es uno solo por proceso y la envoltura se pone
// una vez, pero este archivo se evalúa de nuevo en cada archivo de pruebas.
const store = globalThis as unknown as { __minideckRedAttempts?: string[] };
store.__minideckRedAttempts ??= [];
const attempts = store.__minideckRedAttempts;

function isLoopback(address: string): boolean {
  const plain = address.replace(/^\[|\]$/g, "").toLowerCase();
  return /^127\./.test(plain) || plain === "::1" || /^::ffff:127\./.test(plain);
}

function block(what: string): never {
  attempts.push(what);
  throw new Error(`prueba bloqueada: intentó salir a la red real (${what})`);
}

type AnyFn = (...args: unknown[]) => unknown;
const LOOKUPS = ["lookup", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCname", "resolveTxt"] as const;

const guardedFlag = (dns as unknown as { __minideckRedGuard?: boolean }).__minideckRedGuard;
if (!guardedFlag) {
  (dns as unknown as { __minideckRedGuard?: boolean }).__minideckRedGuard = true;
  const target = dns as unknown as Record<string, AnyFn>;
  const promises = dns.promises as unknown as Record<string, AnyFn>;
  for (const name of LOOKUPS) {
    for (const holder of [target, promises]) {
      const original = holder[name];
      if (typeof original !== "function") continue;
      holder[name] = function (this: unknown, ...args: unknown[]): unknown {
        const host = args[0];
        const local = host === "localhost" || (typeof host === "string" && isIP(host) !== 0 && isLoopback(host));
        if (!local) block(`dns.${name}(${typeof host === "string" ? host : "?"})`);
        return original.apply(this, args);
      };
    }
  }
  syncBuiltinESMExports();

  const originalConnect = Socket.prototype.connect;
  Socket.prototype.connect = function (this: Socket, ...args: unknown[]): Socket {
    let first = args[0];
    if (Array.isArray(first)) first = first[0];
    let host: unknown;
    let options: Record<string, unknown> | null = null;
    if (typeof first === "object" && first !== null) {
      options = first as Record<string, unknown>;
      // Un pipe con nombre (path) no es red.
      if (typeof options.path === "string") return (originalConnect as AnyFn).apply(this, args) as Socket;
      host = options.host ?? "localhost";
    } else {
      host = typeof args[1] === "string" ? args[1] : "localhost";
    }
    if (typeof host === "string" && isIP(host.replace(/^\[|\]$/g, "")) !== 0) {
      if (!isLoopback(host)) block(`conexión a ${host}`);
    } else if (options && typeof options.lookup === "function") {
      const lookup = options.lookup as AnyFn;
      options.lookup = (hostname: string, opts: unknown, callback: AnyFn) =>
        lookup(hostname, opts, (err: unknown, address: unknown, family: unknown) => {
          if (!err) {
            const list = Array.isArray(address) ? address.map((entry: { address: string }) => entry.address) : [address];
            for (const found of list) {
              if (typeof found !== "string" || !isLoopback(found)) {
                attempts.push(`conexión a ${String(found)} (vía lookup propio)`);
                callback(new Error("prueba bloqueada: dirección fuera de loopback"), address, family);
                return;
              }
            }
          }
          callback(err, address, family);
        });
    } else if (host !== "localhost") {
      // Sin lookup propio usaría el DNS del sistema, que ya está bloqueado salvo localhost.
      block(`conexión a ${String(host)}`);
    }
    return (originalConnect as AnyFn).apply(this, args) as Socket;
  } as typeof Socket.prototype.connect;
}

/** Solo para la prueba que verifica la guarda: vacía lo registrado. */
export function takeNetworkAttempts(): string[] {
  return attempts.splice(0);
}

afterEach(() => {
  const found = attempts.splice(0);
  expect(found, "alguna prueba intentó salir a la red real").toEqual([]);
});

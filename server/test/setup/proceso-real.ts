// Ninguna prueba puede lanzar un proceso real del equipo: las acciones usan un
// spawn falso inyectado. Esta guarda envuelve las siete formas de lanzar un
// proceso de node:child_process (spawn, spawnSync, exec, execSync, execFile,
// execFileSync, fork); si alguna se llama, falla ANTES de que el proceso
// arranque y hace fallar la prueba que lo pidió (aunque el código bajo prueba
// se trague el error).
//
// Lista permitida, una sola entrada: spawn() de este mismo node, sin shell,
// ejecutando un archivo de test/fixtures (el ffmpeg falso y el anfitrión de
// pruebas). Nunca un shell ni nada fuera del repo.
import childProcess, { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { isAbsolute, join, relative, resolve } from "node:path";
import { afterEach, expect } from "vitest";

export const GUARDED_APIS = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const;
export type GuardedApi = (typeof GUARDED_APIS)[number];

/** La única carpeta de la que se puede ejecutar algo. */
export const FIXTURES_DIR = join(import.meta.dirname, "..", "fixtures");

function insideFixtures(script: unknown): boolean {
  if (typeof script !== "string" || script.length === 0) return false;
  const rel = relative(FIXTURES_DIR, resolve(script));
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel) && existsSync(resolve(script));
}

/** true solo para: spawn(node de esta corrida, [archivo de test/fixtures, ...], sin shell). */
export function isAllowedProcess(api: string, command: unknown, args: unknown, options: unknown): boolean {
  if (api !== "spawn") return false;
  if (command !== process.execPath) return false;
  if (!Array.isArray(args) || !insideFixtures(args[0])) return false;
  const shell = (options as { shell?: unknown } | null | undefined)?.shell;
  return shell === undefined || shell === false;
}

const attempts: string[] = [];

function block(api: string, command: unknown): never {
  const what = typeof command === "string" ? command : "(comando no textual)";
  attempts.push(`${api}: ${what}`);
  throw new Error(`prueba bloqueada: intentó lanzar un proceso real con ${api}() (${what})`);
}

type AnyFn = (...args: unknown[]) => unknown;
const cp = childProcess as unknown as Record<GuardedApi, AnyFn & { guarded?: boolean }>;

if (!cp.spawn.guarded) {
  for (const api of GUARDED_APIS) {
    const original = cp[api];
    const guarded: AnyFn & { guarded?: boolean } = function (this: unknown, ...args: unknown[]): unknown {
      const [command, second, third] = args;
      // spawn(command, options) también vale: sin array de argumentos no hay nada permitido.
      const options = Array.isArray(second) ? third : second;
      if (!isAllowedProcess(api, command, second, options)) block(api, command);
      return original.apply(this, args);
    };
    guarded.guarded = true;
    cp[api] = guarded;
  }
  // Los import { spawn } from "node:child_process" ya resueltos pasan a ver las envolturas.
  syncBuiltinESMExports();

  // Segunda capa: todo proceso asíncrono (spawn, exec, execFile, fork) termina
  // en ChildProcess#spawn, aun si alguien guardó la función original.
  const proto = ChildProcess.prototype as unknown as { spawn: AnyFn };
  const originalSpawn = proto.spawn;
  proto.spawn = function (this: unknown, ...args: unknown[]): unknown {
    const options = args[0] as { file?: unknown; args?: unknown } | undefined;
    const argv = Array.isArray(options?.args) ? options.args.slice(1) : null;
    if (!isAllowedProcess("spawn", options?.file, argv, {})) block("ChildProcess.spawn", options?.file);
    return originalSpawn.apply(this, args);
  };
}

/** Solo para la prueba que verifica la guarda: vacía lo registrado. */
export function takeProcessAttempts(): string[] {
  return attempts.splice(0);
}

afterEach(() => {
  const found = attempts.splice(0);
  expect(found, "alguna prueba intentó lanzar un proceso real").toEqual([]);
});

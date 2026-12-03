// La guarda de test/setup/proceso-real.ts: ninguna prueba lanza un proceso
// real. Cada API se prueba con un comando inventado que no existe en ningún
// equipo; si la guarda fallara, lo peor que pasaría es un ENOENT.
import { exec, execFile, execFileSync, execSync, fork, spawn, spawnSync } from "node:child_process";
import viaDefault, * as viaNamespace from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FIXTURES_DIR, GUARDED_APIS, isAllowedProcess, takeProcessAttempts } from "./setup/proceso-real.ts";

/** No existe en ningún equipo y no lleva separadores: nunca resuelve a un archivo. */
const INVENTED = "minideck-comando-inventado-que-no-existe";
const FIXTURE = join(FIXTURES_DIR, "fake-ffmpeg.ts");

// Si una prueba de aquí falla a medias, lo anotado no debe ensuciar a la siguiente.
afterEach(() => void takeProcessAttempts());

const calls: Record<(typeof GUARDED_APIS)[number], () => unknown> = {
  spawn: () => spawn(INVENTED, ["x"]),
  spawnSync: () => spawnSync(INVENTED, ["x"]),
  exec: () => exec(INVENTED),
  execSync: () => execSync(INVENTED),
  execFile: () => execFile(INVENTED, ["x"]),
  execFileSync: () => execFileSync(INVENTED, ["x"]),
  fork: () => fork(INVENTED),
};

describe("guarda: ninguna prueba lanza un proceso real", () => {
  it.each(GUARDED_APIS)("%s se bloquea antes de arrancar y queda anotado", (api) => {
    expect(calls[api]).toThrow(`prueba bloqueada: intentó lanzar un proceso real con ${api}()`);
    expect(takeProcessAttempts()).toEqual([`${api}: ${INVENTED}`]);
  });

  it("aunque el código bajo prueba se trague el error, el intento queda anotado (y haría fallar la prueba)", () => {
    try {
      spawn(INVENTED);
    } catch {
      // tragado, como haría un catch del código bajo prueba
    }
    expect(takeProcessAttempts()).toHaveLength(1);
  });

  it("también por el namespace, por el default y por require", () => {
    const required = createRequire(import.meta.url)("node:child_process") as typeof viaNamespace;
    expect(() => viaNamespace.spawn(INVENTED)).toThrow(/prueba bloqueada/);
    expect(() => viaDefault.execFileSync(INVENTED)).toThrow(/prueba bloqueada/);
    expect(() => required.spawnSync(INVENTED)).toThrow(/prueba bloqueada/);
    expect(takeProcessAttempts()).toHaveLength(3);
  });

  it("segunda capa: un ChildProcess armado a mano tampoco arranca", () => {
    const child = new viaNamespace.ChildProcess() as unknown as { spawn(options: unknown): unknown; pid?: number };
    expect(() => child.spawn({ file: INVENTED, args: [INVENTED], stdio: "ignore" })).toThrow(/prueba bloqueada/);
    expect(child.pid).toBeUndefined();
    expect(takeProcessAttempts()).toEqual([`ChildProcess.spawn: ${INVENTED}`]);
  });

  it("lista permitida: solo spawn de este node, sin shell, con un archivo de test/fixtures", () => {
    const node = process.execPath;
    expect(isAllowedProcess("spawn", node, [FIXTURE, "--mode", "frames"], { shell: false })).toBe(true);
    expect(isAllowedProcess("spawn", node, [FIXTURE], undefined)).toBe(true);
    // Otra API, aunque sea node + fixtures.
    for (const api of GUARDED_APIS.filter((name) => name !== "spawn")) {
      expect(isAllowedProcess(api, node, [FIXTURE], {}), api).toBe(false);
    }
    // Con shell.
    expect(isAllowedProcess("spawn", node, [FIXTURE], { shell: true })).toBe(false);
    expect(isAllowedProcess("spawn", node, [FIXTURE], { shell: "cualquiera" })).toBe(false);
    // Otro programa, o node por nombre en vez de por su ruta.
    expect(isAllowedProcess("spawn", INVENTED, [FIXTURE], {})).toBe(false);
    expect(isAllowedProcess("spawn", "node", [FIXTURE], {})).toBe(false);
    // Node con algo que no es un archivo de fixtures: fuera de la carpeta, saliendo con "..", la carpeta misma, uno que no existe, una opción.
    expect(isAllowedProcess("spawn", node, [join(FIXTURES_DIR, "..", "helpers.ts")], {})).toBe(false);
    expect(isAllowedProcess("spawn", node, [join(FIXTURES_DIR, "..", "..", "src", "index.ts")], {})).toBe(false);
    expect(isAllowedProcess("spawn", node, [FIXTURES_DIR], {})).toBe(false);
    expect(isAllowedProcess("spawn", node, [join(FIXTURES_DIR, "no-existe.ts")], {})).toBe(false);
    expect(isAllowedProcess("spawn", node, ["-e", "0"], {})).toBe(false);
    expect(isAllowedProcess("spawn", node, ["--import", FIXTURE], {})).toBe(false);
    expect(isAllowedProcess("spawn", node, [], {})).toBe(false);
    expect(isAllowedProcess("spawn", node, undefined, {})).toBe(false);
  });

  it("node con un archivo fuera de test/fixtures, o con shell, se bloquea de verdad", () => {
    const outside = join(FIXTURES_DIR, "..", "no-existe-minideck.ts");
    expect(() => spawn(process.execPath, [outside])).toThrow(/prueba bloqueada/);
    expect(() => spawn(process.execPath, [FIXTURE], { shell: true })).toThrow(/prueba bloqueada/);
    expect(() => spawn(process.execPath, { stdio: "ignore" })).toThrow(/prueba bloqueada/);
    expect(takeProcessAttempts()).toHaveLength(3);
  });
});

// Errores de arranque sin rutas (S3): qué pasó, el archivo y el código; nunca
// la carpeta ni el usuario. node:fs falla a pedido con un mensaje como el de
// node (con la ruta completa). Todo en carpetas temporales y con runSync falso.
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUTTONS_FILE, CONFIG_FILE, MIGRATING_DIR, OBS_FILE } from "../src/data-files.ts";
import { main, start } from "../src/index.ts";
import type { StartOptions } from "../src/index.ts";
import { EXIT_MIGRATED, EXIT_MIGRATE_ERROR, migrate, realMigrateFs } from "../src/migrate.ts";
import type { MigrateFs } from "../src/migrate.ts";
import type { Platform } from "../src/platform/index.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";

/** Qué operación de node:fs falla, sobre qué nombre de archivo y con qué código. */
const inject = vi.hoisted(() => ({ fail: null as null | { op: string; name: string; code: string } }));

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  const wrap = (op: "readFileSync" | "writeFileSync" | "copyFileSync", target: number) =>
    ((...args: unknown[]) => {
      const fail = inject.fail;
      const path = String(args[target]);
      if (fail && fail.op === op && path.split(/[\\/]/).at(-1) === fail.name) {
        throw Object.assign(new Error(`${fail.code}: fallo de node, open '${path}'`), {
          code: fail.code,
          syscall: "open",
          path,
        });
      }
      return (actual[op] as (...a: unknown[]) => unknown)(...args);
    }) as never;
  const patched = {
    ...actual,
    readFileSync: wrap("readFileSync", 0),
    writeFileSync: wrap("writeFileSync", 0),
    copyFileSync: wrap("copyFileSync", 1),
  };
  return { ...patched, default: patched };
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  inject.fail = null;
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-arranque-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeWindows(): Platform {
  return createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    env: {},
    runSync: () => ({ status: 0 }),
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
    spawnPicker: () => {
      throw new Error("las pruebas no abren diálogos");
    },
  });
}

const CONFIG = (): string => JSON.stringify({ token: randomBytes(32).toString("hex"), panel: false, allowScreen: false });
const BUTTONS = JSON.stringify({ version: 2, profiles: [{ id: "general", name: "General", buttons: [] }] });

type Mode = "repo" | "instalado";

/** Programa y datos ficticios. En modo repo son la misma carpeta. */
function setup(mode: Mode) {
  const root = tempDir();
  const app = join(root, "programa");
  const data = mode === "repo" ? app : join(root, "datos");
  mkdirSync(app);
  if (mode === "instalado") mkdirSync(data);
  writeFileSync(join(app, "buttons.example.json"), BUTTONS);
  writeFileSync(join(data, CONFIG_FILE), CONFIG());
  writeFileSync(join(data, BUTTONS_FILE), BUTTONS);
  writeFileSync(join(data, OBS_FILE), JSON.stringify({ password: "clave-ficticia" }));
  const argv = mode === "repo" ? [] : ["--data-dir", data];
  return { root, app, data, argv };
}

/** main() con un start() espía que, si no se reemplaza, usa el start real en un puerto efímero. */
function boot(argv: string[], app: string, startFn?: (options: StartOptions) => unknown, fs?: MigrateFs) {
  const out: string[] = [];
  const err: string[] = [];
  const exits: number[] = [];
  const started: StartOptions[] = [];
  main(argv, {
    platform: fakeWindows(),
    appDir: app,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    exit: (code) => void exits.push(code),
    migrateFs: fs,
    run(options) {
      started.push(options);
      if (startFn) return startFn(options);
      const server: Server = start({
        ...options,
        print: (line) => out.push(line),
        printError: (line) => err.push(line),
        port: 0,
        listenHost: "127.0.0.1",
      });
      cleanups.push(() => void server.close());
      return server;
    },
  });
  return { out, err, exits, started };
}

function expectNoPaths(lines: string[], root: string): void {
  const text = lines.join("\n");
  expect(text).not.toContain(root);
  expect(text).not.toMatch(/[\\/]/);
  expect(text).not.toContain("fallo de node");
  expect(text).not.toContain("clave-ficticia");
}

const CODES = ["EPERM", "ENOENT", "EACCES"];

describe.each(["repo", "instalado"] as const)("errores de arranque sin rutas (modo %s)", (mode) => {
  it.each(CODES.flatMap((code) => [CONFIG_FILE, BUTTONS_FILE].map((name) => ({ code, name }))))(
    "$code al leer $name: no arranca y dice archivo y código",
    ({ code, name }) => {
      const { root, app, argv } = setup(mode);
      inject.fail = { op: "readFileSync", name, code };
      const r = boot(argv, app);
      expect(r.exits).toEqual([1]);
      expect(r.err).toEqual([`No se pudo arrancar: no se pudo leer ${name} (${code})`]);
      expectNoPaths(r.err, root);
    },
  );

  it.each(CODES)("%s al leer obs: OBS apagado con archivo y código", (code) => {
    const { root, app, argv } = setup(mode);
    inject.fail = { op: "readFileSync", name: OBS_FILE, code };
    const r = boot(argv, app);
    expect(r.exits).toEqual([]);
    expect(r.err).toEqual([`OBS apagado: no se pudo leer ${OBS_FILE} (${code})`]);
    expectNoPaths(r.err, root);
    expect(r.out.join("\n")).not.toContain(root);
  });

  it("al crear config o botones: archivo y código", () => {
    for (const [op, name] of [["writeFileSync", CONFIG_FILE], ["copyFileSync", BUTTONS_FILE]] as const) {
      const { root, app, data, argv } = setup(mode);
      rmSync(join(data, name));
      inject.fail = { op, name, code: "EACCES" };
      const r = boot(argv, app);
      expect(r.err).toEqual([`No se pudo arrancar: no se pudo crear ${name} (EACCES)`]);
      expectNoPaths(r.err, root);
      inject.fail = null;
    }
  });

  it("al migrar botones v1: archivo y código, sin la ruta", () => {
    const { root, app, data, argv } = setup(mode);
    writeFileSync(join(data, BUTTONS_FILE), JSON.stringify({ buttons: [] }));
    inject.fail = { op: "copyFileSync", name: "buttons.local.v1.bak.json", code: "EPERM" };
    const r = boot(argv, app);
    expect(r.err).toEqual([`No se pudo arrancar: ${BUTTONS_FILE}: no se pudo actualizar ${BUTTONS_FILE} (EPERM)`]);
    expectNoPaths(r.err, root);
  });

  it("un error de node no previsto: solo la operación y el código", () => {
    const { root, app, argv } = setup(mode);
    const r = boot(argv, app, () => {
      throw Object.assign(new Error(`EBUSY: resource busy, rmdir '${root}'`), { code: "EBUSY", syscall: "rmdir" });
    });
    expect(r.exits).toEqual([1]);
    expect(r.err).toEqual(["No se pudo arrancar: error del sistema en rmdir (EBUSY)"]);
  });
});

describe("migrar o arrancar", () => {
  function origin() {
    const { root, app } = setup("repo");
    const from = join(root, "origen");
    mkdirSync(from);
    writeFileSync(join(from, CONFIG_FILE), CONFIG());
    writeFileSync(join(from, BUTTONS_FILE), BUTTONS);
    return { root, app, from, to: join(root, "destino") };
  }

  it("con --migrate-from (bien o mal escrito, termine como termine) nunca llama a start()", () => {
    const { root, app, from, to } = origin();
    const cases: [string[], number][] = [
      [["--data-dir", to, "--migrate-from", from], EXIT_MIGRATED],
      [["--data-dir", to, "--migrate-from", from, "--pair", "--panel"], 3],
      [["--migrate-from", from], EXIT_MIGRATE_ERROR],
      [["--data-dir", to, "--migrate-from"], EXIT_MIGRATE_ERROR],
      [["--data-dir", to, `--migrate-from=${from}`], EXIT_MIGRATE_ERROR],
      [["--data-dir", join(root, "otro"), "--migrate-from", join(root, "no-existe")], EXIT_MIGRATE_ERROR],
    ];
    for (const [argv, code] of cases) {
      const r = boot(argv, app);
      expect(r.exits, argv.join(" ")).toEqual([code]);
      expect(r.started, argv.join(" ")).toEqual([]);
    }
  });

  it("sin --migrate-from llama a start() una vez y no sale", () => {
    const { app, to } = origin();
    const r = boot(["--data-dir", to, "--pair"], app, () => {});
    expect(r.started).toHaveLength(1);
    expect(r.started[0]).toMatchObject({ dir: to, appDir: app, pair: true, openPanel: false });
    expect(r.exits).toEqual([]);
  });

  it.each<[string, (path: string) => unknown]>([
    ["un Error sin código con la ruta", (path) => new TypeError(`algo raro en ${path}`)],
    ["un texto suelto", (path) => `algo raro en ${path}`],
    ["null", () => null],
    ["un código que es una ruta", (path) => ({ code: path, message: path })],
  ])("error inesperado dentro de migrate() (%s): código 1, sin ruta, origen intacto y sin config", (_what, thrown) => {
    for (const op of ["kind", "readFile", "writeNew", "fsync", "rename", "mkdir"] as const) {
      const { root, app, from, to } = origin();
      const before = readdirSync(from).map((name) => [name, readFileSync(join(from, name), "utf8")]);
      const fs: MigrateFs = {
        ...realMigrateFs,
        [op]: (path: string) => {
          throw thrown(path);
        },
      };
      const direct = migrate({ from, to, platform: fakeWindows(), warn: () => {}, fs });
      expect(direct.code, op).toBe(EXIT_MIGRATE_ERROR);
      expectNoPaths([direct.message], root);
      rmSync(to, { recursive: true, force: true });
      const r = boot(["--data-dir", to, "--migrate-from", from], app, undefined, fs);
      expect(r.exits, op).toEqual([EXIT_MIGRATE_ERROR]);
      expect(r.started, op).toEqual([]);
      expectNoPaths(r.err, root);
      expect(readdirSync(from).map((name) => [name, readFileSync(join(from, name), "utf8")])).toEqual(before);
      expect(readdirSync(root)).not.toContain(CONFIG_FILE);
      expect(() => readFileSync(join(to, CONFIG_FILE))).toThrow();
    }
  });

  it("la protección de la carpeta falla con un error de node: solo el código", () => {
    const { root, from, to } = origin();
    const platform: Platform = {
      ...fakeWindows(),
      preparePrivateDir(dir) {
        throw Object.assign(new Error(`EPERM: operation not permitted, mkdir '${dir}'`), { code: "EPERM", syscall: "mkdir" });
      },
    };
    const result = migrate({ from, to, platform, warn: () => {} });
    expect(result.code).toBe(EXIT_MIGRATE_ERROR);
    expect(result.message).toContain("EPERM");
    expectNoPaths([result.message], root);
    expect(() => readdirSync(join(to, MIGRATING_DIR))).toThrow();
  });
});

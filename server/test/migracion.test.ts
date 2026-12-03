// Migración del modo repo al modo instalado (--migrate-from). Todo en carpetas
// temporales con archivos *.local.json FICTICIOS creados aquí; icacls es
// siempre un runSync falso que solo registra. Nada toca el server/ real.
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadOrCreateConfig } from "../src/config.ts";
import {
  BUTTONS_FILE,
  BUTTONS_TMP_FILE,
  CONFIG_FILE,
  MIGRATED_FILES,
  MIGRATING_DIR,
  OBS_FILE,
  PANEL_BACKUP_FILE,
  PANEL_TMP_FILE,
  buttonsBackupName,
} from "../src/data-files.ts";
import { resolveDirs, runMigrate } from "../src/index.ts";
import {
  EXIT_MIGRATED,
  EXIT_MIGRATE_ERROR,
  EXIT_NOTHING_TO_MIGRATE,
  migrate,
  realMigrateFs,
} from "../src/migrate.ts";
import type { MigrateFs } from "../src/migrate.ts";
import type { Platform } from "../src/platform/index.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";

const ACCOUNT = "EQUIPO-DE-PRUEBA\\usuario-de-prueba";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-migra-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Run {
  command: string;
  args: string[];
}

function fakeWindows() {
  const runs: Run[] = [];
  const platform = createWindowsPlatform({
    account: ACCOUNT,
    env: {},
    runSync: (command, args) => {
      runs.push({ command, args });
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

const dirGrant = (dir: string): Run[] => [
  { command: "icacls.exe", args: [dir, "/grant:r", `${ACCOUNT}:(OI)(CI)F`] },
  { command: "icacls.exe", args: [dir, "/inheritance:r"] },
];
const fileGrant = (file: string): Run[] => [
  { command: "icacls.exe", args: [file, "/grant:r", `${ACCOUNT}:F`] },
  { command: "icacls.exe", args: [file, "/inheritance:r"] },
];

/** Archivos de la lista que tiene el origen de prueba. */
const ORIGIN_LISTED = [
  CONFIG_FILE,
  BUTTONS_FILE,
  OBS_FILE,
  PANEL_BACKUP_FILE,
  buttonsBackupName(1),
  buttonsBackupName(2),
];

/** Carpeta "server/" de mentira: archivos de la lista y otros que no se migran. */
function makeOrigin(root: string, name = "origen"): { dir: string; token: string } {
  const dir = join(root, name);
  mkdirSync(dir);
  const token = randomBytes(32).toString("hex");
  writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ port: 47800, token, allowShell: false }, null, 2) + "\n");
  writeFileSync(join(dir, BUTTONS_FILE), JSON.stringify({ version: 2, profiles: [] }) + "\n");
  writeFileSync(join(dir, OBS_FILE), JSON.stringify({ password: "clave-ficticia" }));
  writeFileSync(join(dir, PANEL_BACKUP_FILE), "respaldo panel");
  writeFileSync(join(dir, buttonsBackupName(1)), "respaldo v1");
  // Binario a propósito: la copia es de bytes, no de texto.
  writeFileSync(join(dir, buttonsBackupName(2)), Buffer.from([0, 255, 0xc3, 0x28, 10]));
  // Fuera de la lista: nunca se copian.
  writeFileSync(join(dir, "buttons.example.json"), "{}");
  writeFileSync(join(dir, BUTTONS_TMP_FILE), "temporal");
  writeFileSync(join(dir, PANEL_TMP_FILE), "temporal panel");
  writeFileSync(join(dir, "package.json"), "{}");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "index.ts"), "// nada");
  return { dir, token };
}

interface Entry {
  sha: string;
  mtimeMs: number;
}

/** Árbol completo: ruta relativa -> hash y mtime de cada archivo ("<dir>" para carpetas). */
function tree(dir: string): Record<string, Entry | "<dir>"> {
  const out: Record<string, Entry | "<dir>"> = {};
  if (!existsSync(dir)) return out;
  const walk = (current: string, prefix: string): void => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const stat = statSync(path);
      if (stat.isDirectory()) {
        out[rel] = "<dir>";
        walk(path, rel);
      } else {
        out[rel] = { sha: sha(readFileSync(path)), mtimeMs: stat.mtimeMs };
      }
    }
  };
  walk(dir, "");
  return out;
}

const sha = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

/** Deja todos los mtime en el pasado: así un archivo reescrito se nota. */
function ageAll(dir: string): void {
  const past = new Date(Date.now() - 3_600_000);
  for (const name of readdirSync(dir, { recursive: true }) as string[]) utimesSync(join(dir, name), past, past);
}

function tokenOf(dir: string): string {
  return (JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8")) as { token: string }).token;
}

/** El destino tiene exactamente los archivos de la lista del origen, byte a byte. */
function expectComplete(from: string, to: string): void {
  for (const name of ORIGIN_LISTED) {
    expect(readFileSync(join(to, name)).equals(readFileSync(join(from, name))), name).toBe(true);
  }
  expect(readdirSync(to).sort()).toEqual([...ORIGIN_LISTED].sort());
}

function expectClean(message: string, ...secrets: string[]): void {
  for (const secret of secrets) expect(message).not.toContain(secret);
  expect(message).not.toContain("clave-ficticia");
}

describe("migración: caso feliz", () => {
  it("token igual (hash), config idéntica byte a byte y solo archivos de la lista", () => {
    const root = tempDir();
    const { dir: from, token } = makeOrigin(root);
    const to = join(root, "AppData", "MiniDeck");
    const { platform } = fakeWindows();
    const result = migrate({ from, to, platform, warn: () => {} });
    expect(result.code).toBe(EXIT_MIGRATED);
    expect(sha(tokenOf(to))).toBe(sha(token));
    expect(readFileSync(join(to, CONFIG_FILE)).equals(readFileSync(join(from, CONFIG_FILE)))).toBe(true);
    expectComplete(from, to);
    expect(existsSync(join(to, MIGRATING_DIR))).toBe(false);
    expectClean(result.message, token, root);
  });

  it("origen intacto: bytes y mtime iguales, y ninguna llamada a icacls sobre el origen", () => {
    const root = tempDir();
    const { dir: from } = makeOrigin(root);
    ageAll(from);
    const before = tree(from);
    const to = join(root, "datos");
    const { platform, runs } = fakeWindows();
    expect(migrate({ from, to, platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expect(tree(from)).toEqual(before);
    expect(runs.filter((run) => run.args[0]!.toLowerCase().startsWith(from.toLowerCase()))).toEqual([]);
  });

  it("protección: carpeta primero, config por writePrivateFile, el resto sin ACL propia; sin copyFile", () => {
    const root = tempDir();
    const { dir: from } = makeOrigin(root);
    const to = join(root, "datos");
    const { platform, runs } = fakeWindows();
    const writes: string[] = [];
    const spied: Platform = {
      ...platform,
      writePrivateFile(file, data, warn) {
        writes.push(basename(file));
        platform.writePrivateFile(file, data, warn);
      },
    };
    expect(migrate({ from, to, platform: spied, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    // La carpeta se protege antes de crear nada dentro; solo config tiene ACL propia.
    expect(runs).toEqual([...dirGrant(to), ...fileGrant(join(to, MIGRATING_DIR, CONFIG_FILE))]);
    expect(writes).toEqual([CONFIG_FILE]);
    // Ni el fs de la migración ni su código tienen forma de copiar con permisos.
    expect(Object.keys(realMigrateFs).some((key) => /copy/i.test(key))).toBe(false);
    const source = readFileSync(join(import.meta.dirname, "..", "src", "migrate.ts"), "utf8");
    expect(source).not.toMatch(/copyFile|cpSync|\bcp\(/);
  });
});

describe("migración: estados del destino", () => {
  it("E1: config en el destino y sin .migrando: código 3, nada cambia (bytes y mtime) y sin icacls", () => {
    const root = tempDir();
    const { dir: from } = makeOrigin(root);
    const to = join(root, "datos");
    mkdirSync(to);
    writeFileSync(join(to, CONFIG_FILE), JSON.stringify({ token: "f".repeat(64) }));
    writeFileSync(join(to, BUTTONS_FILE), "otros botones");
    ageAll(to);
    const before = tree(to);
    const { platform, runs } = fakeWindows();
    const result = migrate({ from, to, platform, warn: () => {} });
    expect(result.code).toBe(EXIT_NOTHING_TO_MIGRATE);
    expect(tree(to)).toEqual(before);
    expect(runs).toEqual([]);
  });

  it("E2: config y .migrando en el destino: borra .migrando y devuelve 0, sin mirar el origen", () => {
    const root = tempDir();
    const { dir: from } = makeOrigin(root);
    // El origen cambió después: igual no se compara ni se copia nada.
    writeFileSync(join(from, BUTTONS_FILE), "botones nuevos del origen");
    const to = join(root, "datos");
    mkdirSync(join(to, MIGRATING_DIR), { recursive: true });
    writeFileSync(join(to, CONFIG_FILE), JSON.stringify({ token: "e".repeat(64) }));
    writeFileSync(join(to, BUTTONS_FILE), "botones migrados");
    writeFileSync(join(to, MIGRATING_DIR, OBS_FILE), "sobrante");
    ageAll(to);
    const keep = tree(to);
    const { platform, runs } = fakeWindows();
    expect(migrate({ from, to, platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expect(existsSync(join(to, MIGRATING_DIR))).toBe(false);
    const after = tree(to);
    for (const name of [CONFIG_FILE, BUTTONS_FILE]) expect(after[name]).toEqual(keep[name]);
    expect(runs).toEqual([]);
  });

  it("E2: .migrando con algo ajeno, o que es un junction: error y no se borra nada", () => {
    const root = tempDir();
    const { dir: from } = makeOrigin(root);
    const foreign = join(root, "ajeno");
    mkdirSync(join(foreign, MIGRATING_DIR), { recursive: true });
    writeFileSync(join(foreign, CONFIG_FILE), "{}");
    writeFileSync(join(foreign, MIGRATING_DIR, "foto.jpg"), "x");

    const linked = join(root, "enlazado");
    const target = join(root, "otra-carpeta");
    mkdirSync(linked);
    mkdirSync(target);
    writeFileSync(join(target, BUTTONS_FILE), "no es de la migración");
    writeFileSync(join(linked, CONFIG_FILE), "{}");
    symlinkSync(target, join(linked, MIGRATING_DIR), "junction");

    for (const to of [foreign, linked]) {
      const before = tree(to);
      const targetBefore = tree(target);
      const { platform, runs } = fakeWindows();
      const result = migrate({ from, to, platform, warn: () => {} });
      expect(result.code, to).toBe(EXIT_MIGRATE_ERROR);
      expect(tree(to)).toEqual(before);
      expect(tree(target)).toEqual(targetBefore);
      expect(runs).toEqual([]);
      expectClean(result.message, root);
    }
  });

  it("E3: .migrando sin config: lo del intento anterior se reemplaza con la copia nueva del origen", () => {
    const root = tempDir();
    const { dir: from } = makeOrigin(root);
    const to = join(root, "datos");
    mkdirSync(join(to, MIGRATING_DIR), { recursive: true });
    // Intento anterior: buttons ya movido (viejo), otro a medio escribir dentro de .migrando.
    writeFileSync(join(to, BUTTONS_FILE), "botones del intento anterior");
    writeFileSync(join(to, MIGRATING_DIR, OBS_FILE), "obs viejo");
    writeFileSync(join(to, MIGRATING_DIR, CONFIG_FILE), JSON.stringify({ token: "d".repeat(64) }));
    const { platform } = fakeWindows();
    expect(migrate({ from, to, platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expectComplete(from, to);
  });

  it("E4: archivo idéntico se salta (no se reescribe); distinto: error con el nombre y cómo resolverlo", () => {
    const root = tempDir();
    const { dir: from } = makeOrigin(root);
    const same = join(root, "igual");
    mkdirSync(same);
    writeFileSync(join(same, BUTTONS_FILE), readFileSync(join(from, BUTTONS_FILE)));
    ageAll(same);
    const sameBefore = tree(same)[BUTTONS_FILE];
    expect(migrate({ from, to: same, platform: fakeWindows().platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expect(tree(same)[BUTTONS_FILE]).toEqual(sameBefore);
    expectComplete(from, same);

    const differs = join(root, "distinto");
    mkdirSync(differs);
    writeFileSync(join(differs, OBS_FILE), "clave-ficticia-distinta");
    ageAll(differs);
    const before = tree(differs);
    const { platform, runs } = fakeWindows();
    const result = migrate({ from, to: differs, platform, warn: () => {} });
    expect(result.code).toBe(EXIT_MIGRATE_ERROR);
    expect(result.message).toContain(OBS_FILE);
    expect(result.message).toMatch(/muév/i);
    expectClean(result.message, root, "distinta");
    expect(tree(differs)).toEqual(before);
    expect(runs).toEqual([]);
  });
});

/** fs real con un fallo inyectado en un paso y un archivo. */
function faulty(step: "write" | "fsync" | "compare" | "rename" | "cleanup", name: string): MigrateFs {
  const boom = (): never => {
    throw Object.assign(new Error(`EIO: fallo inyectado, ${name}`), { code: "EIO" });
  };
  const staged = (path: string) => basename(dirname(path)) === MIGRATING_DIR && basename(path) === name;
  return {
    ...realMigrateFs,
    writeNew(path, data) {
      if (step === "write" && staged(path)) boom();
      realMigrateFs.writeNew(path, data);
    },
    fsync(path) {
      if (step === "fsync" && staged(path)) boom();
      realMigrateFs.fsync(path);
    },
    readFile(path) {
      const data = realMigrateFs.readFile(path);
      // La copia leída de vuelta no coincide (disco que miente).
      if (step === "compare" && staged(path)) return Buffer.concat([data, Buffer.from("x")]);
      return data;
    },
    rename(from, to) {
      if (step === "rename" && basename(to) === name && basename(dirname(to)) !== MIGRATING_DIR) boom();
      realMigrateFs.rename(from, to);
    },
    removeDir(path) {
      if (step === "cleanup") boom();
      realMigrateFs.removeDir(path);
    },
  };
}

/** Plataforma cuya escritura privada (solo config) falla. */
function failingPrivateWrite(platform: Platform): Platform {
  return {
    ...platform,
    writePrivateFile() {
      throw Object.assign(new Error("EIO: fallo inyectado"), { code: "EIO" });
    },
  };
}

describe("migración: cortes a mitad (fallo inyectado en cada paso)", () => {
  const cases: { step: "write" | "fsync" | "compare" | "rename"; name: string }[] = [];
  for (const step of ["write", "fsync", "compare", "rename"] as const) {
    for (const name of ORIGIN_LISTED) cases.push({ step, name });
  }

  it.each(cases)("$step de $name: nunca config sin el resto, origen intacto, arranque bloqueado y reintento completo", ({ step, name }) => {
    const root = tempDir();
    const { dir: from, token } = makeOrigin(root);
    ageAll(from);
    const originBefore = tree(from);
    const to = join(root, "datos");
    const { platform } = fakeWindows();
    const usePlatform = step === "write" && name === CONFIG_FILE ? failingPrivateWrite(platform) : platform;
    const result = migrate({ from, to, platform: usePlatform, warn: () => {}, fs: faulty(step, name) });
    expect(result.code).toBe(EXIT_MIGRATE_ERROR);
    expect(result.message).toContain(name);
    expectClean(result.message, token, root, "EIO: fallo");
    // Config solo si ya está todo (config va al último).
    expect(existsSync(join(to, CONFIG_FILE))).toBe(false);
    expect(tree(from)).toEqual(originBefore);
    expect(existsSync(join(to, MIGRATING_DIR))).toBe(true);

    // Un arranque posterior no crea token: falla por .migrando.
    const boot = fakeWindows();
    expect(() => resolveDirs(["--data-dir", to], boot.platform, join(root, "programa"), () => {})).toThrow(
      /migración a medias/,
    );
    expect(boot.runs).toEqual([]);
    expect(() => loadOrCreateConfig(to, boot.platform)).toThrow(/migración a medias/);
    expect(existsSync(join(to, CONFIG_FILE))).toBe(false);

    // El reintento termina bien y con el mismo token.
    expect(migrate({ from, to, platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expectComplete(from, to);
    expect(sha(tokenOf(to))).toBe(sha(token));
    expect(tree(from)).toEqual(originBefore);
  });

  it("corte al borrar .migrando (config ya movida): error, arranque bloqueado; reintento = E2 y 0", () => {
    const root = tempDir();
    const { dir: from, token } = makeOrigin(root);
    const to = join(root, "datos");
    const { platform } = fakeWindows();
    const result = migrate({ from, to, platform, warn: () => {}, fs: faulty("cleanup", MIGRATING_DIR) });
    expect(result.code).toBe(EXIT_MIGRATE_ERROR);
    expect(existsSync(join(to, MIGRATING_DIR))).toBe(true);
    expect(sha(tokenOf(to))).toBe(sha(token));
    expect(() => resolveDirs(["--data-dir", to], fakeWindows().platform, join(root, "programa"), () => {})).toThrow(
      /migración a medias/,
    );
    expect(migrate({ from, to, platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expect(existsSync(join(to, MIGRATING_DIR))).toBe(false);
    expectComplete(from, to);
  });

  it("caso que motivó E3: corte tras mover buttons y antes de config, buttons cambia en el origen, reintento", () => {
    const root = tempDir();
    const { dir: from, token } = makeOrigin(root);
    const to = join(root, "datos");
    const { platform } = fakeWindows();
    expect(migrate({ from, to, platform, warn: () => {}, fs: faulty("rename", CONFIG_FILE) }).code).toBe(EXIT_MIGRATE_ERROR);
    expect(existsSync(join(to, BUTTONS_FILE))).toBe(true);
    expect(existsSync(join(to, CONFIG_FILE))).toBe(false);

    writeFileSync(join(from, BUTTONS_FILE), JSON.stringify({ version: 2, profiles: [], cambiado: true }) + "\n");
    expect(migrate({ from, to, platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expect(readFileSync(join(to, BUTTONS_FILE), "utf8")).toContain("cambiado");
    expect(readFileSync(join(to, CONFIG_FILE)).equals(readFileSync(join(from, CONFIG_FILE)))).toBe(true);
    expect(sha(tokenOf(to))).toBe(sha(token));
    expectComplete(from, to);
  });

  it("si falla crear .migrando no queda nada en el destino", () => {
    const root = tempDir();
    const { dir: from } = makeOrigin(root);
    const to = join(root, "datos");
    const fs: MigrateFs = {
      ...realMigrateFs,
      mkdir() {
        throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      },
    };
    expect(migrate({ from, to, platform: fakeWindows().platform, warn: () => {}, fs }).code).toBe(EXIT_MIGRATE_ERROR);
    expect(readdirSync(to)).toEqual([]);
  });
});

describe("migración: origen inválido", () => {
  it("sin config, config inválida, inexistente, archivo o entrada de la lista que no es archivo: error y nada se crea", () => {
    const root = tempDir();
    const cases: string[] = [];

    const noConfig = join(root, "sin-config");
    mkdirSync(noConfig);
    writeFileSync(join(noConfig, BUTTONS_FILE), "{}");
    cases.push(noConfig);

    const badJson = join(root, "json-roto");
    mkdirSync(badJson);
    writeFileSync(join(badJson, CONFIG_FILE), "{ token: clave-ficticia");
    cases.push(badJson);

    const shortToken = join(root, "token-corto");
    mkdirSync(shortToken);
    writeFileSync(join(shortToken, CONFIG_FILE), JSON.stringify({ token: "corto" }));
    cases.push(shortToken);

    cases.push(join(root, "no-existe"));

    const file = join(root, "archivo");
    writeFileSync(file, "x");
    cases.push(file);

    const { dir: dirAsButtons } = makeOrigin(root, "botones-carpeta");
    rmSync(join(dirAsButtons, BUTTONS_FILE));
    mkdirSync(join(dirAsButtons, BUTTONS_FILE));
    cases.push(dirAsButtons);

    // Un respaldo que es un junction hacia otra cosa: nunca se sigue.
    const { dir: linkedBackup } = makeOrigin(root, "respaldo-enlazado");
    const elsewhere = join(root, "secreto");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(linkedBackup, buttonsBackupName(3)), "junction");
    cases.push(linkedBackup);

    for (const from of cases) {
      const to = join(root, `destino-${basename(from)}`);
      const { platform, runs } = fakeWindows();
      const result = migrate({ from, to, platform, warn: () => {} });
      expect(result.code, from).toBe(EXIT_MIGRATE_ERROR);
      expect(existsSync(to), from).toBe(false);
      expect(runs).toEqual([]);
      expectClean(result.message, root);
    }
  });
});

describe("migración: argumentos y rutas (runMigrate)", () => {
  function setup() {
    const root = tempDir();
    const app = join(root, "programa");
    mkdirSync(app);
    const { dir: from } = makeOrigin(root);
    return { root, app, from };
  }

  function run(argv: string[], app: string) {
    const { platform, runs } = fakeWindows();
    const out: string[] = [];
    const err: string[] = [];
    const code = runMigrate(argv, platform, app, (line) => out.push(line), (line) => err.push(line));
    return { code, runs, out, err };
  }

  it("caso feliz: código 0 y no arranca nada", () => {
    const { root, app, from } = setup();
    const to = join(root, "datos");
    const r = run(["--data-dir", to, "--migrate-from", from], app);
    expect(r.code).toBe(EXIT_MIGRATED);
    expectComplete(from, to);
    expectClean([...r.out, ...r.err].join("\n"), root, tokenOf(to));
    expect(run(["--data-dir", to, "--migrate-from", from], app).code).toBe(EXIT_NOTHING_TO_MIGRATE);
  });

  it("relativas, mal formadas, iguales, una dentro de otra o por junction: error sin crear nada", () => {
    const { root, app, from } = setup();
    const to = join(root, "datos");
    const linkToFrom = join(root, "atajo-origen");
    symlinkSync(from, linkToFrom, "junction");
    const existingDest = join(root, "destino-existente");
    mkdirSync(existingDest);
    const linkToDest = join(root, "atajo-destino");
    symlinkSync(existingDest, linkToDest, "junction");

    const cases: string[][] = [
      ["--migrate-from", from],
      ["--data-dir", to, "--migrate-from"],
      ["--data-dir", to, "--migrate-from", "--pair"],
      ["--data-dir", to, `--migrate-from=${from}`],
      ["--data-dir", to, "--migrate-from", from, "--migrate-from", from],
      ["--data-dir", to, "--migrate-from", "origen-relativo-minideck"],
      ["--data-dir", to, "--migrate-from", "\\\\servidor\\recurso\\server"],
      ["--data-dir", "destino-relativo-minideck", "--migrate-from", from],
      ["--data-dir", from, "--migrate-from", from],
      ["--data-dir", from.toUpperCase(), "--migrate-from", from],
      ["--data-dir", join(from, "datos"), "--migrate-from", from],
      ["--data-dir", join(from, "src"), "--migrate-from", from],
      ["--data-dir", join(linkToFrom, "datos"), "--migrate-from", from],
      ["--data-dir", existingDest, "--migrate-from", join(existingDest, "dentro")],
      ["--data-dir", existingDest, "--migrate-from", join(linkToDest, "dentro")],
      ["--data-dir", to, "--migrate-from", linkToFrom],
      ["--data-dir", linkToDest, "--migrate-from", from],
      ["--data-dir", join(app, "datos"), "--migrate-from", from],
    ];
    mkdirSync(join(existingDest, "dentro"));
    writeFileSync(join(existingDest, "dentro", CONFIG_FILE), JSON.stringify({ token: "c".repeat(64) }));
    const fromBefore = tree(from);
    const destBefore = tree(existingDest);
    for (const argv of cases) {
      const r = run(argv, app);
      expect(r.code, argv.join(" ")).toBe(EXIT_MIGRATE_ERROR);
      expect(r.runs, argv.join(" ")).toEqual([]);
      expectClean(r.err.join("\n"), root);
    }
    expect(existsSync(to)).toBe(false);
    expect(existsSync(join(from, "datos"))).toBe(false);
    expect(existsSync(resolve("destino-relativo-minideck"))).toBe(false);
    expect(tree(from)).toEqual(fromBefore);
    expect(tree(existingDest)).toEqual(destBefore);
    expect(readdirSync(app)).toEqual([]);
  });
});

describe("arranque con una migración a medias", () => {
  it("no arranca, no protege ni crea config, y dice cómo resolverlo", () => {
    const root = tempDir();
    const to = join(root, "datos");
    mkdirSync(join(to, MIGRATING_DIR), { recursive: true });
    const { platform, runs } = fakeWindows();
    let message = "";
    try {
      resolveDirs(["--data-dir", to], platform, join(root, "programa"), () => {});
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/migración a medias/);
    expect(message).toContain("--migrate-from");
    expect(message).not.toContain(root);
    expect(runs).toEqual([]);
    expect(readdirSync(to)).toEqual([MIGRATING_DIR]);
  });

  it("loadOrCreateConfig nunca genera un token si hay .migrando", () => {
    const root = tempDir();
    mkdirSync(join(root, MIGRATING_DIR));
    expect(() => loadOrCreateConfig(root, fakeWindows().platform)).toThrow(/migración a medias/);
    expect(existsSync(join(root, CONFIG_FILE))).toBe(false);
  });

  it("la lista migra config al último y nunca temporales ni el ejemplo", () => {
    expect(MIGRATED_FILES.at(-1)).toBe(CONFIG_FILE);
    for (const name of [BUTTONS_TMP_FILE, PANEL_TMP_FILE, "buttons.example.json"]) {
      expect(MIGRATED_FILES).not.toContain(name);
    }
  });
});

describe("migración: revisión adversarial", () => {
  /** Junction cuyo destino ya no existe. */
  function brokenJunction(root: string, at: string): void {
    const gone = join(root, "ya-no-existe");
    mkdirSync(gone);
    symlinkSync(gone, at, "junction");
    rmSync(gone, { recursive: true });
  }

  it(".migrando como junction roto: el arranque no genera token (ni por resolveDirs ni por loadOrCreateConfig)", () => {
    const root = tempDir();
    const to = join(root, "datos");
    mkdirSync(to);
    brokenJunction(root, join(to, MIGRATING_DIR));
    const { platform, runs } = fakeWindows();
    expect(() => resolveDirs(["--data-dir", to], platform, join(root, "programa"), () => {})).toThrow();
    expect(runs).toEqual([]);
    expect(() => loadOrCreateConfig(to, platform)).toThrow(/migración a medias/);
    expect(existsSync(join(to, CONFIG_FILE))).toBe(false);
  });

  it(".migrando como junction roto con config: migrar da error y no sigue el enlace", () => {
    const root = tempDir();
    const { dir: from } = makeOrigin(root);
    const to = join(root, "datos");
    mkdirSync(to);
    writeFileSync(join(to, CONFIG_FILE), "{}");
    brokenJunction(root, join(to, MIGRATING_DIR));
    const r = migrate({ from, to, platform: fakeWindows().platform, warn: () => {} });
    expect(r.code).toBe(EXIT_MIGRATE_ERROR);
    expectClean(r.message, root);
  });

  it("E3: un archivo del destino que el origen ya no tiene se deja como está (no se borra nada)", () => {
    const root = tempDir();
    const { dir: from } = makeOrigin(root);
    rmSync(join(from, OBS_FILE));
    const to = join(root, "datos");
    mkdirSync(join(to, MIGRATING_DIR), { recursive: true });
    writeFileSync(join(to, OBS_FILE), "obs del intento anterior");
    expect(migrate({ from, to, platform: fakeWindows().platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expect(readFileSync(join(to, OBS_FILE), "utf8")).toBe("obs del intento anterior");
    expect(readFileSync(join(to, CONFIG_FILE)).equals(readFileSync(join(from, CONFIG_FILE)))).toBe(true);
  });

  it("E4: un archivo de la lista que en el destino es un junction: error, no se sigue ni se toca", () => {
    const root = tempDir();
    const { dir: from } = makeOrigin(root);
    const to = join(root, "datos");
    mkdirSync(to);
    const target = join(root, "otra");
    mkdirSync(target);
    writeFileSync(join(target, "dentro.txt"), "no tocar");
    symlinkSync(target, join(to, BUTTONS_FILE), "junction");
    const targetBefore = tree(target);
    const { platform, runs } = fakeWindows();
    const r = migrate({ from, to, platform, warn: () => {} });
    expect(r.code).toBe(EXIT_MIGRATE_ERROR);
    expect(r.message).toContain(BUTTONS_FILE);
    expect(tree(target)).toEqual(targetBefore);
    expect(existsSync(join(to, MIGRATING_DIR))).toBe(false);
    expect(runs).toEqual([]);
  });

  it("error inesperado de node con la ruta en el mensaje: solo sale el código", () => {
    const root = tempDir();
    const { dir: from } = makeOrigin(root);
    const to = join(root, "datos");
    for (const op of ["kind", "readFile", "list"] as const) {
      const fs: MigrateFs = {
        ...realMigrateFs,
        [op]: (path: string) => {
          throw Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: "EACCES" });
        },
      };
      const r = migrate({ from, to, platform: fakeWindows().platform, warn: () => {}, fs });
      expect(r.code, op).toBe(EXIT_MIGRATE_ERROR);
      expectClean(r.message, root, "permission denied");
    }
  });

  it("el origen cambia entre leer y comparar: se compara contra lo leído, nunca contra el origen vivo", () => {
    const root = tempDir();
    const { dir: from, token } = makeOrigin(root);
    const to = join(root, "datos");
    let changed = false;
    const fs: MigrateFs = {
      ...realMigrateFs,
      writeNew(path, data) {
        // Durante la escritura alguien guarda botones en el repo.
        if (!changed) writeFileSync(join(from, BUTTONS_FILE), "cambio a mitad");
        changed = true;
        realMigrateFs.writeNew(path, data);
      },
    };
    expect(migrate({ from, to, platform: fakeWindows().platform, warn: () => {}, fs }).code).toBe(EXIT_MIGRATED);
    // Lo copiado es una foto coherente del momento de la lectura y el token es el mismo.
    expect(readFileSync(join(to, BUTTONS_FILE), "utf8")).not.toBe("cambio a mitad");
    expect(sha(tokenOf(to))).toBe(sha(token));
  });
});

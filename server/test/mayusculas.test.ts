// La guarda de carpeta ajena y la migración comparan los nombres de la lista
// igual: sin distinguir mayúsculas en Windows y macOS, distinguiéndolas en
// Linux. Carpetas temporales, runSync falso y fs falso para macOS y Linux.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadOrCreateConfig } from "../src/config.ts";
import { BUTTONS_FILE, CONFIG_FILE, MIGRATING_DIR } from "../src/data-files.ts";
import { resolveDirs } from "../src/index.ts";
import { EXIT_MIGRATED, EXIT_NOTHING_TO_MIGRATE, migrate } from "../src/migrate.ts";
import { createLinuxPlatform } from "../src/platform/linux.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import type { DirFs } from "../src/platform/posix.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-mayus-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const fakeWindows = () =>
  createWindowsPlatform({ account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba", env: {}, runSync: () => ({ status: 0 }) });

const config = (token: string): string => JSON.stringify({ token }) + "\n";

function origin(root: string): string {
  const from = join(root, "origen");
  mkdirSync(from);
  writeFileSync(join(from, CONFIG_FILE), config(randomBytes(32).toString("hex")));
  writeFileSync(join(from, BUTTONS_FILE), "botones del origen");
  return from;
}

// Usan el disco temporal con la plataforma Windows: necesitan su sistema de archivos.
describe.runIf(createWindowsPlatform().localPath(tmpdir()) !== null)("mayúsculas en Windows", () => {
  it("destino con Config.local.json: la migración dice que ya hay config y el arranque usa esa", () => {
    const root = tempDir();
    const from = origin(root);
    const to = join(root, "datos");
    mkdirSync(to);
    const token = randomBytes(32).toString("hex");
    writeFileSync(join(to, "Config.local.json"), config(token));
    expect(migrate({ from, to, platform: fakeWindows(), warn: () => {} }).code).toBe(EXIT_NOTHING_TO_MIGRATE);
    const dirs = resolveDirs(["--data-dir", to], fakeWindows(), join(root, "programa"), () => {});
    const loaded = loadOrCreateConfig(dirs.dataDir, fakeWindows());
    expect(loaded.created).toBe(false);
    expect(loaded.config.token).toBe(token);
    expect(readdirSync(to)).toEqual(["Config.local.json"]);
  });

  it("Buttons.local.json en .migrando: la migración lo reemplaza y termina", () => {
    const root = tempDir();
    const from = origin(root);
    const to = join(root, "datos");
    mkdirSync(join(to, MIGRATING_DIR), { recursive: true });
    writeFileSync(join(to, MIGRATING_DIR, "Buttons.local.json"), "intento anterior");
    expect(migrate({ from, to, platform: fakeWindows(), warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expect(existsSync(join(to, MIGRATING_DIR))).toBe(false);
    expect(readFileSync(join(to, BUTTONS_FILE), "utf8")).toBe("botones del origen");
  });

  it("E2 con .Migrando y Buttons.local.json: se limpia y el arranque queda libre", () => {
    const root = tempDir();
    const from = origin(root);
    const to = join(root, "datos");
    mkdirSync(join(to, ".Migrando"), { recursive: true });
    writeFileSync(join(to, ".Migrando", "Buttons.local.json"), "sobrante");
    writeFileSync(join(to, "Config.local.json"), config(randomBytes(32).toString("hex")));
    expect(() => fakeWindows().preparePrivateDir(to, () => {})).not.toThrow();
    expect(migrate({ from, to, platform: fakeWindows(), warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expect(readdirSync(to)).toEqual(["Config.local.json"]);
  });

  it("un nombre ajeno sigue siendo ajeno", () => {
    const root = tempDir();
    writeFileSync(join(root, "Config.local.json.txt"), "x");
    expect(() => fakeWindows().preparePrivateDir(root, () => {})).toThrow(/no son de MiniDeck/);
  });
});

/** Disco POSIX falso: la carpeta /datos con las entradas dadas ("x/" es carpeta). */
function dirFs(entries: string[]): DirFs {
  const dirs = new Set(["/datos", ...entries.filter((e) => e.endsWith("/")).map((e) => `/datos/${e.slice(0, -1)}`)]);
  const all = entries.map((e) => `/datos/${e.replace(/\/$/, "")}`);
  return {
    lstatSync: (path) => ({
      mode: 0o700,
      isDirectory: () => dirs.has(path),
      isFile: () => !dirs.has(path),
      isSymbolicLink: () => false,
    }),
    readdirSync: (dir) => all.filter((p) => p.slice(0, p.lastIndexOf("/")) === dir).map((p) => p.slice(dir.length + 1)),
    mkdirSync: () => {
      throw new Error("no debía crear");
    },
    chmodSync: () => {},
  };
}

const CASED = [["Config.local.json"], [".migrando/", ".migrando/Buttons.local.json"], [".Migrando/"]];

describe("mayúsculas en macOS y Linux", () => {
  it.each(CASED)("macOS lo trata como de MiniDeck: %s", (...entries) => {
    expect(() => createMacosPlatform({ dirFs: dirFs(entries) }).preparePrivateDir("/datos", () => {})).not.toThrow();
  });

  it.each(CASED)("Linux lo trata como ajeno: %s", (...entries) => {
    expect(() => createLinuxPlatform({ dirFs: dirFs(entries) }).preparePrivateDir("/datos", () => {})).toThrow(
      /no son de MiniDeck/,
    );
  });

  it("Linux acepta los nombres exactos", () => {
    const entries = [CONFIG_FILE, `${MIGRATING_DIR}/`, `${MIGRATING_DIR}/${BUTTONS_FILE}`];
    expect(() => createLinuxPlatform({ dirFs: dirFs(entries) }).preparePrivateDir("/datos", () => {})).not.toThrow();
  });
});

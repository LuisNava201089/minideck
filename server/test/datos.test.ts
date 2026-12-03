// Carpeta de programa (appDir) y carpeta de datos (dataDir). Todo en carpetas
// temporales: ninguna prueba resuelve el APPDATA ni el home reales (env y home
// falsos inyectados) y icacls es siempre un runSync falso que solo registra.
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUTTONS_BACKUP_FILE, BUTTONS_EXAMPLE_FILE, BUTTONS_FILE, loadButtons } from "../src/buttons.ts";
import { CONFIG_FILE, loadOrCreateConfig } from "../src/config.ts";
import { APP_DIR, panelOf, resolveDirs, start } from "../src/index.ts";
import { MIGRATING_DIR, OBS_FILE } from "../src/data-files.ts";
import { PANEL_BACKUP_FILE, PANEL_TMP_FILE } from "../src/panel/store.ts";
import { linuxDataDir, macosDataDir, windowsDataDir } from "../src/platform/data-dir.ts";
import type { DirFs } from "../src/platform/posix.ts";
import { createLinuxPlatform } from "../src/platform/linux.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import type { RunResult } from "../src/platform/windows.ts";
import { get, post } from "./panel-helpers.ts";

const ACCOUNT = "EQUIPO-DE-PRUEBA\\usuario-de-prueba";
const EXAMPLE = join(import.meta.dirname, "..", BUTTONS_EXAMPLE_FILE);

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Carpeta temporal con la ruta real (sin nombres cortos 8.3). */
function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-datos-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Run {
  command: string;
  args: string[];
}

function fakeWindows(results: RunResult[] = [], env: Record<string, string | undefined> = {}) {
  const runs: Run[] = [];
  const platform = createWindowsPlatform({
    account: ACCOUNT,
    env,
    runSync: (command, args) => {
      runs.push({ command, args });
      return results[runs.length - 1] ?? { status: 0 };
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

describe("datos: carpeta por defecto (env y home falsos)", () => {
  it("Windows: %APPDATA%\\MiniDeck", () => {
    expect(windowsDataDir({ APPDATA: "C:\\Perfil\\Ficticio\\AppData\\Roaming" })).toBe(
      "C:\\Perfil\\Ficticio\\AppData\\Roaming\\MiniDeck",
    );
    const { platform } = fakeWindows([], { APPDATA: "D:\\Datos\\Roaming" });
    expect(platform.defaultDataDir()).toBe("D:\\Datos\\Roaming\\MiniDeck");
  });

  it("Windows sin APPDATA, vacía o no absoluta: error claro, nunca la carpeta actual", () => {
    for (const env of [{}, { APPDATA: "" }, { APPDATA: "Roaming" }, { APPDATA: "\\\\servidor\\x" }, { APPDATA: "\\sin-unidad" }]) {
      expect(() => windowsDataDir(env)).toThrow(/APPDATA/);
      expect(() => fakeWindows([], env).platform.defaultDataDir()).toThrow(/APPDATA/);
    }
  });

  it("macOS: ~/Library/Application Support/MiniDeck", () => {
    expect(macosDataDir("/Users/ficticio")).toBe("/Users/ficticio/Library/Application Support/MiniDeck");
    expect(createMacosPlatform({ home: "/Users/otro" }).defaultDataDir()).toBe(
      "/Users/otro/Library/Application Support/MiniDeck",
    );
    for (const home of ["", "relativo"]) expect(() => macosDataDir(home)).toThrow();
  });

  it("Linux: $XDG_CONFIG_HOME/minideck o ~/.config/minideck", () => {
    expect(linuxDataDir({ XDG_CONFIG_HOME: "/cfg" }, "/home/ficticio")).toBe("/cfg/minideck");
    expect(linuxDataDir({}, "/home/ficticio")).toBe("/home/ficticio/.config/minideck");
    expect(linuxDataDir({ XDG_CONFIG_HOME: "" }, "/home/ficticio")).toBe("/home/ficticio/.config/minideck");
    // Una XDG relativa se ignora (así lo pide la especificación).
    expect(linuxDataDir({ XDG_CONFIG_HOME: "cfg" }, "/home/ficticio")).toBe("/home/ficticio/.config/minideck");
    expect(createLinuxPlatform({ env: {}, home: "/home/otro" }).defaultDataDir()).toBe("/home/otro/.config/minideck");
    expect(() => linuxDataDir({}, "")).toThrow();
  });
});

describe("datos: carpeta privada en Windows (icacls falso)", () => {
  it("inexistente: se crea (con padres) y se protege con el permiso heredable primero", () => {
    const { platform, runs } = fakeWindows();
    const dir = join(tempDir(), "nueva", "MiniDeck");
    const warns: string[] = [];
    platform.preparePrivateDir(dir, (line) => warns.push(line));
    expect(existsSync(dir)).toBe(true);
    expect(runs).toEqual(dirGrant(dir));
    expect(warns).toEqual([]);
  });

  it("existente: se repara igual y no se borra nada", () => {
    const { platform, runs } = fakeWindows();
    const dir = tempDir();
    writeFileSync(join(dir, OBS_FILE), "dato");
    mkdirSync(join(dir, MIGRATING_DIR));
    platform.preparePrivateDir(dir, () => {});
    expect(runs).toEqual(dirGrant(dir));
    expect(readdirSync(dir).sort()).toEqual([MIGRATING_DIR, OBS_FILE]);
    expect(readFileSync(join(dir, OBS_FILE), "utf8")).toBe("dato");
  });

  it("si falla el primer paso no se quita la herencia; el aviso no lleva rutas", () => {
    for (const first of [{ status: 5 }, { status: null, error: new Error("spawn icacls.exe ENOENT") }] as RunResult[]) {
      const { platform, runs } = fakeWindows([first]);
      const root = tempDir();
      const dir = join(root, "MiniDeck");
      const warns: string[] = [];
      expect(() => platform.preparePrivateDir(dir, (line) => warns.push(line))).not.toThrow();
      expect(runs).toEqual(dirGrant(dir).slice(0, 1));
      expect(warns).toHaveLength(1);
      expect(warns[0]).toContain("icacls");
      expect(warns[0]).not.toContain(root);
      expect(warns[0]).not.toContain(basename(root));
      expect(warns[0]).not.toContain("ENOENT");
    }
  });

  it("si falla el segundo paso el permiso propio ya quedó; mismo aviso sin rutas", () => {
    const { platform, runs } = fakeWindows([{ status: 0 }, { status: 1 }]);
    const root = tempDir();
    const dir = join(root, "MiniDeck");
    const warns: string[] = [];
    platform.preparePrivateDir(dir, (line) => warns.push(line));
    expect(runs).toEqual(dirGrant(dir));
    expect(warns).toHaveLength(1);
    expect(warns[0]).not.toContain(root);
  });

  it("ruta no absoluta, UNC, archivo o junction: error sin crear ni proteger nada", () => {
    const { platform, runs } = fakeWindows();
    const root = tempDir();
    const file = join(root, "archivo");
    writeFileSync(file, "x");
    const target = join(root, "destino");
    mkdirSync(target);
    const junction = join(root, "enlace");
    symlinkSync(target, junction, "junction");
    for (const bad of ["relativa-minideck-prueba", "\\\\servidor\\recurso\\MiniDeck", "\\sin-unidad", "", file, junction]) {
      expect(() => platform.preparePrivateDir(bad, () => {}), bad).toThrow(/carpeta de datos/);
    }
    expect(runs).toEqual([]);
    expect(existsSync(resolve("relativa-minideck-prueba"))).toBe(false);
  });

  it("raíz de una unidad: error antes de mirar el disco ni llamar a icacls", () => {
    const { platform, runs } = fakeWindows();
    for (const root of ["C:\\", "c:/", "D:\\", "C:\\Windows\\..", "C:\\.\\"]) {
      expect(() => platform.preparePrivateDir(root, () => {}), root).toThrow(/raíz/);
    }
    expect(runs).toEqual([]);
  });
});

type Kind = "file" | "dir" | "link";
function fakeFs(
  existing: { mode: number; symlink?: boolean; dir?: boolean } | null,
  chmodFails = false,
  children: Record<string, Kind> = {},
) {
  const calls: string[] = [];
  const fs: DirFs = {
    lstatSync(path) {
      const child = children[path];
      if (child) {
        return {
          mode: 0o600,
          isFile: () => child === "file",
          isDirectory: () => child === "dir",
          isSymbolicLink: () => child === "link",
        };
      }
      calls.push(`lstat ${path}`);
      if (!existing) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return {
        mode: existing.mode,
        isFile: () => !(existing.dir ?? true) && !existing.symlink,
        isDirectory: () => existing.dir ?? true,
        isSymbolicLink: () => existing.symlink ?? false,
      };
    },
    readdirSync(path) {
      calls.push(`readdir ${path}`);
      return Object.keys(children)
        .filter((child) => child.slice(0, child.lastIndexOf("/")) === path)
        .map((child) => child.slice(child.lastIndexOf("/") + 1));
    },
    mkdirSync(path, options) {
      calls.push(`mkdir ${path} ${options.mode.toString(8)} ${options.recursive}`);
    },
    chmodSync(path, mode) {
      calls.push(`chmod ${path} ${mode.toString(8)}`);
      if (chmodFails) throw new Error("EPERM /ruta/secreta");
    },
  };
  return { fs, calls };
}

describe("datos: carpeta privada en macOS y Linux (fs falso)", () => {
  const both = (fs: DirFs) => [createMacosPlatform({ dirFs: fs }), createLinuxPlatform({ dirFs: fs })];

  it("inexistente: mkdir 0700 recursivo y chmod 0700", () => {
    const { fs, calls } = fakeFs(null);
    for (const platform of both(fs)) platform.preparePrivateDir("/home/ficticio/.config/minideck", () => {});
    expect(calls).toEqual(
      Array(2)
        .fill([
          "lstat /home/ficticio/.config/minideck",
          "mkdir /home/ficticio/.config/minideck 700 true",
          "chmod /home/ficticio/.config/minideck 700",
        ])
        .flat(),
    );
  });

  it("existente con permisos abiertos: se corrige a 0700; ya en 0700: no se toca", () => {
    const open = fakeFs({ mode: 0o40755 });
    for (const platform of both(open.fs)) platform.preparePrivateDir("/d", () => {});
    expect(open.calls.filter((c) => c.startsWith("chmod"))).toEqual(["chmod /d 700", "chmod /d 700"]);
    expect(open.calls.some((c) => c.startsWith("mkdir"))).toBe(false);

    const closed = fakeFs({ mode: 0o40700 });
    for (const platform of both(closed.fs)) platform.preparePrivateDir("/d", () => {});
    expect(closed.calls.some((c) => c.startsWith("chmod") || c.startsWith("mkdir"))).toBe(false);
  });

  it("relativa, enlace o archivo: error; chmod que falla: aviso sin ruta", () => {
    for (const [existing, path] of [
      [null, "relativa"],
      [{ mode: 0o120777, symlink: true }, "/d"],
      [{ mode: 0o100600, dir: false }, "/d"],
    ] as const) {
      const { fs, calls } = fakeFs(existing);
      for (const platform of both(fs)) expect(() => platform.preparePrivateDir(path, () => {})).toThrow(/carpeta de datos/);
      expect(calls.some((c) => c.startsWith("chmod") || c.startsWith("mkdir"))).toBe(false);
    }
    // Raíz del disco: error antes de mirar nada.
    const rootFs = fakeFs(null);
    for (const platform of both(rootFs.fs)) {
      for (const root of ["/", "/a/..", "//"]) expect(() => platform.preparePrivateDir(root, () => {}), root).toThrow(/raíz/);
    }
    expect(rootFs.calls).toEqual([]);
    // mkdir que falla: error con el código, sin la ruta.
    const failing = fakeFs(null);
    failing.fs.mkdirSync = (path) => {
      throw Object.assign(new Error(`EACCES: permission denied, mkdir '${path}'`), { code: "EACCES" });
    };
    for (const platform of both(failing.fs)) {
      expect(() => platform.preparePrivateDir("/ruta/secreta", () => {})).toThrow(/^No se pudo crear la carpeta de datos \(EACCES\)\.$/);
    }
    const { fs } = fakeFs({ mode: 0o40755 }, true);
    for (const platform of both(fs)) {
      const warns: string[] = [];
      platform.preparePrivateDir("/ruta/secreta", (line) => warns.push(line));
      expect(warns).toHaveLength(1);
      expect(warns[0]).not.toContain("/ruta/secreta");
    }
  });
});

describe("datos: guarda de carpeta ajena", () => {
  it("Windows: perfil falso con otros archivos o subcarpetas: error sin ruta, 0 icacls, nada creado", () => {
    const cases: [string, (dir: string) => void][] = [
      ["archivo ajeno", (dir) => writeFileSync(join(dir, "foto.jpg"), "x")],
      ["subcarpeta ajena", (dir) => mkdirSync(join(dir, "Documentos"))],
      ["ejemplo", (dir) => writeFileSync(join(dir, BUTTONS_EXAMPLE_FILE), "{}")],
      ["otro .local.json", (dir) => writeFileSync(join(dir, "algo.local.json"), "x")],
      ["mayúsculas distintas", (dir) => {
        // En Windows el nombre no distingue mayúsculas: se borra el otro antes.
        rmSync(join(dir, CONFIG_FILE));
        writeFileSync(join(dir, "Config.Local.Json"), "x");
      }],
      ["nombre de la lista pero carpeta", (dir) => mkdirSync(join(dir, BUTTONS_FILE))],
      ["ajeno dentro de .migrando", (dir) => {
        mkdirSync(join(dir, MIGRATING_DIR));
        writeFileSync(join(dir, MIGRATING_DIR, "foto.jpg"), "x");
      }],
      ["temporal dentro de .migrando", (dir) => {
        mkdirSync(join(dir, MIGRATING_DIR));
        writeFileSync(join(dir, MIGRATING_DIR, PANEL_TMP_FILE), "x");
      }],
      [".migrando es un archivo", (dir) => writeFileSync(join(dir, MIGRATING_DIR), "x")],
      [".migrando es un junction", (dir) => {
        const target = join(dir, "..", `${basename(dir)}-destino`);
        mkdirSync(target);
        cleanups.push(() => rmSync(target, { recursive: true, force: true }));
        symlinkSync(target, join(dir, MIGRATING_DIR), "junction");
      }],
    ];
    for (const [label, fill] of cases) {
      const root = tempDir();
      const dir = join(root, "Perfil");
      mkdirSync(dir);
      writeFileSync(join(dir, CONFIG_FILE), "{}");
      fill(dir);
      const before = readdirSync(dir).sort();
      const { platform, runs } = fakeWindows();
      let message = "";
      try {
        platform.preparePrivateDir(dir, () => {});
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message, label).toMatch(/no son de MiniDeck/);
      expect(message, label).not.toContain(root);
      expect(message, label).not.toContain("foto");
      expect(runs, label).toEqual([]);
      expect(readdirSync(dir).sort(), label).toEqual(before);
    }
  });

  it("Windows: solo archivos de la lista (con respaldos, temporales y .migrando): se protege", () => {
    const dir = tempDir();
    for (const name of [CONFIG_FILE, BUTTONS_FILE, OBS_FILE, PANEL_BACKUP_FILE, BUTTONS_BACKUP_FILE,
      BUTTONS_BACKUP_FILE.replace(".bak.", ".100.bak."), PANEL_TMP_FILE, "buttons.tmp.local.json"]) {
      writeFileSync(join(dir, name), "x");
    }
    mkdirSync(join(dir, MIGRATING_DIR));
    writeFileSync(join(dir, MIGRATING_DIR, CONFIG_FILE), "x");
    const { platform, runs } = fakeWindows();
    platform.preparePrivateDir(dir, () => {});
    expect(runs).toEqual(dirGrant(dir));
  });

  it("macOS y Linux: ajeno = error sin chmod ni mkdir; solo de la lista = se protege", () => {
    const bad: Record<string, Record<string, "file" | "dir" | "link">> = {
      archivo: { "/d/foto.jpg": "file" },
      carpeta: { "/d/Documentos": "dir" },
      enlace: { [`/d/${CONFIG_FILE}`]: "link" },
      migrandoEnlace: { [`/d/${MIGRATING_DIR}`]: "link" },
      dentroDeMigrando: { [`/d/${MIGRATING_DIR}`]: "dir", [`/d/${MIGRATING_DIR}/x`]: "file" },
    };
    for (const [label, children] of Object.entries(bad)) {
      const { fs, calls } = fakeFs({ mode: 0o40755 }, false, children);
      for (const platform of [createMacosPlatform({ dirFs: fs }), createLinuxPlatform({ dirFs: fs })]) {
        expect(() => platform.preparePrivateDir("/d", () => {}), label).toThrow(/no son de MiniDeck/);
      }
      expect(calls.some((c) => c.startsWith("chmod") || c.startsWith("mkdir")), label).toBe(false);
    }
    const good = fakeFs({ mode: 0o40755 }, false, {
      [`/d/${CONFIG_FILE}`]: "file",
      [`/d/${MIGRATING_DIR}`]: "dir",
      [`/d/${MIGRATING_DIR}/${BUTTONS_FILE}`]: "file",
    });
    createLinuxPlatform({ dirFs: good.fs }).preparePrivateDir("/d", () => {});
    expect(good.calls.filter((c) => c.startsWith("chmod"))).toEqual(["chmod /d 700"]);
  });
});

describe("datos: misma carpeta o dentro (solo texto, sin disco)", () => {
  it("Windows sin distinguir mayúsculas; hermana que empieza igual no cuenta", () => {
    const { platform } = fakeWindows();
    expect(platform.isSameOrInside("C:\\Nada\\Server", "C:\\Nada\\Server")).toBe(true);
    expect(platform.isSameOrInside("c:\\NADA\\server", "C:\\Nada\\Server")).toBe(true);
    expect(platform.isSameOrInside("C:\\Nada\\Server\\datos\\x", "C:\\Nada\\Server")).toBe(true);
    expect(platform.isSameOrInside("C:\\Nada\\otra\\..\\SERVER\\d", "C:\\Nada\\Server")).toBe(true);
    expect(platform.isSameOrInside("C:\\Nada\\Server\\..datos", "C:\\Nada\\Server")).toBe(true);
    expect(platform.isSameOrInside("C:\\Nada\\Server-datos", "C:\\Nada\\Server")).toBe(false);
    expect(platform.isSameOrInside("C:\\Nada", "C:\\Nada\\Server")).toBe(false);
    expect(platform.isSameOrInside("D:\\Nada\\Server", "C:\\Nada\\Server")).toBe(false);
  });

  it("macOS y Linux distinguen mayúsculas", () => {
    for (const platform of [createMacosPlatform(), createLinuxPlatform()]) {
      expect(platform.isSameOrInside("/a/server", "/a/server")).toBe(true);
      expect(platform.isSameOrInside("/a/server/d", "/a/server")).toBe(true);
      expect(platform.isSameOrInside("/a/otra/../server/d", "/a/server")).toBe(true);
      expect(platform.isSameOrInside("/a/server-datos", "/a/server")).toBe(false);
      expect(platform.isSameOrInside("/a/SERVER", "/a/server")).toBe(false);
    }
  });
});

describe("datos: modo repo (sin --data-dir)", () => {
  it("APP_DIR es la carpeta server/ de siempre", () => {
    expect(APP_DIR).toBe(resolve(import.meta.dirname, ".."));
  });

  it("dataDir = appDir exactos y no se toca la carpeta ni su ACL", () => {
    for (const argv of [[], ["--pair"], ["--panel"]]) {
      const { platform, runs } = fakeWindows();
      let prepared = 0;
      const spied = { ...platform, preparePrivateDir: () => void prepared++ };
      expect(resolveDirs(argv, spied, APP_DIR, () => {})).toEqual({ appDir: APP_DIR, dataDir: APP_DIR, installed: false });
      expect(prepared).toBe(0);
      expect(runs).toEqual([]);
    }
  });

  it("start() con config existente: mismos bytes, mismo token, sin icacls", async () => {
    const dir = tempDir();
    copyFileSync(EXAMPLE, join(dir, BUTTONS_EXAMPLE_FILE));
    loadOrCreateConfig(dir, fakeWindows().platform);
    const before = readFileSync(join(dir, CONFIG_FILE));
    const { platform, runs } = fakeWindows();
    await boot({ dir, platform });
    expect(readFileSync(join(dir, CONFIG_FILE)).equals(before)).toBe(true);
    expect(runs).toEqual([]);
  });
});

describe("datos: --data-dir", () => {
  /** Carpeta de programa falsa: <tmp>/Server con el ejemplo. */
  function appDir(): { root: string; app: string } {
    const root = tempDir();
    const app = join(root, "Server");
    mkdirSync(app);
    copyFileSync(EXAMPLE, join(app, BUTTONS_EXAMPLE_FILE));
    return { root, app };
  }

  it("argumento mal formado: error sin crear ni proteger nada", () => {
    const { root, app } = appDir();
    const good = join(root, "datos");
    const cases = [
      ["--data-dir"],
      ["--data-dir", ""],
      ["--data-dir", "--pair"],
      [`--data-dir=${good}`],
      ["--data-dir", good, "--data-dir", good],
      ["--data-dir", "datos-relativos-minideck"],
      ["--data-dir", ".\\datos-relativos-minideck"],
      ["--data-dir", "\\\\servidor\\recurso\\MiniDeck"],
      ["--data-dir", "\\sin-unidad"],
      ["--data-dir", "   "],
    ];
    for (const argv of cases) {
      const { platform, runs } = fakeWindows();
      expect(() => resolveDirs(argv, platform, app, () => {}), argv.join(" ")).toThrow(/--data-dir/);
      expect(runs).toEqual([]);
    }
    expect(existsSync(good)).toBe(false);
    expect(existsSync(resolve("datos-relativos-minideck"))).toBe(false);
  });

  it("appDir o dentro de appDir: error sin crear ni proteger nada", () => {
    const { root, app } = appDir();
    mkdirSync(join(app, "existente"));
    const inside = [
      app,
      app.toUpperCase(),
      app.toLowerCase(),
      join(root, "otra") + "\\..\\Server",
      join(root, "otra") + "\\..\\server\\datos",
      join(app, "datos"),
      join(app, "existente"),
      join(app, "a", "b"),
    ];
    for (const value of inside) {
      const { platform, runs } = fakeWindows();
      expect(() => resolveDirs(["--data-dir", value], platform, app, () => {}), value).toThrow(/programa/);
      expect(runs).toEqual([]);
    }
    expect(readdirSync(app).sort()).toEqual([BUTTONS_EXAMPLE_FILE, "existente"]);
  });

  it("junction hacia appDir: también se rechaza (se compara la ruta real)", () => {
    const { root, app } = appDir();
    const link = join(root, "atajo");
    symlinkSync(app, link, "junction");
    for (const value of [link, join(link, "datos")]) {
      const { platform, runs } = fakeWindows();
      expect(() => resolveDirs(["--data-dir", value], platform, app, () => {}), value).toThrow(/programa/);
      expect(runs).toEqual([]);
    }
  });

  it("hermana que empieza igual (Server-datos): se acepta, se crea y se protege", () => {
    const { root, app } = appDir();
    const data = join(root, "Server-datos");
    const { platform, runs } = fakeWindows();
    expect(resolveDirs(["--pair", "--data-dir", data], platform, app, () => {})).toEqual({
      appDir: app,
      dataDir: data,
      installed: true,
    });
    expect(existsSync(data)).toBe(true);
    expect(runs).toEqual(dirGrant(data));
  });

  it("inexistente con padres: se crea y se protege; existente: se repara sin borrar", () => {
    const { root, app } = appDir();
    const data = join(root, "Roaming", "MiniDeck");
    const first = fakeWindows();
    resolveDirs(["--data-dir", data], first.platform, app, () => {});
    expect(first.runs).toEqual(dirGrant(data));
    writeFileSync(join(data, OBS_FILE), "x");
    const second = fakeWindows();
    resolveDirs(["--data-dir", data], second.platform, app, () => {});
    expect(second.runs).toEqual(dirGrant(data));
    expect(readdirSync(data)).toEqual([OBS_FILE]);
  });

  it("botones desde el ejemplo de appDir; respaldos y temporales del panel en dataDir", async () => {
    const { root, app } = appDir();
    const data = join(root, "datos");
    const { platform, runs } = fakeWindows();
    const dirs = resolveDirs(["--data-dir", data], platform, app, () => {});
    const appBefore = snapshot(app);

    const { panelPort, token } = await boot({ dir: dirs.dataDir, appDir: dirs.appDir, platform });
    expect(readFileSync(join(data, BUTTONS_FILE), "utf8")).toBe(readFileSync(join(app, BUTTONS_EXAMPLE_FILE), "utf8"));
    expect(existsSync(join(data, CONFIG_FILE))).toBe(true);
    // config.local.json sigue pasando por writePrivateFile (permiso de archivo, sin herencia).
    expect(runs.slice(2)).toEqual([
      { command: "icacls.exe", args: [join(data, CONFIG_FILE), "/grant:r", `${ACCOUNT}:F`] },
      { command: "icacls.exe", args: [join(data, CONFIG_FILE), "/inheritance:r"] },
    ]);

    const deck = JSON.parse((await get(panelPort, token, "api/deck")).body);
    deck.doc.profiles[0].buttons.push({ id: "nuevo", label: "Nuevo", color: "#123456", action: { type: "media", key: "next" } });
    const saved = await post(panelPort, token, "api/save", { doc: deck.doc, rev: deck.rev });
    expect(saved.status).toBe(200);
    expect(readFileSync(join(data, BUTTONS_FILE), "utf8")).toContain('"nuevo"');
    expect(existsSync(join(data, PANEL_BACKUP_FILE))).toBe(true);
    expect(existsSync(join(app, PANEL_BACKUP_FILE))).toBe(false);
    expect(existsSync(join(app, PANEL_TMP_FILE))).toBe(false);
    expect(snapshot(app)).toEqual(appBefore);
  });

  it("migración v1: respaldo y temporal en dataDir, appDir intacto", () => {
    const { root, app } = appDir();
    const data = join(root, "datos");
    mkdirSync(data);
    writeFileSync(join(data, BUTTONS_FILE), JSON.stringify({ buttons: [] }));
    const appBefore = snapshot(app);
    expect(loadButtons(data, app).backup).toBe(BUTTONS_BACKUP_FILE);
    expect(readdirSync(data).sort()).toEqual([BUTTONS_FILE, BUTTONS_BACKUP_FILE].sort());
    expect(snapshot(app)).toEqual(appBefore);
  });
});

/** Nombres y contenido de cada archivo de la carpeta (un nivel). */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    try {
      out[name] = readFileSync(path, "utf8");
    } catch {
      out[name] = "<carpeta>";
    }
  }
  return out;
}

async function boot(options: { dir: string; appDir?: string; platform: ReturnType<typeof fakeWindows>["platform"] }) {
  const server: Server = start({
    ...options,
    print: () => {},
    printError: () => {},
    port: 0,
    panelPort: 0,
    listenHost: "127.0.0.1",
    hostName: "equipo-de-prueba",
    exit: () => {},
  });
  cleanups.push(() => new Promise<void>((done) => server.close(() => done())));
  if (!server.listening) await once(server, "listening");
  const handle = panelOf(server);
  const url = handle ? await handle.ready : null;
  return { panelPort: url ? Number(new URL(url).port) : 0, token: handle?.panel.token ?? "" };
}

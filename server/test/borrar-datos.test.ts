// --borrar-datos (I3): lo corre el desinstalador si se pide borrar la
// configuración. Borra solo archivos de la lista de src/data-files.ts (sin
// seguir enlaces ni junctions) y la carpeta si queda vacía. Nada real: todo en
// carpetas temporales, icacls es un runSync falso que solo registra, run es un
// espía (nunca arranca el servidor) y "¿hay otro MiniDeck?" es un falso.
// process.exit está interceptado: si el código lo llamara en vez del exit
// falso, la prueba falla por aserción en lugar de terminar el proceso.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUTTONS_BACKUP_MAX,
  BUTTONS_FILE,
  BUTTONS_TMP_FILE,
  CONFIG_FILE,
  ICON_IMAGES_DIR,
  LOGS_DIR,
  LOG_FILE,
  MIGRATING_DIR,
  OBS_FILE,
  PANEL_BACKUP_FILE,
  PANEL_TMP_FILE,
  PANEL_URL_FILE,
  PANEL_URL_TMP_FILE,
  PID_FILE,
  buttonsBackupName,
} from "../src/data-files.ts";
import { main } from "../src/index.ts";
import type { MainDeps } from "../src/index.ts";
import { runningInstance } from "../src/instance.ts";
import { writePidFile } from "../src/runtime-files.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";

const ACCOUNT = "EQUIPO-DE-PRUEBA\\usuario-de-prueba";
const HASH = "a".repeat(64);
const HASH2 = "0123456789abcdef".repeat(4);

const cleanups: (() => void)[] = [];
let realExits: unknown[] = [];

beforeEach(() => {
  realExits = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    realExits.push(code);
  }) as never);
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
  expect(realExits, "el código llamó a process.exit de verdad").toEqual([]);
});

/** Carpeta temporal con la ruta real (sin nombres cortos 8.3). */
function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-borrar-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Run {
  command: string;
  args: string[];
}

/** Windows con icacls (y todo runSync) falso: solo registra. */
function fakeWindows() {
  const runs: Run[] = [];
  const platform = createWindowsPlatform({
    account: ACCOUNT,
    env: {},
    runSync: (command, args) => {
      runs.push({ command, args });
      return { status: 0 };
    },
    runOutput: (command, args) => {
      runs.push({ command, args });
      return { status: 0, stdout: "" };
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

/** Todos los archivos que MiniDeck puede dejar en su carpeta de datos. */
function fillWithMiniDeckFiles(dir: string, options: { migrating?: boolean } = {}): void {
  mkdirSync(dir, { recursive: true });
  const top = [
    CONFIG_FILE,
    BUTTONS_FILE,
    OBS_FILE,
    PANEL_BACKUP_FILE,
    buttonsBackupName(1),
    buttonsBackupName(2),
    buttonsBackupName(BUTTONS_BACKUP_MAX),
    BUTTONS_TMP_FILE,
    PANEL_TMP_FILE,
    PID_FILE,
    PANEL_URL_FILE,
    PANEL_URL_TMP_FILE,
  ];
  for (const name of top) writeFileSync(join(dir, name), `contenido ficticio de ${name}`);
  mkdirSync(join(dir, LOGS_DIR));
  for (const name of [LOG_FILE, `${LOG_FILE}.1`, `${LOG_FILE}.2`]) writeFileSync(join(dir, LOGS_DIR, name), "log ficticio");
  mkdirSync(join(dir, ICON_IMAGES_DIR));
  writeFileSync(join(dir, ICON_IMAGES_DIR, `${HASH}.png`), "png ficticio");
  writeFileSync(join(dir, ICON_IMAGES_DIR, `tmp-${"b".repeat(16)}.part`), "temporal ficticio");
  // Sin .migrando el servidor arrancaría: así se ve si algo cae al arranque normal.
  if (options.migrating === false) return;
  mkdirSync(join(dir, MIGRATING_DIR, ICON_IMAGES_DIR), { recursive: true });
  writeFileSync(join(dir, MIGRATING_DIR, CONFIG_FILE), "config ficticia a medio migrar");
  writeFileSync(join(dir, MIGRATING_DIR, BUTTONS_FILE), "botones ficticios a medio migrar");
  writeFileSync(join(dir, MIGRATING_DIR, ICON_IMAGES_DIR, `${HASH2}.png`), "png ficticio a medio migrar");
}

type Node = string | { [name: string]: Node };

/** Árbol (nombre → contenido o subárbol) sin seguir enlaces: un junction es "<enlace>". */
function tree(dir: string): Record<string, Node> {
  const out: Record<string, Node> = {};
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) out[name] = "<enlace>";
    else if (stat.isDirectory()) out[name] = tree(path);
    else out[name] = readFileSync(path, "utf8");
  }
  return out;
}

interface Outcome {
  exits: number[];
  lines: string[];
  started: number;
  runs: Run[];
  probed: string[];
}

async function erase(
  argv: string[],
  options: { appDir?: string; running?: boolean | "falla" | ((dir: string) => Promise<boolean>); deps?: Partial<MainDeps> } = {},
): Promise<Outcome> {
  const { platform, runs } = fakeWindows();
  const outcome: Outcome = { exits: [], lines: [], started: 0, runs, probed: [] };
  const running = options.running ?? false;
  await main(argv, {
    platform,
    appDir: options.appDir ?? tempDir(),
    print: (line) => outcome.lines.push(line),
    printError: (line) => outcome.lines.push(line),
    exit: (code) => void outcome.exits.push(code),
    // Espía: nunca arranca el servidor.
    run: () => void outcome.started++,
    findRunning: async (dir) => {
      outcome.probed.push(dir);
      if (typeof running === "function") return running(dir);
      if (running === "falla") throw new Error("no se pudo mirar");
      return running;
    },
    ...options.deps,
  });
  return outcome;
}

/** Ningún mensaje lleva rutas. */
function expectNoPaths(lines: string[], ...paths: string[]): void {
  const text = lines.join("\n");
  for (const path of paths) expect(text).not.toContain(path);
  expect(text).not.toMatch(/[A-Za-z]:\\/);
}

describe("--borrar-datos: lo que es de MiniDeck", () => {
  it("carpeta solo con archivos de MiniDeck: queda vacía y se borra; 0, sin icacls y sin arrancar", async () => {
    const root = tempDir();
    const data = join(root, "MiniDeck");
    fillWithMiniDeckFiles(data);
    const result = await erase(["--data-dir", data, "--borrar-datos"]);
    expect(result.exits).toEqual([0]);
    expect(existsSync(data)).toBe(false);
    expect(readdirSync(root)).toEqual([]);
    expect(result.started).toBe(0);
    // Ni icacls ni ninguna otra cosa: runSync falso sin llamadas.
    expect(result.runs).toEqual([]);
    expect(result.lines.join("\n")).toMatch(/borrad/i);
    expectNoPaths(result.lines, data, root);
  });

  it("en Windows los nombres no distinguen mayúsculas: CONFIG.LOCAL.JSON también es de MiniDeck", async () => {
    const root = tempDir();
    const data = join(root, "MiniDeck");
    mkdirSync(join(data, "LOGS"), { recursive: true });
    writeFileSync(join(data, "CONFIG.LOCAL.JSON"), "x");
    writeFileSync(join(data, "Buttons.Local.Json"), "x");
    writeFileSync(join(data, "LOGS", "MiniDeck.Log.1"), "x");
    const result = await erase(["--data-dir", data, "--borrar-datos"]);
    expect(result.exits).toEqual([0]);
    expect(existsSync(data)).toBe(false);
  });

  it("carpeta vacía: se borra y sale con 0", async () => {
    const root = tempDir();
    const data = join(root, "MiniDeck");
    mkdirSync(data);
    const result = await erase(["--data-dir", data, "--borrar-datos"]);
    expect(result.exits).toEqual([0]);
    expect(existsSync(data)).toBe(false);
  });

  it("carpeta inexistente: 0 con \"No había datos\", sin crearla ni mirar si corre", async () => {
    const root = tempDir();
    const data = join(root, "no-existe", "MiniDeck");
    const result = await erase(["--data-dir", data, "--borrar-datos"]);
    expect(result.exits).toEqual([0]);
    expect(result.lines.join("\n")).toMatch(/No había datos/);
    expect(readdirSync(root)).toEqual([]);
    expect(result.runs).toEqual([]);
    expect(result.started).toBe(0);
    expectNoPaths(result.lines, data);
  });
});

describe("--borrar-datos: lo ajeno no se toca", () => {
  it("archivo ajeno: se conserva junto con su carpeta; lo de MiniDeck se borra; 0 con el aviso", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data);
    writeFileSync(join(data, "notas.txt"), "mío");
    const result = await erase(["--data-dir", data, "--borrar-datos"]);
    expect(result.exits).toEqual([0]);
    expect(tree(data)).toEqual({ "notas.txt": "mío" });
    expect(result.lines.join("\n")).toContain("Quedaron archivos que no son de MiniDeck; no se tocaron.");
    expectNoPaths(result.lines, data);
  });

  it("ajenos dentro de logs/, iconos/ y .migrando/: se quedan con su subcarpeta", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data);
    writeFileSync(join(data, LOGS_DIR, "otro.log"), "ajeno");
    writeFileSync(join(data, ICON_IMAGES_DIR, "foto.png"), "ajeno");
    // En .migrando/iconos solo valen nombres en minúsculas (así los escribe la migración).
    writeFileSync(join(data, MIGRATING_DIR, ICON_IMAGES_DIR, `${HASH.toUpperCase()}.PNG`), "ajeno");
    // Temporales no van en .migrando.
    writeFileSync(join(data, MIGRATING_DIR, PANEL_TMP_FILE), "ajeno");
    const result = await erase(["--data-dir", data, "--borrar-datos"]);
    expect(result.exits).toEqual([0]);
    expect(tree(data)).toEqual({
      [LOGS_DIR]: { "otro.log": "ajeno" },
      [ICON_IMAGES_DIR]: { "foto.png": "ajeno" },
      [MIGRATING_DIR]: { [ICON_IMAGES_DIR]: { [`${HASH.toUpperCase()}.PNG`]: "ajeno" }, [PANEL_TMP_FILE]: "ajeno" },
    });
    expect(result.lines.join("\n")).toContain("Quedaron archivos que no son de MiniDeck; no se tocaron.");
  });

  it("parecidos que no son de la lista: se quedan", async () => {
    const data = join(tempDir(), "MiniDeck");
    mkdirSync(data);
    const lookalikes = [
      "config.local.json.txt",
      "x-config.local.json",
      buttonsBackupName(BUTTONS_BACKUP_MAX + 1),
      "buttons.example.json",
      // El log solo es de MiniDeck dentro de logs/.
      LOG_FILE,
      // Una imagen solo es de MiniDeck dentro de iconos/.
      `${HASH}.png`,
    ];
    for (const name of lookalikes) writeFileSync(join(data, name), "ajeno");
    writeFileSync(join(data, CONFIG_FILE), "de MiniDeck");
    const result = await erase(["--data-dir", data, "--borrar-datos"]);
    expect(result.exits).toEqual([0]);
    expect(Object.keys(tree(data))).toEqual([...lookalikes].sort());
  });

  it("una subcarpeta con nombre de archivo de MiniDeck no es un archivo: se queda", async () => {
    const data = join(tempDir(), "MiniDeck");
    mkdirSync(join(data, CONFIG_FILE), { recursive: true });
    writeFileSync(join(data, CONFIG_FILE, "dentro.txt"), "ajeno");
    const result = await erase(["--data-dir", data, "--borrar-datos"]);
    expect(result.exits).toEqual([0]);
    expect(tree(data)).toEqual({ [CONFIG_FILE]: { "dentro.txt": "ajeno" } });
  });

  it("junction dentro de la carpeta de datos hacia otra carpeta: el archivo de destino sigue ahí", async () => {
    const root = tempDir();
    const outside = join(root, "fuera");
    mkdirSync(outside);
    // Con nombres de MiniDeck: si se siguiera el junction, se borrarían.
    writeFileSync(join(outside, `${HASH}.png`), "no es de esta carpeta");
    writeFileSync(join(outside, LOG_FILE), "no es de esta carpeta");
    writeFileSync(join(outside, CONFIG_FILE), "no es de esta carpeta");
    const data = join(root, "MiniDeck");
    fillWithMiniDeckFiles(data);
    rmSync(join(data, ICON_IMAGES_DIR), { recursive: true });
    symlinkSync(outside, join(data, ICON_IMAGES_DIR), "junction");
    symlinkSync(outside, join(data, "enlace"), "junction");
    const result = await erase(["--data-dir", data, "--borrar-datos"]);
    expect(result.exits).toEqual([0]);
    expect(tree(outside)).toEqual({
      [`${HASH}.png`]: "no es de esta carpeta",
      [CONFIG_FILE]: "no es de esta carpeta",
      [LOG_FILE]: "no es de esta carpeta",
    });
    expect(tree(data)).toEqual({ [ICON_IMAGES_DIR]: "<enlace>", enlace: "<enlace>" });
    expect(result.lines.join("\n")).toContain("Quedaron archivos que no son de MiniDeck; no se tocaron.");
  });

  it("junction llamado logs o .migrando: no se sigue", async () => {
    const root = tempDir();
    const outside = join(root, "fuera");
    mkdirSync(outside);
    writeFileSync(join(outside, LOG_FILE), "no es de esta carpeta");
    writeFileSync(join(outside, CONFIG_FILE), "no es de esta carpeta");
    const data = join(root, "MiniDeck");
    mkdirSync(data);
    symlinkSync(outside, join(data, LOGS_DIR), "junction");
    symlinkSync(outside, join(data, MIGRATING_DIR), "junction");
    const result = await erase(["--data-dir", data, "--borrar-datos"]);
    expect(result.exits).toEqual([0]);
    expect(tree(outside)).toEqual({ [CONFIG_FILE]: "no es de esta carpeta", [LOG_FILE]: "no es de esta carpeta" });
    expect(tree(data)).toEqual({ [LOGS_DIR]: "<enlace>", [MIGRATING_DIR]: "<enlace>" });
  });

  it("la carpeta de datos misma es un junction: error 1 y el destino intacto", async () => {
    const root = tempDir();
    const target = join(root, "destino");
    fillWithMiniDeckFiles(target);
    const before = tree(target);
    const link = join(root, "MiniDeck");
    symlinkSync(target, link, "junction");
    const result = await erase(["--data-dir", link, "--borrar-datos"]);
    expect(result.exits).toEqual([1]);
    expect(tree(target)).toEqual(before);
    expect(existsSync(link)).toBe(true);
    expectNoPaths(result.lines, link, target);
  });

  it("la ruta es un archivo: error 1 y el archivo intacto", async () => {
    const root = tempDir();
    const file = join(root, "MiniDeck");
    writeFileSync(file, "no es carpeta");
    const result = await erase(["--data-dir", file, "--borrar-datos"]);
    expect(result.exits).toEqual([1]);
    expect(readFileSync(file, "utf8")).toBe("no es carpeta");
  });
});

describe("--borrar-datos: cuándo no se borra nada", () => {
  it("MiniDeck corriendo con esa carpeta: 4 y nada borrado", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data, { migrating: false });
    const before = tree(data);
    const result = await erase(["--data-dir", data, "--borrar-datos"], { running: true });
    expect(result.exits).toEqual([4]);
    expect(result.probed).toEqual([data]);
    expect(tree(data)).toEqual(before);
    expect(result.started).toBe(0);
    expect(result.runs).toEqual([]);
    expectNoPaths(result.lines, data);
  });

  it("corriendo según runningInstance (PID fresco y vivo, probe falso): 4 y nada borrado", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data);
    writePidFile(data, { pid: 4242, startedAt: 1_000_000, autostart: false, processStart: 999_800 });
    const before = tree(data);
    const probe = {
      now: () => 1_000_500,
      uptimeMs: () => 10_000,
      isAlive: (pid: number) => pid === 4242,
      // Consulta de procesos falsa (C8): ese PID es node.exe y arrancó a la hora anotada.
      nodeStartMs: (pid: number) => (pid === 4242 ? 999_800 : null),
      probePort: async () => false,
      selfPid: 1,
    };
    const result = await erase(["--data-dir", data, "--borrar-datos"], {
      running: async (dir) => (await runningInstance(dir, probe)) !== null,
    });
    expect(result.exits).toEqual([4]);
    expect(tree(data)).toEqual(before);
  });

  it("si no se puede mirar si corre: 1 y nada borrado", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data, { migrating: false });
    const before = tree(data);
    const result = await erase(["--data-dir", data, "--borrar-datos"], { running: "falla" });
    expect(result.exits).toEqual([1]);
    expect(tree(data)).toEqual(before);
  });

  it("sin cómo mirar si corre (sin findRunning): 1 y nada borrado", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data, { migrating: false });
    const before = tree(data);
    const result = await erase(["--data-dir", data, "--borrar-datos"], { deps: { findRunning: undefined } });
    expect(result.exits).toEqual([1]);
    expect(tree(data)).toEqual(before);
  });

  it("sin --data-dir: error 1, sin tocar la carpeta del programa ni arrancar", async () => {
    const app = tempDir();
    fillWithMiniDeckFiles(app);
    const before = tree(app);
    const result = await erase(["--borrar-datos"], { appDir: app });
    expect(result.exits).toEqual([1]);
    expect(result.lines.join("\n")).toContain("--data-dir");
    expect(tree(app)).toEqual(before);
    expect(result.started).toBe(0);
    expect(result.probed).toEqual([]);
    expect(result.runs).toEqual([]);
  });

  it("--data-dir hacia la carpeta del programa (el repo), dentro de ella o por junction: error 1 y nada borrado", async () => {
    const root = tempDir();
    const app = join(root, "server");
    fillWithMiniDeckFiles(app);
    mkdirSync(join(app, "datos"));
    writeFileSync(join(app, "datos", CONFIG_FILE), "dentro del programa");
    const link = join(root, "enlace-al-repo");
    symlinkSync(app, link, "junction");
    const before = tree(app);
    for (const target of [app, app.toUpperCase(), join(app, "datos"), link]) {
      const result = await erase(["--data-dir", target, "--borrar-datos"], { appDir: app });
      expect(result.exits, target).toEqual([1]);
      expect(result.probed, target).toEqual([]);
      expect(tree(app), target).toEqual(before);
    }
  });

  it("--data-dir relativa, mal escrita o repetida: error 1 y nada borrado", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data, { migrating: false });
    const before = tree(data);
    for (const argv of [
      ["--data-dir", "MiniDeck", "--borrar-datos"],
      [`--data-dir=${data}`, "--borrar-datos"],
      ["--data-dir", data, "--data-dir", data, "--borrar-datos"],
      ["--borrar-datos", "--data-dir"],
    ]) {
      const result = await erase(argv);
      expect(result.exits, argv.join(" ")).toEqual([1]);
      expect(result.started, argv.join(" ")).toBe(0);
    }
    expect(tree(data)).toEqual(before);
  });

  it("--borrar-datos=algo: error 1, ni borra ni arranca", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data, { migrating: false });
    const before = tree(data);
    const result = await erase(["--data-dir", data, "--borrar-datos=si"]);
    expect(result.exits).toEqual([1]);
    expect(result.started).toBe(0);
    expect(tree(data)).toEqual(before);
  });

  it("junto con --migrate-from: error 1, ni borra ni migra", async () => {
    const root = tempDir();
    const data = join(root, "MiniDeck");
    fillWithMiniDeckFiles(data);
    const origin = join(root, "repo");
    mkdirSync(origin);
    writeFileSync(join(origin, CONFIG_FILE), "origen ficticio");
    const before = tree(root);
    const result = await erase(["--data-dir", data, "--borrar-datos", "--migrate-from", origin]);
    expect(result.exits).toEqual([1]);
    expect(tree(root)).toEqual(before);
  });

  it("error de disco a mitad: 1, mensaje sin rutas y config.local.json (el emparejamiento) sigue", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data, { migrating: false });
    const deleted: string[] = [];
    const result = await erase(["--data-dir", data, "--borrar-datos"], {
      deps: {
        eraseFs: {
          lstat: (path: string) => lstatSync(path),
          readdir: (path: string) => readdirSync(path),
          rmdir: (path: string) => rmdirSync(path),
          unlink: (path: string) => {
            if (basename(path) === OBS_FILE) {
              throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${path}'`), { code: "EBUSY" });
            }
            deleted.push(basename(path));
            unlinkSync(path);
          },
        },
      } as Partial<MainDeps>,
    });
    expect(result.exits).toEqual([1]);
    expect(existsSync(join(data, OBS_FILE))).toBe(true);
    expect(existsSync(join(data, CONFIG_FILE))).toBe(true);
    expect(deleted).not.toContain(CONFIG_FILE);
    expectNoPaths(result.lines, data);
  });
});

describe("--borrar-datos: revisión adversarial", () => {
  /** fs que registra y no toca el disco: si el código se equivoca, no borra nada real. */
  function untouchableFs(log: string[]) {
    return {
      lstat: (path: string) => (log.push(`lstat ${path}`), lstatSync(path)),
      readdir: (path: string): string[] => {
        log.push(`readdir ${path}`);
        throw new Error("no debía listar");
      },
      unlink: (path: string) => {
        log.push(`unlink ${path}`);
        throw new Error("no debía borrar");
      },
      rmdir: (path: string) => {
        log.push(`rmdir ${path}`);
        throw new Error("no debía borrar");
      },
    };
  }

  it("la raíz de una unidad: error 1 sin listar ni borrar nada", async () => {
    const log: string[] = [];
    const root = tempDir().slice(0, 3);
    const result = await erase(["--data-dir", root, "--borrar-datos"], { deps: { eraseFs: untouchableFs(log) } as Partial<MainDeps> });
    expect(result.exits).toEqual([1]);
    expect(log.filter((line) => !line.startsWith("lstat"))).toEqual([]);
    expect(result.probed).toEqual([]);
  });

  it("dos veces seguidas: la segunda dice que no había datos", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data);
    expect((await erase(["--data-dir", data, "--borrar-datos"])).exits).toEqual([0]);
    const second = await erase(["--data-dir", data, "--borrar-datos"]);
    expect(second.exits).toEqual([0]);
    expect(second.lines.join("\n")).toMatch(/No había datos/);
  });

  it("junto con --bandeja: borra y no arranca, sin log (no crea logs/)", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data);
    const created: string[] = [];
    const result = await erase(["--bandeja", "--data-dir", data, "--borrar-datos"], {
      deps: {
        createLogger: (dir: string) => {
          created.push(dir);
          throw new Error("no debía crear el log");
        },
      },
    });
    expect(result.exits).toEqual([0]);
    expect(result.started).toBe(0);
    expect(created).toEqual([]);
    expect(existsSync(data)).toBe(false);
  });

  it("junction dentro de iconos/ y de .migrando/iconos/: no se sigue y el destino queda", async () => {
    const root = tempDir();
    const outside = join(root, "fuera");
    mkdirSync(outside);
    writeFileSync(join(outside, `${HASH}.png`), "no es de esta carpeta");
    const data = join(root, "MiniDeck");
    fillWithMiniDeckFiles(data);
    symlinkSync(outside, join(data, ICON_IMAGES_DIR, "enlace"), "junction");
    symlinkSync(outside, join(data, MIGRATING_DIR, ICON_IMAGES_DIR, "enlace"), "junction");
    const result = await erase(["--data-dir", data, "--borrar-datos"]);
    expect(result.exits).toEqual([0]);
    expect(tree(outside)).toEqual({ [`${HASH}.png`]: "no es de esta carpeta" });
    expect(tree(data)).toEqual({
      [ICON_IMAGES_DIR]: { enlace: "<enlace>" },
      [MIGRATING_DIR]: { [ICON_IMAGES_DIR]: { enlace: "<enlace>" } },
    });
  });

  it("algo aparece en la carpeta mientras se borra (rmdir: ENOTEMPTY): 0 con el aviso, no es error", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data, { migrating: false });
    const result = await erase(["--data-dir", data, "--borrar-datos"], {
      deps: {
        eraseFs: {
          lstat: (path: string) => lstatSync(path),
          readdir: (path: string) => readdirSync(path),
          unlink: (path: string) => unlinkSync(path),
          rmdir: (path: string) => {
            if (path === data) throw Object.assign(new Error(`ENOTEMPTY '${path}'`), { code: "ENOTEMPTY" });
            rmdirSync(path);
          },
        },
      } as Partial<MainDeps>,
    });
    expect(result.exits).toEqual([0]);
    expect(result.lines.join("\n")).toContain("Quedaron archivos que no son de MiniDeck; no se tocaron.");
    expectNoPaths(result.lines, data);
  });

  it("un archivo que desaparece antes de borrarlo (ENOENT) no es error", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data, { migrating: false });
    const result = await erase(["--data-dir", data, "--borrar-datos"], {
      deps: {
        eraseFs: {
          lstat: (path: string) => lstatSync(path),
          readdir: (path: string) => readdirSync(path),
          rmdir: (path: string) => rmdirSync(path),
          unlink: (path: string) => {
            unlinkSync(path);
            if (basename(path) === PID_FILE) throw Object.assign(new Error(`ENOENT '${path}'`), { code: "ENOENT" });
          },
        },
      } as Partial<MainDeps>,
    });
    expect(result.exits).toEqual([0]);
    expect(existsSync(data)).toBe(false);
  });

  it("no se puede listar la carpeta: 1, sin rutas y nada borrado", async () => {
    const data = join(tempDir(), "MiniDeck");
    fillWithMiniDeckFiles(data, { migrating: false });
    const before = tree(data);
    const result = await erase(["--data-dir", data, "--borrar-datos"], {
      deps: {
        eraseFs: {
          lstat: (path: string) => lstatSync(path),
          readdir: (path: string): string[] => {
            throw Object.assign(new Error(`EACCES: permission denied, scandir '${path}'`), { code: "EACCES" });
          },
          unlink: () => {
            throw new Error("no debía borrar");
          },
          rmdir: () => {
            throw new Error("no debía borrar");
          },
        },
      } as Partial<MainDeps>,
    });
    expect(result.exits).toEqual([1]);
    expect(result.lines.join("\n")).toContain("EACCES");
    expect(tree(data)).toEqual(before);
    expectNoPaths(result.lines, data);
  });
});

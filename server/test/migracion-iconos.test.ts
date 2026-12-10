// I2: --migrate-from copia iconos/ y se niega si el MiniDeck del repo está
// corriendo. Todo en carpetas temporales con datos FICTICIOS creados aquí;
// icacls es un runSync falso que solo registra, y el "¿está corriendo?" es
// siempre un probe falso (nunca se conecta a un puerto real ni se mira un
// proceso real).
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadOrCreateConfig } from "../src/config.ts";
import { BUTTONS_FILE, CONFIG_FILE, ICON_IMAGES_DIR, MIGRATING_DIR, OBS_FILE, PID_FILE } from "../src/data-files.ts";
import { MAX_STORED_ICONS } from "../src/icon-store.ts";
import { main, resolveDirs } from "../src/index.ts";
import type { ProbeDeps } from "../src/instance.ts";
import {
  EXIT_MIGRATED,
  EXIT_MIGRATE_ERROR,
  EXIT_NOTHING_TO_MIGRATE,
  EXIT_SOURCE_RUNNING,
  migrate,
  migrateIfStopped,
  realMigrateFs,
  sourceRunning,
} from "../src/migrate.ts";
import type { MigrateFs } from "../src/migrate.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";

const ACCOUNT = "EQUIPO-DE-PRUEBA\\usuario-de-prueba";
const RUNNING_TEXT =
  "El MiniDeck del repo está corriendo: detenlo (npm run autostart:stop en su carpeta server) y vuelve a intentar.";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-migra-iconos-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeWindows() {
  const runs: string[][] = [];
  const platform = createWindowsPlatform({
    account: ACCOUNT,
    env: {},
    runSync: (command, args) => {
      runs.push([command, ...args]);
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

const sha = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

/** Una "imagen" ficticia: su nombre es el sha256 de sus bytes (no hace falta que sea un PNG). */
function image(seed: string): { name: string; data: Buffer } {
  const data = Buffer.from(`imagen-ficticia-${seed}-${randomBytes(4).toString("hex")}`);
  return { name: `${sha(data)}.png`, data };
}

interface Origin {
  dir: string;
  token: string;
  images: { name: string; data: Buffer }[];
}

/** Carpeta "server/" de mentira con config, botones, OBS e iconos/. */
function makeOrigin(root: string, options: { images?: number; port?: number; name?: string } = {}): Origin {
  const dir = join(root, options.name ?? "origen");
  mkdirSync(dir);
  const token = randomBytes(32).toString("hex");
  writeFileSync(
    join(dir, CONFIG_FILE),
    JSON.stringify({ port: options.port ?? 47800, token, allowShell: false }, null, 2) + "\n",
  );
  writeFileSync(join(dir, BUTTONS_FILE), JSON.stringify({ version: 2, profiles: [] }) + "\n");
  writeFileSync(join(dir, OBS_FILE), JSON.stringify({ password: "clave-ficticia" }));
  const images: { name: string; data: Buffer }[] = [];
  const count = options.images ?? 3;
  if (count > 0) mkdirSync(join(dir, ICON_IMAGES_DIR));
  for (let i = 0; i < count; i++) {
    const img = image(String(i));
    writeFileSync(join(dir, ICON_IMAGES_DIR, img.name), img.data);
    images.push(img);
  }
  return { dir, token, images };
}

type Node = { sha: string; mtimeMs: number } | "<dir>" | "<link>";

/** Árbol sin seguir enlaces: ruta relativa -> hash y mtime de cada archivo. */
function tree(dir: string): Record<string, Node> {
  const out: Record<string, Node> = {};
  if (!existsSync(dir)) return out;
  const walk = (current: string, prefix: string): void => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) out[rel] = "<link>";
      else if (stat.isDirectory()) {
        out[rel] = "<dir>";
        walk(path, rel);
      } else out[rel] = { sha: sha(readFileSync(path)), mtimeMs: stat.mtimeMs };
    }
  };
  walk(dir, "");
  return out;
}

function ageAll(dir: string): void {
  const past = new Date(Date.now() - 3_600_000);
  for (const name of readdirSync(dir, { recursive: true }) as string[]) utimesSync(join(dir, name), past, past);
}

const tokenOf = (dir: string): string =>
  (JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8")) as { token: string }).token;

/** Las imágenes del origen están en el destino, byte a byte, y nada más en iconos/. */
function expectImages(to: string, images: { name: string; data: Buffer }[]): void {
  expect(existsSync(join(to, ICON_IMAGES_DIR)), `${ICON_IMAGES_DIR}/ en el destino`).toBe(true);
  for (const img of images) {
    expect(existsSync(join(to, ICON_IMAGES_DIR, img.name)), img.name).toBe(true);
    expect(readFileSync(join(to, ICON_IMAGES_DIR, img.name)).equals(img.data), img.name).toBe(true);
  }
  expect(readdirSync(join(to, ICON_IMAGES_DIR)).sort()).toEqual(images.map((img) => img.name).sort());
}

/** fs real que anota cada rename (ruta de destino relativa a `base`, con "/"). */
function recordingFs(base: string): { fs: MigrateFs; renames: string[] } {
  const renames: string[] = [];
  const fs: MigrateFs = {
    ...realMigrateFs,
    rename(from, to) {
      renames.push(relative(base, to).replaceAll("\\", "/"));
      realMigrateFs.rename(from, to);
    },
  };
  return { fs, renames };
}

describe("migración de iconos/", () => {
  it("copia las imágenes byte a byte, las renombra antes de config (que va al último) y el token no cambia", () => {
    const root = tempDir();
    const origin = makeOrigin(root);
    ageAll(origin.dir);
    const originBefore = tree(origin.dir);
    const tokenSha = sha(origin.token);
    const to = join(root, "datos");
    const { platform, runs } = fakeWindows();
    const { fs, renames } = recordingFs(to);
    const warns: string[] = [];
    const result = migrate({ from: origin.dir, to, platform, warn: (line) => warns.push(line), fs });
    expect(result.code).toBe(EXIT_MIGRATED);
    expectImages(to, origin.images);
    // Orden de los renombres: config al último y cada imagen antes.
    expect(renames.at(-1)).toBe(CONFIG_FILE);
    expect(renames.filter((path) => path === CONFIG_FILE)).toHaveLength(1);
    const imageRenames = renames.filter((path) => path.startsWith(`${ICON_IMAGES_DIR}/`));
    expect(imageRenames.sort()).toEqual(origin.images.map((img) => `${ICON_IMAGES_DIR}/${img.name}`).sort());
    // Token: mismo hash y config idéntica byte a byte.
    expect(sha(tokenOf(to))).toBe(tokenSha);
    expect(readFileSync(join(to, CONFIG_FILE)).equals(readFileSync(join(origin.dir, CONFIG_FILE)))).toBe(true);
    // Origen intacto (hash y mtime de cada archivo) y .migrando borrada.
    expect(tree(origin.dir)).toEqual(originBefore);
    expect(existsSync(join(to, MIGRATING_DIR))).toBe(false);
    // Solo icacls sobre la carpeta y config: las imágenes heredan la protección.
    expect(new Set(runs.map((run) => run[1]))).toEqual(new Set([to, join(to, MIGRATING_DIR, CONFIG_FILE)]));
    // Sin avisos de imágenes y sin el texto viejo.
    expect(warns.join("\n")).not.toMatch(/no se migran/);
    expect(result.message).not.toContain(root);
  });

  it("las imágenes pasan por .migrando/iconos con fsync y se comparan byte a byte", () => {
    const root = tempDir();
    const origin = makeOrigin(root, { images: 2 });
    const to = join(root, "datos");
    const synced: string[] = [];
    const written: string[] = [];
    const fs: MigrateFs = {
      ...realMigrateFs,
      writeNew(path, data) {
        written.push(relative(to, path).replaceAll("\\", "/"));
        realMigrateFs.writeNew(path, data);
      },
      fsync(path) {
        synced.push(relative(to, path).replaceAll("\\", "/"));
        realMigrateFs.fsync(path);
      },
    };
    expect(migrate({ from: origin.dir, to, platform: fakeWindows().platform, warn: () => {}, fs }).code).toBe(
      EXIT_MIGRATED,
    );
    for (const img of origin.images) {
      expect(written).toContain(`${MIGRATING_DIR}/${ICON_IMAGES_DIR}/${img.name}`);
      expect(synced).toContain(`${MIGRATING_DIR}/${ICON_IMAGES_DIR}/${img.name}`);
    }

    // Disco que miente al leer de vuelta una imagen: error, sin config.
    const root2 = tempDir();
    const origin2 = makeOrigin(root2, { images: 1 });
    const to2 = join(root2, "datos");
    const lying: MigrateFs = {
      ...realMigrateFs,
      readFile(path) {
        const data = realMigrateFs.readFile(path);
        return basename(dirname(dirname(path))) === MIGRATING_DIR ? Buffer.concat([data, Buffer.from("x")]) : data;
      },
    };
    const bad = migrate({ from: origin2.dir, to: to2, platform: fakeWindows().platform, warn: () => {}, fs: lying });
    expect(bad.code).toBe(EXIT_MIGRATE_ERROR);
    expect(existsSync(join(to2, CONFIG_FILE))).toBe(false);
  });

  it("un .png cuyo contenido no calza con su nombre no se copia: una línea de aviso sin ruta", () => {
    const root = tempDir();
    const origin = makeOrigin(root, { images: 2 });
    const wrong = `${"b".repeat(64)}.png`;
    writeFileSync(join(origin.dir, ICON_IMAGES_DIR, wrong), "no es lo que dice su nombre");
    const to = join(root, "datos");
    const warns: string[] = [];
    const result = migrate({ from: origin.dir, to, platform: fakeWindows().platform, warn: (line) => warns.push(line) });
    expect(result.code).toBe(EXIT_MIGRATED);
    expectImages(to, origin.images);
    expect(existsSync(join(to, ICON_IMAGES_DIR, wrong))).toBe(false);
    const about = warns.filter((line) => /imagen/i.test(line));
    expect(about).toHaveLength(1);
    expect(about[0]).not.toContain(root);
    expect(about[0]).not.toMatch(/[\\/]/);
    expect(warns.join("\n")).not.toMatch(/no se migran/);
  });

  it("ignora tmp-*.part, enlaces (junction), subcarpetas y nombres que no son <sha256>.png", () => {
    const root = tempDir();
    const origin = makeOrigin(root, { images: 1 });
    const icons = join(origin.dir, ICON_IMAGES_DIR);
    // Temporal con contenido "válido": igual no se copia.
    writeFileSync(join(icons, "tmp-0123456789abcdef.part"), "temporal");
    // Junction con nombre de imagen hacia otra carpeta.
    const elsewhere = join(root, "otra-carpeta");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "dentro.txt"), "no seguir");
    const linked = image("enlace");
    symlinkSync(elsewhere, join(icons, linked.name), "junction");
    // Subcarpeta con una imagen válida dentro, y una subcarpeta con nombre de imagen.
    const nested = image("anidada");
    mkdirSync(join(icons, "sub"));
    writeFileSync(join(icons, "sub", nested.name), nested.data);
    mkdirSync(join(icons, image("carpeta").name));
    // Otros nombres.
    writeFileSync(join(icons, "foto.jpg"), "x");
    const shortName = `${"c".repeat(63)}.png`;
    writeFileSync(join(icons, shortName), "x");
    ageAll(origin.dir);
    const before = tree(origin.dir);
    const elsewhereBefore = tree(elsewhere);
    const to = join(root, "datos");
    const { platform } = fakeWindows();
    expect(migrate({ from: origin.dir, to, platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expectImages(to, origin.images);
    expect(tree(origin.dir)).toEqual(before);
    expect(tree(elsewhere)).toEqual(elsewhereBefore);
  });

  it("un nombre en mayúsculas cuyo contenido calza se copia con el nombre en minúsculas", () => {
    const root = tempDir();
    const origin = makeOrigin(root, { images: 0 });
    const img = image("mayus");
    mkdirSync(join(origin.dir, ICON_IMAGES_DIR));
    writeFileSync(join(origin.dir, ICON_IMAGES_DIR, img.name.toUpperCase()), img.data);
    const to = join(root, "datos");
    expect(migrate({ from: origin.dir, to, platform: fakeWindows().platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expect(existsSync(join(to, ICON_IMAGES_DIR))).toBe(true);
    expect(readdirSync(join(to, ICON_IMAGES_DIR))).toEqual([img.name]);
    expect(readFileSync(join(to, ICON_IMAGES_DIR, img.name)).equals(img.data)).toBe(true);
  });

  it(`tope de cantidad: como mucho ${MAX_STORED_ICONS} imágenes, con un aviso`, () => {
    const root = tempDir();
    const origin = makeOrigin(root, { images: MAX_STORED_ICONS + 3 });
    const to = join(root, "datos");
    const warns: string[] = [];
    expect(
      migrate({ from: origin.dir, to, platform: fakeWindows().platform, warn: (line) => warns.push(line) }).code,
    ).toBe(EXIT_MIGRATED);
    expect(existsSync(join(to, ICON_IMAGES_DIR))).toBe(true);
    const copied = readdirSync(join(to, ICON_IMAGES_DIR));
    expect(copied).toHaveLength(MAX_STORED_ICONS);
    for (const name of copied) {
      expect(sha(readFileSync(join(to, ICON_IMAGES_DIR, name)))).toBe(name.slice(0, -".png".length));
    }
    expect(warns.some((line) => line.includes(String(MAX_STORED_ICONS)))).toBe(true);
    expect(warns.join("\n")).not.toContain(root);
  });

  it("sin iconos/ en el origen: no crea iconos/ en el destino (como hasta ahora)", () => {
    const root = tempDir();
    const origin = makeOrigin(root, { images: 0 });
    const to = join(root, "datos");
    expect(migrate({ from: origin.dir, to, platform: fakeWindows().platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expect(readdirSync(to).sort()).toEqual([BUTTONS_FILE, CONFIG_FILE, OBS_FILE].sort());
  });
});

/** fs real con un fallo inyectado sobre una imagen. */
function faultyImage(step: "write" | "fsync" | "compare" | "rename", name: string): MigrateFs {
  const boom = (): never => {
    throw Object.assign(new Error(`EIO: fallo inyectado, ${name}`), { code: "EIO" });
  };
  const staged = (path: string) =>
    basename(path) === name && basename(dirname(dirname(path))) === MIGRATING_DIR;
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
      if (step === "compare" && staged(path)) return Buffer.concat([data, Buffer.from("x")]);
      return data;
    },
    rename(from, to) {
      if (step === "rename" && basename(to) === name && basename(dirname(dirname(to))) !== MIGRATING_DIR) boom();
      realMigrateFs.rename(from, to);
    },
  };
}

describe("migración de iconos/: cortes a mitad", () => {
  it.each(["write", "fsync", "compare", "rename"] as const)(
    "%s de una imagen: queda .migrando, no hay config, el arranque sigue bloqueado y el reintento completa",
    (step) => {
      const root = tempDir();
      const origin = makeOrigin(root);
      ageAll(origin.dir);
      const originBefore = tree(origin.dir);
      const to = join(root, "datos");
      const { platform } = fakeWindows();
      const victim = origin.images[1]!.name;
      const result = migrate({ from: origin.dir, to, platform, warn: () => {}, fs: faultyImage(step, victim) });
      expect(result.code).toBe(EXIT_MIGRATE_ERROR);
      expect(result.message).not.toContain(root);
      expect(result.message).not.toContain("EIO: fallo");
      expect(existsSync(join(to, MIGRATING_DIR))).toBe(true);
      expect(existsSync(join(to, CONFIG_FILE))).toBe(false);
      expect(tree(origin.dir)).toEqual(originBefore);

      // Con .migrando (y sus imágenes) el servidor no arranca ni crea un token.
      const boot = fakeWindows();
      expect(() => resolveDirs(["--data-dir", to], boot.platform, join(root, "programa"), () => {})).toThrow(
        /migración a medias/,
      );
      expect(boot.runs).toEqual([]);
      expect(() => loadOrCreateConfig(to, boot.platform)).toThrow(/migración a medias/);
      expect(existsSync(join(to, CONFIG_FILE))).toBe(false);

      // Reintento: E3, completa con el mismo token y todas las imágenes.
      expect(migrate({ from: origin.dir, to, platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
      expectImages(to, origin.images);
      expect(sha(tokenOf(to))).toBe(sha(origin.token));
      expect(existsSync(join(to, MIGRATING_DIR))).toBe(false);
      expect(tree(origin.dir)).toEqual(originBefore);
    },
  );

  it("corte al mover config (imágenes ya movidas): reintento completa; corte al limpiar: reintento es E2", () => {
    const root = tempDir();
    const origin = makeOrigin(root);
    const to = join(root, "datos");
    const { platform } = fakeWindows();
    const failConfig: MigrateFs = {
      ...realMigrateFs,
      rename(from, dest) {
        if (basename(dest) === CONFIG_FILE) throw Object.assign(new Error("EIO"), { code: "EIO" });
        realMigrateFs.rename(from, dest);
      },
    };
    expect(migrate({ from: origin.dir, to, platform, warn: () => {}, fs: failConfig }).code).toBe(EXIT_MIGRATE_ERROR);
    expectImages(to, origin.images);
    expect(existsSync(join(to, CONFIG_FILE))).toBe(false);
    expect(migrate({ from: origin.dir, to, platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expectImages(to, origin.images);
    expect(sha(tokenOf(to))).toBe(sha(origin.token));

    // Corte al borrar .migrando con su subcarpeta iconos/: el reintento (E2) limpia y da 0.
    const root2 = tempDir();
    const origin2 = makeOrigin(root2);
    const to2 = join(root2, "datos");
    const failCleanup: MigrateFs = {
      ...realMigrateFs,
      removeDir() {
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      },
    };
    expect(migrate({ from: origin2.dir, to: to2, platform, warn: () => {}, fs: failCleanup }).code).toBe(
      EXIT_MIGRATE_ERROR,
    );
    expect(existsSync(join(to2, MIGRATING_DIR))).toBe(true);
    expect(migrate({ from: origin2.dir, to: to2, platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expect(existsSync(join(to2, MIGRATING_DIR))).toBe(false);
    expectImages(to2, origin2.images);
  });
});

describe("migración de iconos/: E4 (destino sin config ni .migrando)", () => {
  it("una imagen que ya está con el mismo contenido se salta (no se reescribe)", () => {
    const root = tempDir();
    const origin = makeOrigin(root);
    const to = join(root, "datos");
    mkdirSync(join(to, ICON_IMAGES_DIR), { recursive: true });
    const same = origin.images[0]!;
    writeFileSync(join(to, ICON_IMAGES_DIR, same.name), same.data);
    ageAll(to);
    const before = tree(to)[`${ICON_IMAGES_DIR}/${same.name}`];
    expect(migrate({ from: origin.dir, to, platform: fakeWindows().platform, warn: () => {} }).code).toBe(EXIT_MIGRATED);
    expect(tree(to)[`${ICON_IMAGES_DIR}/${same.name}`]).toEqual(before);
    expectImages(to, origin.images);
  });

  it("una imagen que ya está con contenido distinto es error con su nombre y no se toca nada", () => {
    const root = tempDir();
    const origin = makeOrigin(root);
    const to = join(root, "datos");
    mkdirSync(join(to, ICON_IMAGES_DIR), { recursive: true });
    const clash = origin.images[2]!;
    writeFileSync(join(to, ICON_IMAGES_DIR, clash.name), "contenido-distinto");
    ageAll(to);
    const before = tree(to);
    const { platform, runs } = fakeWindows();
    const result = migrate({ from: origin.dir, to, platform, warn: () => {} });
    expect(result.code).toBe(EXIT_MIGRATE_ERROR);
    expect(result.message).toContain(clash.name);
    expect(result.message).toMatch(/muév/i);
    expect(result.message).not.toContain(root);
    expect(tree(to)).toEqual(before);
    expect(runs).toEqual([]);
  });

  it("iconos/ del destino que es un junction: error, no se sigue ni se escribe dentro", () => {
    const root = tempDir();
    const origin = makeOrigin(root);
    const to = join(root, "datos");
    mkdirSync(to);
    const target = join(root, "fuera");
    mkdirSync(target);
    writeFileSync(join(target, "dentro.txt"), "no tocar");
    symlinkSync(target, join(to, ICON_IMAGES_DIR), "junction");
    const targetBefore = tree(target);
    const { platform, runs } = fakeWindows();
    const result = migrate({ from: origin.dir, to, platform, warn: () => {} });
    expect(result.code).toBe(EXIT_MIGRATE_ERROR);
    expect(result.message).not.toContain(root);
    expect(tree(target)).toEqual(targetBefore);
    expect(existsSync(join(to, MIGRATING_DIR))).toBe(false);
    expect(existsSync(join(to, CONFIG_FILE))).toBe(false);
    expect(runs).toEqual([]);
  });
});

/** Probe falso: anota qué PID y qué puerto se miraron. Nunca toca procesos ni puertos reales. */
function fakeProbe(options: { alive?: number[]; busyPorts?: number[]; windowsStart?: number | null } = {}) {
  const pids: number[] = [];
  const ports: number[] = [];
  const probe: ProbeDeps = {
    now: () => Date.now(),
    uptimeMs: () => 3_600_000,
    isAlive: (pid) => {
      pids.push(pid);
      return (options.alive ?? []).includes(pid);
    },
    // Consulta de procesos falsa (C8): un PID vivo es node.exe y arrancó a FAKE_PROCESS_START, salvo que se diga otra cosa.
    nodeStartMs: (pid) => {
      if (!(options.alive ?? []).includes(pid)) return null;
      return options.windowsStart === undefined ? FAKE_PROCESS_START : options.windowsStart;
    },
    probePort: async (port) => {
      ports.push(port);
      return (options.busyPorts ?? []).includes(port);
    },
    selfPid: 1,
  };
  return { probe, pids, ports };
}

const FAKE_PID = 424242;
/** Hora de inicio del proceso anotada en el registro (formato nuevo, C8). */
const FAKE_PROCESS_START = 1_700_000_000_000;

/** processStart null: registro viejo, sin la hora de inicio del proceso. */
function writePid(dir: string, startedAt = Date.now() - 60_000, processStart: number | null = FAKE_PROCESS_START): void {
  const record = { pid: FAKE_PID, startedAt, autostart: false, ...(processStart === null ? {} : { processStart }) };
  writeFileSync(join(dir, PID_FILE), JSON.stringify(record));
}

describe("origen en uso: código 5", () => {
  it("el código es 5 y está exportado", () => {
    expect(EXIT_SOURCE_RUNNING).toBe(5);
  });

  it("PID vivo y fresco en el origen: 5, el mensaje exacto sin rutas, y no crea ni .migrando ni la carpeta de datos", async () => {
    const root = tempDir();
    const origin = makeOrigin(root, { port: 47911 });
    writePid(origin.dir);
    ageAll(origin.dir);
    const before = tree(origin.dir);
    const to = join(root, "datos");
    const { platform, runs } = fakeWindows();
    const { probe, pids } = fakeProbe({ alive: [FAKE_PID] });
    const result = await migrateIfStopped({ from: origin.dir, to, platform, warn: () => {} }, (from) =>
      sourceRunning(from, probe),
    );
    expect(result.code).toBe(EXIT_SOURCE_RUNNING);
    expect(result.message).toBe(RUNNING_TEXT);
    expect(pids).toEqual([FAKE_PID]);
    expect(existsSync(to)).toBe(false);
    expect(runs).toEqual([]);
    expect(tree(origin.dir)).toEqual(before);
  });

  it("puerto de SU config ocupado (sin PID): 5, y se probó ese puerto", async () => {
    const root = tempDir();
    const origin = makeOrigin(root, { port: 47912 });
    const to = join(root, "datos");
    const { platform, runs } = fakeWindows();
    const { probe, ports } = fakeProbe({ busyPorts: [47912] });
    const result = await migrateIfStopped({ from: origin.dir, to, platform, warn: () => {} }, (from) =>
      sourceRunning(from, probe),
    );
    expect(result.code).toBe(EXIT_SOURCE_RUNNING);
    expect(result.message).toBe(RUNNING_TEXT);
    expect(ports).toEqual([47912]);
    expect(existsSync(to)).toBe(false);
    expect(runs).toEqual([]);
  });

  it("PID muerto, PID de antes de reiniciar el equipo o PID propio, y puerto libre: migra (0)", async () => {
    for (const variant of ["muerto", "viejo", "propio"] as const) {
      const root = tempDir();
      const origin = makeOrigin(root, { port: 47913 });
      const to = join(root, "datos");
      if (variant === "viejo") writePid(origin.dir, Date.now() - 10 * 3_600_000);
      else writePid(origin.dir);
      const { probe, ports } = fakeProbe({ alive: variant === "muerto" ? [] : [FAKE_PID] });
      if (variant === "propio") probe.selfPid = FAKE_PID;
      const result = await migrateIfStopped(
        { from: origin.dir, to, platform: fakeWindows().platform, warn: () => {} },
        (from) => sourceRunning(from, probe),
      );
      expect(result.code, variant).toBe(EXIT_MIGRATED);
      expect(ports, variant).toEqual([47913]);
      expectImages(to, origin.images);
    }
  });

  it("antes que E1 y E2: destino ya migrado + origen corriendo = 5 y el destino no cambia", async () => {
    for (const withStage of [false, true]) {
      const root = tempDir();
      const origin = makeOrigin(root);
      writePid(origin.dir);
      const to = join(root, "datos");
      mkdirSync(to);
      writeFileSync(join(to, CONFIG_FILE), JSON.stringify({ token: "f".repeat(64) }));
      if (withStage) {
        mkdirSync(join(to, MIGRATING_DIR));
        writeFileSync(join(to, MIGRATING_DIR, OBS_FILE), "sobrante");
      }
      ageAll(to);
      const before = tree(to);
      const { platform, runs } = fakeWindows();
      const { probe } = fakeProbe({ alive: [FAKE_PID] });
      const result = await migrateIfStopped({ from: origin.dir, to, platform, warn: () => {} }, (from) =>
        sourceRunning(from, probe),
      );
      expect(result.code, withStage ? "E2" : "E1").toBe(EXIT_SOURCE_RUNNING);
      expect(tree(to)).toEqual(before);
      expect(runs).toEqual([]);
    }
  });

  it("si no se puede comprobar (el probe falla): error 1 y no se crea nada", async () => {
    const root = tempDir();
    const origin = makeOrigin(root);
    const to = join(root, "datos");
    const result = await migrateIfStopped(
      { from: origin.dir, to, platform: fakeWindows().platform, warn: () => {} },
      () => Promise.reject(new Error(`EACCES: algo en ${origin.dir}`)),
    );
    expect(result.code).toBe(EXIT_MIGRATE_ERROR);
    expect(result.message).not.toContain(root);
    expect(existsSync(to)).toBe(false);
  });
});

// C8 (plan, sección 11): un PID no confirmado (otro node.exe con otra hora,
// otro programa, registro viejo sin hora) no cuenta como origen corriendo:
// decide solo el puerto de SU config (ocupado = 5, libre = sigue).
describe("C8: --migrate-from con un PID no confirmado", () => {
  const variants = [
    { name: "PID reutilizado por otro node.exe que arrancó después", processStart: FAKE_PROCESS_START, windowsStart: FAKE_PROCESS_START + 60_000 },
    { name: "PID de otro programa", processStart: FAKE_PROCESS_START, windowsStart: null },
    { name: "registro viejo sin hora", processStart: null, windowsStart: undefined },
  ];

  it("puerto libre: sigue y migra (0)", async () => {
    for (const variant of variants) {
      const root = tempDir();
      const origin = makeOrigin(root, { port: 47921 });
      writePid(origin.dir, undefined, variant.processStart);
      const to = join(root, "datos");
      const { probe, ports } = fakeProbe({ alive: [FAKE_PID], windowsStart: variant.windowsStart });
      const result = await migrateIfStopped(
        { from: origin.dir, to, platform: fakeWindows().platform, warn: () => {} },
        (from) => sourceRunning(from, probe),
      );
      expect(result.code, variant.name).toBe(EXIT_MIGRATED);
      expect(ports, variant.name).toEqual([47921]);
      expectImages(to, origin.images);
      expect(sha(tokenOf(to)), variant.name).toBe(sha(origin.token));
    }
  });

  it("puerto de SU config ocupado: 5, decidido por el puerto, y no se crea nada", async () => {
    for (const variant of variants) {
      const root = tempDir();
      const origin = makeOrigin(root, { port: 47922 });
      writePid(origin.dir, undefined, variant.processStart);
      ageAll(origin.dir);
      const before = tree(origin.dir);
      const to = join(root, "datos");
      const { platform, runs } = fakeWindows();
      const { probe, ports } = fakeProbe({ alive: [FAKE_PID], busyPorts: [47922], windowsStart: variant.windowsStart });
      const result = await migrateIfStopped({ from: origin.dir, to, platform, warn: () => {} }, (from) =>
        sourceRunning(from, probe),
      );
      expect(result.code, variant.name).toBe(EXIT_SOURCE_RUNNING);
      expect(result.message, variant.name).toBe(RUNNING_TEXT);
      expect(ports, variant.name).toEqual([47922]);
      expect(existsSync(to), variant.name).toBe(false);
      expect(runs, variant.name).toEqual([]);
      // El registro del origen no se toca con el puerto ocupado.
      expect(tree(origin.dir), variant.name).toEqual(before);
    }
  });
});

describe("migración de iconos/: revisión adversarial", () => {
  it("iconos/ del origen que es un junction: no se sigue, un aviso sin ruta y el resto migra", () => {
    const root = tempDir();
    const origin = makeOrigin(root, { images: 0 });
    const target = join(root, "imagenes-de-otro");
    mkdirSync(target);
    const img = image("ajena");
    writeFileSync(join(target, img.name), img.data);
    symlinkSync(target, join(origin.dir, ICON_IMAGES_DIR), "junction");
    const targetBefore = tree(target);
    const to = join(root, "datos");
    const warns: string[] = [];
    const result = migrate({ from: origin.dir, to, platform: fakeWindows().platform, warn: (line) => warns.push(line) });
    expect(result.code).toBe(EXIT_MIGRATED);
    expect(existsSync(join(to, ICON_IMAGES_DIR))).toBe(false);
    expect(sha(tokenOf(to))).toBe(sha(origin.token));
    expect(warns.filter((line) => line.includes(ICON_IMAGES_DIR))).toHaveLength(1);
    expect(warns.join("\n")).not.toContain(root);
    expect(tree(target)).toEqual(targetBefore);
  });

  it("E2 con un junction plantado en .migrando/iconos: error, no se borra nada ni se sigue el enlace", () => {
    const root = tempDir();
    const origin = makeOrigin(root);
    const to = join(root, "datos");
    mkdirSync(join(to, MIGRATING_DIR, ICON_IMAGES_DIR), { recursive: true });
    writeFileSync(join(to, CONFIG_FILE), JSON.stringify({ token: "e".repeat(64) }));
    const target = join(root, "no-borrar");
    mkdirSync(target);
    writeFileSync(join(target, "importante.txt"), "no tocar");
    symlinkSync(target, join(to, MIGRATING_DIR, ICON_IMAGES_DIR, image("x").name), "junction");
    const before = tree(to);
    const targetBefore = tree(target);
    const result = migrate({ from: origin.dir, to, platform: fakeWindows().platform, warn: () => {} });
    expect(result.code).toBe(EXIT_MIGRATE_ERROR);
    expect(result.message).not.toContain(root);
    expect(tree(to)).toEqual(before);
    expect(tree(target)).toEqual(targetBefore);
  });

  it("error de node al leer una imagen del origen: 1, solo el código (sin ruta) y no se crea nada", () => {
    const root = tempDir();
    const origin = makeOrigin(root);
    const to = join(root, "datos");
    const victim = origin.images[0]!.name;
    const fs: MigrateFs = {
      ...realMigrateFs,
      readFile(path) {
        if (basename(path) === victim) {
          throw Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: "EACCES" });
        }
        return realMigrateFs.readFile(path);
      },
    };
    const { platform, runs } = fakeWindows();
    const result = migrate({ from: origin.dir, to, platform, warn: () => {}, fs });
    expect(result.code).toBe(EXIT_MIGRATE_ERROR);
    expect(result.message).toContain(victim);
    expect(result.message).toContain("EACCES");
    expect(result.message).not.toContain(root);
    expect(result.message).not.toContain("permission denied");
    expect(existsSync(to)).toBe(false);
    expect(runs).toEqual([]);
  });

  it("origen relativo: no se mira (sería contra la carpeta actual) y es error 1 sin crear nada", async () => {
    const root = tempDir();
    const to = join(root, "datos");
    const asked: string[] = [];
    const result = await migrateIfStopped(
      { from: "origen-relativo-minideck", to, platform: fakeWindows().platform, warn: () => {} },
      async (from) => {
        asked.push(from);
        return true;
      },
    );
    expect(result.code).toBe(EXIT_MIGRATE_ERROR);
    expect(asked).toEqual([]);
    expect(existsSync(to)).toBe(false);
  });
});

describe("origen en uso desde main (findRunning inyectado)", () => {
  async function boot(argv: string[], app: string, findRunning: (dir: string) => Promise<boolean>) {
    const out: string[] = [];
    const err: string[] = [];
    const exits: number[] = [];
    const started: unknown[] = [];
    await main(argv, {
      platform: fakeWindows().platform,
      appDir: app,
      print: (line) => out.push(line),
      printError: (line) => err.push(line),
      exit: (code) => void exits.push(code),
      run: (options) => void started.push(options),
      findRunning,
    });
    return { out, err, exits, started };
  }

  it("origen corriendo: sale con 5, mensaje exacto por la salida de error, sin rutas; se miró el ORIGEN", async () => {
    const root = tempDir();
    const app = join(root, "programa");
    mkdirSync(app);
    const origin = makeOrigin(root);
    const to = join(root, "datos");
    const asked: string[] = [];
    const r = await boot(["--data-dir", to, "--migrate-from", origin.dir], app, async (dir) => {
      asked.push(dir);
      return true;
    });
    expect(r.exits).toEqual([EXIT_SOURCE_RUNNING]);
    expect(r.err).toEqual([RUNNING_TEXT]);
    expect(r.started).toEqual([]);
    expect(asked).toEqual([origin.dir]);
    expect(existsSync(to)).toBe(false);
  });

  it("origen detenido: migra y sale con 0; con el destino ya migrado, 3", async () => {
    const root = tempDir();
    const app = join(root, "programa");
    mkdirSync(app);
    const origin = makeOrigin(root);
    const to = join(root, "datos");
    const asked: string[] = [];
    const stopped = async (dir: string) => {
      asked.push(dir);
      return false;
    };
    const r = await boot(["--data-dir", to, "--migrate-from", origin.dir], app, stopped);
    expect(r.exits).toEqual([EXIT_MIGRATED]);
    expect(asked).toEqual([origin.dir]);
    expectImages(to, origin.images);
    const again = await boot(["--data-dir", to, "--migrate-from", origin.dir], app, stopped);
    expect(again.exits).toEqual([EXIT_NOTHING_TO_MIGRATE]);
    expect(r.started).toEqual([]);
  });
});

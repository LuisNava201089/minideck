// Migración del modo repo al modo instalado:
//
//   node src/index.ts --data-dir <destino> --migrate-from <origen>
//
// Copia (nunca mueve) los archivos de la lista de src/data-files.ts y las
// imágenes de iconos/ desde la carpeta server/ del repo hasta la carpeta de
// datos, y sale sin arrancar el servidor. El token no cambia:
// config.local.json se copia byte a byte.
//
// Códigos de salida (el instalador trata 0 y 3 como éxito, 5 como "reintentar";
// cualquier otro, también un crash de node, como error):
//   0  migrado (o se terminó de limpiar una migración que ya había terminado)
//   3  nada que migrar: el destino ya tiene config.local.json
//   5  el MiniDeck del repo (el origen) está corriendo: no se tocó nada
//   1  error: no se copió nada utilizable; los mensajes nunca llevan rutas ni contenido
//
// Origen en uso (migrateIfStopped): ANTES de todo, también antes de E1 y E2,
// si el origen tiene un PID CONFIRMADO (node.exe con la hora de inicio
// anotada) o el puerto de su config está ocupado, sale con 5 sin crear la
// carpeta de datos ni .migrando. Un PID no confirmado no cuenta: decide el puerto.
//
// Imágenes: de iconos/ del origen solo entradas tipo archivo cuyo nombre en
// minúsculas es <sha256>.png y cuyo contenido da ese sha256, hasta el tope de
// icon-store. Nunca temporales tmp-*.part, enlaces ni subcarpetas. Un .png
// cuyo hash no calza no se copia (una línea de aviso, sin ruta).
//
// Atomicidad: todo se escribe primero en <destino>/.migrando (las imágenes en
// .migrando/iconos/), con fsync, se compara byte a byte con lo leído del
// origen y recién entonces se renombra cada archivo a su lugar: los de la
// lista, después las imágenes y config.local.json al ÚLTIMO; y se borra
// .migrando. Mientras .migrando exista el servidor no arranca ni crea un token.
//
// Estados del destino, evaluados en este orden:
//   E1 sin .migrando, con config  -> 3, no se toca nada.
//   E2 con .migrando, con config  -> la anterior ya terminó (config va al
//      último): se valida y se borra .migrando, 0. No se mira el origen.
//   E3 con .migrando, sin config  -> el intento anterior nunca entró en uso:
//      lo de la lista que esté en el destino se reemplaza con la copia nueva.
//   E4 sin .migrando, sin config  -> lo idéntico se salta; lo distinto es un
//      error con el nombre del archivo y no se mueve nada (imágenes incluidas).
import { createHash } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseConfig } from "./config.ts";
import {
  CONFIG_FILE,
  ICON_IMAGES_DIR,
  ICON_IMAGE_FILE_RE,
  MIGRATED_FILES,
  MIGRATING_DIR,
  assertOnlyMigratedFiles,
} from "./data-files.ts";
import type { EntryKind, ListDir, NameKey } from "./data-files.ts";
import { errorCode, safeMessage } from "./errors.ts";
import { MAX_STORED_ICONS } from "./icon-store.ts";
import { runningInstance } from "./instance.ts";
import type { ProbeDeps } from "./instance.ts";
import { canonicalPath } from "./platform/data-dir.ts";
import type { Platform } from "./platform/index.ts";

export const MIGRATE_FLAG = "--migrate-from";
export const EXIT_MIGRATED = 0;
export const EXIT_MIGRATE_ERROR = 1;
export const EXIT_NOTHING_TO_MIGRATE = 3;
/** El MiniDeck del repo (el origen) está corriendo: el instalador ofrece reintentar. */
export const EXIT_SOURCE_RUNNING = 5;

const SOURCE_RUNNING =
  "El MiniDeck del repo está corriendo: detenlo (npm run autostart:stop en su carpeta server) y vuelve a intentar.";

/**
 * true si el MiniDeck del origen está corriendo: su archivo de PID está
 * confirmado (node.exe que arrancó a la hora anotada), o el puerto de SU
 * config está ocupado.
 * Es la misma comprobación que hace cada arranque (runningInstance) con la
 * carpeta del origen, que en modo repo es su carpeta de datos. Solo lee.
 */
export async function sourceRunning(from: string, probe: ProbeDeps): Promise<boolean> {
  return (await runningInstance(from, probe)) !== null;
}

/**
 * migrate(), pero antes de todo (también antes de E1 y E2) mira si el origen
 * está corriendo: si lo está, 5 y no se toca nada. Si no se puede saber, 1:
 * nunca se migra a ciegas desde un MiniDeck que puede estar escribiendo.
 */
export async function migrateIfStopped(
  options: MigrateOptions,
  isRunning: (from: string) => Promise<boolean>,
): Promise<MigrateResult> {
  // Una ruta relativa o mal formada no se mira (sería contra la carpeta
  // actual): migrate() la rechaza sin tocar nada.
  if (options.platform.localPath(options.from) !== null) {
    let running: boolean;
    try {
      running = await isRunning(resolve(options.from));
    } catch {
      return {
        code: EXIT_MIGRATE_ERROR,
        message: "No se pudo comprobar si el MiniDeck del repo está corriendo. No se cambió nada.",
      };
    }
    if (running) return { code: EXIT_SOURCE_RUNNING, message: SOURCE_RUNNING };
  }
  return migrate(options);
}

/**
 * Lo que la migración usa del disco. A propósito no hay forma de copiar un
 * archivo con sus permisos: se leen bytes y se escriben dentro de la carpeta
 * ya protegida, así heredan su protección y no la del origen.
 */
export interface MigrateFs {
  /** Tipo sin seguir enlaces; null si no existe. */
  kind(path: string): EntryKind | null;
  list: ListDir;
  readFile(path: string): Buffer;
  /** Crea el archivo (falla si ya existe). */
  writeNew(path: string, data: Uint8Array): void;
  fsync(path: string): void;
  /** Reemplaza el destino si existe. */
  rename(from: string, to: string): void;
  /** Sin padres: el destino ya existe. */
  mkdir(path: string): void;
  removeFile(path: string): void;
  /** Solo carpetas vacías. */
  removeDir(path: string): void;
}

function kindOf(path: string): EntryKind | null {
  try {
    const stat = lstatSync(path);
    return stat.isSymbolicLink() ? "other" : stat.isDirectory() ? "dir" : stat.isFile() ? "file" : "other";
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export const realMigrateFs: MigrateFs = {
  kind: kindOf,
  list: (dir) => readdirSync(dir).map((name) => ({ name, kind: kindOf(join(dir, name)) ?? "other" })),
  readFile: (path) => readFileSync(path),
  writeNew: (path, data) => writeFileSync(path, data, { flag: "wx" }),
  fsync(path) {
    const fd = openSync(path, "r+");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  },
  rename: (from, to) => renameSync(from, to),
  mkdir: (path) => mkdirSync(path),
  removeFile: (path) => unlinkSync(path),
  removeDir: (path) => rmdirSync(path),
};

export interface MigrateOptions {
  /** Carpeta de origen (server/ del repo). Ruta absoluta. */
  from: string;
  /** Carpeta de datos de destino. Ruta absoluta, ya validada contra appDir. */
  to: string;
  platform: Platform;
  /** Avisos de permisos (sin rutas). */
  warn: (line: string) => void;
  /** Solo las pruebas lo cambian (para inyectar fallos). */
  fs?: MigrateFs;
}

export interface MigrateResult {
  code: number;
  /** Una línea para la consola. Sin rutas ni contenido de archivos. */
  message: string;
}

/** Error con un mensaje que ya se puede mostrar (sin rutas ni contenido). */
class MigrateError extends Error {}

const fail = (message: string): never => {
  throw new MigrateError(message);
};

const UNFINISHED =
  "La migración no terminó: vuelve a correrla. Mientras tanto MiniDeck no arranca con esa carpeta de datos.";

/** Corre `fn`; si falla, un mensaje con el paso, el nombre del archivo y solo el código del error. */
function step<T>(what: string, name: string, fn: () => T, after = ""): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof MigrateError) throw err;
    const code = errorCode(err) ?? "error";
    return fail(`No se pudo ${what} ${name} (${code}).${after ? ` ${after}` : ""}`);
  }
}

/** Errores propios del servidor (ya sin rutas) tal cual; de los de node, solo el código. */
function ours<T>(fn: () => T, prefix = ""): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof MigrateError) throw err;
    return fail(`${prefix}${safeMessage(err)}`);
  }
}

function safeKind(fs: MigrateFs, path: string, label: string): EntryKind | null {
  return step("revisar", label, () => fs.kind(path));
}

/** Borra .migrando solo si es una carpeta de verdad con solo archivos migrables. */
function removeStage(fs: MigrateFs, stage: string, kind: EntryKind, key: NameKey): void {
  if (kind !== "dir") {
    fail(`${MIGRATING_DIR} en la carpeta de datos no es una carpeta (es un archivo, un enlace o un junction): revísala a mano.`);
  }
  // El listado pasa por step: un error de node trae la ruta y aquí solo sale el código.
  const list: ListDir = (dir) => step("leer", MIGRATING_DIR, () => fs.list(dir));
  ours(() => assertOnlyMigratedFiles(stage, list, join, key));
  for (const entry of list(stage)) {
    const path = join(stage, entry.name);
    if (entry.kind === "dir") {
      // La guarda ya comprobó que es iconos/ con solo imágenes.
      for (const image of list(path)) fs.removeFile(join(path, image.name));
      fs.removeDir(path);
    } else {
      fs.removeFile(path);
    }
  }
  fs.removeDir(stage);
}

const PNG_EXT = ".png";
const sha256 = (data: Buffer): string => createHash("sha256").update(data).digest("hex");
/** Cómo se nombra una imagen en los mensajes: sin rutas. */
const imageLabel = (name: string): string => `${name} (${ICON_IMAGES_DIR})`;

/**
 * Las imágenes de iconos/ del origen que se copian: nombre en minúsculas ->
 * bytes. Solo entradas tipo archivo, <sha256>.png con ese mismo hash, hasta
 * MAX_STORED_ICONS. Lo demás se ignora; lo que se parece a una imagen pero no
 * se copia, con una línea de aviso (sin rutas).
 */
function readOriginImages(fs: MigrateFs, from: string, warn: (line: string) => void): Map<string, Buffer> {
  const images = new Map<string, Buffer>();
  const dir = join(from, ICON_IMAGES_DIR);
  const kind = safeKind(fs, dir, ICON_IMAGES_DIR);
  if (kind === null) return images;
  if (kind !== "dir") {
    // Un enlace o junction nunca se sigue.
    warn(
      `Aviso: ${ICON_IMAGES_DIR} en la carpeta de origen no es una carpeta normal (archivo, enlace o junction): ` +
        "no se copió ninguna imagen.",
    );
    return images;
  }
  const candidates = step("leer", ICON_IMAGES_DIR, () => fs.list(dir))
    .filter((entry) => entry.kind === "file" && ICON_IMAGE_FILE_RE.test(entry.name.toLowerCase()))
    .map((entry) => ({ raw: entry.name, name: entry.name.toLowerCase() }))
    // Orden fijo: con más del tope, siempre se copian las mismas.
    .sort((a, b) => (a.name === b.name ? (a.raw < b.raw ? -1 : 1) : a.name < b.name ? -1 : 1));
  let overCap = 0;
  for (const { raw, name } of candidates) {
    if (images.has(name)) continue;
    if (images.size >= MAX_STORED_ICONS) {
      overCap++;
      continue;
    }
    const data = step("leer", imageLabel(name), () => fs.readFile(join(dir, raw)));
    if (sha256(data) !== name.slice(0, -PNG_EXT.length)) {
      warn(`Aviso: la imagen ${name} no coincide con su nombre (no es la que guardó MiniDeck): no se copió.`);
      continue;
    }
    images.set(name, data);
  }
  if (overCap > 0) {
    warn(`Aviso: el origen tiene más de ${MAX_STORED_ICONS} imágenes: se copiaron ${MAX_STORED_ICONS} y ${overCap} no.`);
  }
  return images;
}

/** Algo que se copia: dónde se escribe primero, adónde se mueve y qué bytes lleva. */
interface Item {
  /** Para los mensajes: nombre sin rutas. */
  label: string;
  staged: string;
  final: string;
  data: Buffer;
  /** config: se escribe con writePrivateFile y se mueve al último. image: va a iconos/. */
  kind: "file" | "image" | "config";
}

/** Lee y valida el origen sin escribir nada. Devuelve los archivos en el orden en que se mueven. */
function readOrigin(fs: MigrateFs, from: string): Map<string, Buffer> {
  if (safeKind(fs, from, "la carpeta de origen") !== "dir") {
    fail("La carpeta de origen no existe o no es una carpeta (los enlaces y junctions no valen).");
  }
  const files = new Map<string, Buffer>();
  for (const name of MIGRATED_FILES) {
    const path = join(from, name);
    const kind = safeKind(fs, path, name);
    if (kind === null) continue;
    if (kind !== "file") fail(`${name} en la carpeta de origen no es un archivo normal (carpeta, enlace o junction).`);
    files.set(name, step("leer", name, () => fs.readFile(path)));
  }
  const config = files.get(CONFIG_FILE);
  if (!config) return fail(`La carpeta de origen no tiene ${CONFIG_FILE}: no hay nada que migrar desde ahí.`);
  ours(() => parseConfig(config.toString("utf8")), "Origen: ");
  return files;
}

export function migrate(options: MigrateOptions): MigrateResult {
  try {
    return run(options);
  } catch (err) {
    if (err instanceof MigrateError) return { code: EXIT_MIGRATE_ERROR, message: err.message };
    // Un error inesperado de node puede traer rutas: solo el código.
    const code = errorCode(err) ?? "error";
    return { code: EXIT_MIGRATE_ERROR, message: `La migración falló (${code}). ${UNFINISHED}` };
  }
}

function run(options: MigrateOptions): MigrateResult {
  const fs = options.fs ?? realMigrateFs;
  const { platform } = options;

  // 1. Rutas: solo texto y rutas reales. Nada se crea ni se protege todavía.
  if (platform.localPath(options.from) === null) {
    fail(`${MIGRATE_FLAG} necesita una ruta absoluta local (en Windows, con letra de unidad).`);
  }
  if (platform.localPath(options.to) === null) {
    fail("La carpeta de datos debe ser una ruta absoluta local (en Windows, con letra de unidad).");
  }
  const from = resolve(options.from);
  const to = resolve(options.to);
  const realFrom = canonicalPath(from);
  const realTo = canonicalPath(to);
  if (platform.isSameOrInside(realFrom, realTo) || platform.isSameOrInside(realTo, realFrom)) {
    fail("La carpeta de origen y la de datos no pueden ser la misma ni estar una dentro de la otra.");
  }

  // 2. Estado del destino.
  const toKind = safeKind(fs, to, "la carpeta de datos");
  if (toKind !== null && toKind !== "dir") {
    fail("La carpeta de datos no es una carpeta (es un archivo, un enlace o un junction).");
  }
  const stage = join(to, MIGRATING_DIR);
  const stageKind = toKind ? safeKind(fs, stage, MIGRATING_DIR) : null;
  const configKind = toKind ? safeKind(fs, join(to, CONFIG_FILE), CONFIG_FILE) : null;
  if (configKind !== null && configKind !== "file") {
    fail(`${CONFIG_FILE} en la carpeta de datos no es un archivo normal: revísalo a mano.`);
  }
  if (configKind && stageKind === null) {
    // E1
    return {
      code: EXIT_NOTHING_TO_MIGRATE,
      message: `Nada que migrar: la carpeta de datos ya tiene ${CONFIG_FILE}. No se cambió nada.`,
    };
  }
  if (configKind && stageKind !== null) {
    // E2: config se mueve al último, así que la anterior terminó; solo falta limpiar.
    step("borrar la carpeta de trabajo", MIGRATING_DIR, () => removeStage(fs, stage, stageKind, platform.fileNameKey));
    return { code: EXIT_MIGRATED, message: "La migración anterior ya había terminado: se borró su carpeta de trabajo." };
  }

  // 3. Origen: existe, es una carpeta real y tiene una config válida.
  const files = readOrigin(fs, from);
  const images = readOriginImages(fs, from, options.warn);

  // 4. Qué copiar. E3: lo del intento anterior se reemplaza. E4: idéntico se salta, distinto es error.
  const retry = stageKind !== null;
  const copy: string[] = [];
  const conflicts: string[] = [];
  let skipped = 0;
  for (const [name, data] of files) {
    const there = join(to, name);
    const kind = toKind && name !== CONFIG_FILE ? safeKind(fs, there, name) : null;
    if (kind === null || retry) copy.push(name);
    else if (kind === "file" && step("leer", name, () => fs.readFile(there)).equals(data)) skipped++;
    else conflicts.push(name);
  }
  // Imágenes: igual que los demás archivos, dentro de iconos/ del destino.
  const imagesDir = join(to, ICON_IMAGES_DIR);
  const imagesDirKind = toKind && images.size > 0 ? safeKind(fs, imagesDir, ICON_IMAGES_DIR) : null;
  if (imagesDirKind !== null && imagesDirKind !== "dir") {
    // Antes de mirar adentro: un junction nunca se sigue.
    fail(`${ICON_IMAGES_DIR} en la carpeta de datos no es una carpeta (es un archivo, un enlace o un junction): revísala a mano.`);
  }
  const copyImages: string[] = [];
  let skippedImages = 0;
  for (const [name, data] of images) {
    const there = join(imagesDir, name);
    const kind = imagesDirKind ? safeKind(fs, there, imageLabel(name)) : null;
    if (kind === null || retry) copyImages.push(name);
    else if (kind === "file" && step("leer", imageLabel(name), () => fs.readFile(there)).equals(data)) skippedImages++;
    else conflicts.push(imageLabel(name));
  }
  if (conflicts.length > 0) {
    fail(
      `${conflicts.join(", ")}: ya está en la carpeta de datos y es distinto del de origen. ` +
        "Muévelo fuera de esa carpeta (o bórralo si sobra) y vuelve a migrar. No se copió nada.",
    );
  }

  // En el orden en que se mueven: los de la lista, las imágenes y config.local.json al último.
  const fileItem = (name: string): Item => ({
    label: name,
    staged: join(stage, name),
    final: join(to, name),
    data: files.get(name)!,
    kind: name === CONFIG_FILE ? "config" : "file",
  });
  const items: Item[] = [
    ...copy.filter((name) => name !== CONFIG_FILE).map(fileItem),
    ...copyImages.map((name) => ({
      label: imageLabel(name),
      staged: join(stage, ICON_IMAGES_DIR, name),
      final: join(imagesDir, name),
      data: images.get(name)!,
      kind: "image" as const,
    })),
    ...copy.filter((name) => name === CONFIG_FILE).map(fileItem),
  ];

  // 5. Carpeta de datos: guarda de carpeta ajena y protección, antes de escribir dentro.
  ours(() => platform.preparePrivateDir(to, options.warn));
  if (retry) step("borrar la carpeta de trabajo", MIGRATING_DIR, () => removeStage(fs, stage, stageKind, platform.fileNameKey));
  step("crear la carpeta de trabajo", MIGRATING_DIR, () => fs.mkdir(stage));
  if (copyImages.length > 0) {
    step("crear la carpeta de trabajo", MIGRATING_DIR, () => fs.mkdir(join(stage, ICON_IMAGES_DIR)), UNFINISHED);
  }

  // 6. Escribir con fsync. config por writePrivateFile (ACL propia, sin herencia).
  for (const item of items) {
    step(
      "escribir",
      item.label,
      () => (item.kind === "config" ? platform.writePrivateFile(item.staged, item.data, options.warn) : fs.writeNew(item.staged, item.data)),
      UNFINISHED,
    );
    step("guardar en disco", item.label, () => fs.fsync(item.staged), UNFINISHED);
  }

  // 7. Comparar byte a byte lo escrito con lo leído del origen.
  for (const item of items) {
    const written = step("leer de vuelta", item.label, () => fs.readFile(item.staged), UNFINISHED);
    if (!written.equals(item.data)) fail(`La copia de ${item.label} no coincide con el origen. ${UNFINISHED}`);
  }

  // 8. A su lugar: config.local.json al último. iconos/ se crea recién antes de mover la primera imagen.
  let imagesDirReady = imagesDirKind === "dir";
  for (const item of items) {
    if (item.kind === "image" && !imagesDirReady) {
      step("crear", ICON_IMAGES_DIR, () => fs.mkdir(imagesDir), UNFINISHED);
      imagesDirReady = true;
    }
    step("mover", item.label, () => fs.rename(item.staged, item.final), UNFINISHED);
  }

  // 9. Limpiar. Si falla, todo ya está en su lugar: el reintento es E2.
  step("borrar la carpeta de trabajo", MIGRATING_DIR, () => removeStage(fs, stage, "dir", platform.fileNameKey),
    "Todo se copió, pero vuelve a correr la migración para terminar de limpiar.");

  return {
    code: EXIT_MIGRATED,
    message:
      `Migración completa: ${copy.length} archivo(s) copiado(s)` +
      (skipped > 0 ? `, ${skipped} ya estaba(n) igual(es)` : "") +
      (images.size > 0
        ? `; ${copyImages.length} imagen(es) copiada(s)` + (skippedImages > 0 ? `, ${skippedImages} ya estaba(n)` : "")
        : "") +
      ". El token no cambió y el origen quedó intacto.",
  };
}

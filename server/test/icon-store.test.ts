// Almacén de imágenes: <datos>/iconos/<sha256>.png, en carpetas temporales.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ICON_IMAGES_DIR } from "../src/data-files.ts";
import { IconError } from "../src/icon-error.ts";
import { ICON_HASH_RE, MAX_STORED_ICONS, createIconStore } from "../src/icon-store.ts";
import { HTML_BYTES, JPEG_BYTES, makePng } from "./png-helpers.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "minideck-store-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** Lo que hay en una carpeta ([] si no existe). */
const list = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);

function codeOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    return err instanceof IconError ? err.code : `otro: ${(err as Error).message}`;
  }
}

describe("almacén de imágenes", () => {
  it("put guarda en iconos/<sha256>.png y devuelve el hash; get lo devuelve igual", () => {
    const dir = tempDir();
    const store = createIconStore(dir);
    const png = makePng({ width: 32, height: 32 });
    const hash = store.put(png);
    expect(hash).toBe(sha(png));
    expect(hash).toMatch(ICON_HASH_RE);
    expect(store.dir).toBe(join(dir, ICON_IMAGES_DIR));
    expect(list(join(dir, ICON_IMAGES_DIR))).toEqual([`${hash}.png`]);
    expect(store.has(hash)).toBe(true);
    expect(store.get(hash)?.equals(png)).toBe(true);
  });

  it("guardar dos veces lo mismo no duplica", () => {
    const dir = tempDir();
    const store = createIconStore(dir);
    const png = makePng();
    expect(store.put(png)).toBe(store.put(png));
    expect(list(join(dir, ICON_IMAGES_DIR))).toHaveLength(1);
  });

  it("put rechaza lo que no es un PNG válido y chico (invalid_image), sin escribir nada", () => {
    const dir = tempDir();
    const store = createIconStore(dir);
    for (const bytes of [HTML_BYTES, JPEG_BYTES, makePng({ width: 300 }), makePng({ noEnd: true }), Buffer.alloc(0)]) {
      expect(codeOf(() => store.put(bytes))).toBe("invalid_image");
    }
    expect(existsSync(join(dir, ICON_IMAGES_DIR)) ? readdirSync(join(dir, ICON_IMAGES_DIR)) : []).toEqual([]);
  });

  it("hash que no existe o con formato malo: get null y has false, sin tocar otras rutas", () => {
    const dir = tempDir();
    const store = createIconStore(dir);
    writeFileSync(join(dir, "secreto.png"), makePng());
    for (const hash of ["b".repeat(64), "../secreto", "..\\secreto", "A".repeat(64), "a".repeat(63), "a".repeat(65), "", `${"a".repeat(64)}.png`]) {
      expect(store.get(hash), hash).toBeNull();
      expect(store.has(hash), hash).toBe(false);
    }
  });

  it("archivo corrupto en disco con nombre de hash: get null, sin lanzar", () => {
    const dir = tempDir();
    const store = createIconStore(dir);
    const hash = store.put(makePng());
    expect(hash).toMatch(ICON_HASH_RE);
    writeFileSync(join(dir, ICON_IMAGES_DIR, `${hash}.png`), HTML_BYTES);
    expect(() => store.get(hash)).not.toThrow();
    expect(store.get(hash)).toBeNull();
    // Contenido válido pero que no corresponde al nombre: tampoco.
    writeFileSync(join(dir, ICON_IMAGES_DIR, `${hash}.png`), makePng({ width: 20 }));
    expect(store.get(hash)).toBeNull();
  });

  it("tempPath da rutas distintas dentro de iconos/ con nombre tmp-<hex>.part", () => {
    const store = createIconStore(tempDir());
    const a = store.tempPath();
    const b = store.tempPath();
    expect(a).not.toBe(b);
    for (const path of [a, b]) {
      expect(path.startsWith(store.dir)).toBe(true);
      expect(path.slice(store.dir.length + 1)).toMatch(/^tmp-[0-9a-f]{16,64}\.part$/);
    }
  });

  it("cleanup borra temporales y las imágenes fuera de `keep`; deja las demás", () => {
    const dir = tempDir();
    const store = createIconStore(dir);
    const kept = store.put(makePng({ width: 10 }));
    const orphan = store.put(makePng({ width: 11 }));
    writeFileSync(join(store.dir, "tmp-0123456789abcdef.part"), "x");
    expect(store.cleanup(new Set([kept]))).toBe(2);
    expect(list(store.dir)).toEqual([`${kept}.png`]);
    expect(store.has(orphan)).toBe(false);
  });

  it("cleanup sin carpeta iconos/ no falla y no la crea", () => {
    const dir = tempDir();
    expect(createIconStore(dir).cleanup(new Set())).toBe(0);
    expect(existsSync(join(dir, ICON_IMAGES_DIR))).toBe(false);
  });

  it("cleanup no toca nada ajeno (ni siquiera lo mira si no es de la forma esperada)", () => {
    const dir = tempDir();
    const store = createIconStore(dir);
    mkdirSync(store.dir, { recursive: true });
    writeFileSync(join(store.dir, "nota.txt"), "x");
    store.cleanup(new Set());
    expect(list(store.dir)).toEqual(["nota.txt"]);
  });

  it(`tope de ${MAX_STORED_ICONS} imágenes: la siguiente da store_full`, () => {
    const dir = tempDir();
    const store = createIconStore(dir);
    mkdirSync(store.dir, { recursive: true });
    for (let i = 0; i < MAX_STORED_ICONS; i++) writeFileSync(join(store.dir, `${i.toString(16).padStart(64, "0")}.png`), "x");
    expect(codeOf(() => store.put(makePng()))).toBe("store_full");
  });
});

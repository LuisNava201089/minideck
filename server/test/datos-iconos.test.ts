// Guarda de carpeta ajena con la subcarpeta iconos/ (imágenes de los botones).
// La guarda es pura (lista inyectada); una prueba usa disco real en una
// carpeta temporal, con icacls falso.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CONFIG_FILE,
  ICON_IMAGES_DIR,
  MIGRATING_DIR,
  assertOnlyMiniDeckFiles,
  assertOnlyMigratedFiles,
} from "../src/data-files.ts";
import type { EntryKind } from "../src/data-files.ts";
import { foldCase } from "../src/platform/data-dir.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";

const HASH = "a".repeat(64);
const identity = (name: string): string => name;

/** Árbol falso: ruta posix → tipo. */
function lister(tree: Record<string, EntryKind>) {
  return (dir: string) =>
    Object.entries(tree)
      .filter(([path]) => posix.dirname(path) === dir)
      .map(([path, kind]) => ({ name: posix.basename(path), kind }));
}

function check(tree: Record<string, EntryKind>, key = identity): void {
  assertOnlyMiniDeckFiles("/d", lister(tree), posix.join, key);
}

describe("guarda de carpeta ajena: subcarpeta iconos/", () => {
  it("el nombre de la subcarpeta es 'iconos'", () => {
    expect(ICON_IMAGES_DIR).toBe("iconos");
  });

  it("acepta iconos/ vacía, con PNG nombrados por sha256 y con temporales tmp-<hex>.part", () => {
    expect(() => check({ [`/d/${CONFIG_FILE}`]: "file", "/d/iconos": "dir" })).not.toThrow();
    expect(() =>
      check({
        [`/d/${CONFIG_FILE}`]: "file",
        "/d/iconos": "dir",
        [`/d/iconos/${HASH}.png`]: "file",
        [`/d/iconos/${"0123456789abcdef".repeat(4)}.png`]: "file",
        "/d/iconos/tmp-0123456789abcdef.part": "file",
      }),
    ).not.toThrow();
  });

  it("rechaza dentro de iconos/ todo lo que no sea un PNG por hash o un temporal", () => {
    const bad: Record<string, Record<string, EntryKind>> = {
      foto: { "/d/iconos/foto.jpg": "file" },
      hashCorto: { [`/d/iconos/${"a".repeat(63)}.png`]: "file" },
      hashLargo: { [`/d/iconos/${"a".repeat(65)}.png`]: "file" },
      hashNoHex: { [`/d/iconos/${"g".repeat(64)}.png`]: "file" },
      otraExtension: { [`/d/iconos/${HASH}.jpg`]: "file" },
      sinExtension: { [`/d/iconos/${HASH}`]: "file" },
      pngComoCarpeta: { [`/d/iconos/${HASH}.png`]: "dir" },
      pngComoEnlace: { [`/d/iconos/${HASH}.png`]: "other" },
      subcarpeta: { "/d/iconos/otra": "dir" },
      temporalMalo: { "/d/iconos/tmp-xyz.part": "file" },
      config: { [`/d/iconos/${CONFIG_FILE}`]: "file" },
    };
    for (const [label, inside] of Object.entries(bad)) {
      expect(() => check({ "/d/iconos": "dir", ...inside }), label).toThrow(/no son de MiniDeck/);
    }
  });

  it("iconos/ como archivo o enlace (junction) es ajena", () => {
    expect(() => check({ "/d/iconos": "file" })).toThrow(/no son de MiniDeck/);
    expect(() => check({ "/d/iconos": "other" })).toThrow(/no son de MiniDeck/);
  });

  it("en posix los nombres distinguen mayúsculas: ICONOS/ y hash en mayúsculas son ajenos", () => {
    expect(() => check({ "/d/ICONOS": "dir" })).toThrow(/no son de MiniDeck/);
    expect(() => check({ "/d/iconos": "dir", [`/d/iconos/${"A".repeat(64)}.png`]: "file" })).toThrow(/no son de MiniDeck/);
  });

  it("en Windows (foldCase) Iconos/ y .PNG son el mismo nombre", () => {
    expect(() =>
      check({ "/d/Iconos": "dir", [`/d/Iconos/${"A".repeat(64)}.PNG`]: "file" }, foldCase),
    ).not.toThrow();
  });

  it("iconos/ dentro de .migrando no se acepta (la migración no la mueve)", () => {
    const tree = { [`/d/${MIGRATING_DIR}`]: "dir", [`/d/${MIGRATING_DIR}/iconos`]: "dir" } as Record<string, EntryKind>;
    expect(() => check(tree)).toThrow(/no son de MiniDeck/);
    expect(() => assertOnlyMigratedFiles(`/d/${MIGRATING_DIR}`, lister(tree), identity)).toThrow(/no son de MiniDeck/);
  });

  describe("Windows con disco real (icacls falso)", () => {
    const cleanups: (() => void)[] = [];
    afterEach(() => {
      for (const cleanup of cleanups.splice(0)) cleanup();
    });

    function tempDir(): string {
      const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-iconos-")));
      cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
      return dir;
    }

    function fakeWindows() {
      const runs: string[][] = [];
      const platform = createWindowsPlatform({
        account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
        runSync: (_command, args) => {
          runs.push(args);
          return { status: 0 };
        },
      });
      return { platform, runs };
    }

    it("carpeta de datos con iconos/ válida: se protege; con algo ajeno dentro: error y nada cambia", () => {
      const good = tempDir();
      writeFileSync(join(good, CONFIG_FILE), "{}");
      mkdirSync(join(good, "iconos"));
      writeFileSync(join(good, "iconos", `${HASH}.png`), "x");
      const ok = fakeWindows();
      expect(() => ok.platform.preparePrivateDir(good, () => {})).not.toThrow();
      expect(ok.runs).toHaveLength(2);

      const bad = tempDir();
      writeFileSync(join(bad, CONFIG_FILE), "{}");
      mkdirSync(join(bad, "iconos"));
      writeFileSync(join(bad, "iconos", "foto.jpg"), "x");
      const before = readdirSync(join(bad, "iconos"));
      const ko = fakeWindows();
      expect(() => ko.platform.preparePrivateDir(bad, () => {})).toThrow(/no son de MiniDeck/);
      expect(ko.runs).toEqual([]);
      expect(readdirSync(join(bad, "iconos"))).toEqual(before);
    });
  });
});

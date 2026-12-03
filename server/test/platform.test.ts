// Todo con dobles: no se ejecuta icacls, no se carga el teclado nativo y no
// se abre ningún programa.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_FILE, loadOrCreateConfig } from "../src/config.ts";
import { selectPlatform } from "../src/platform/index.ts";
import { createLinuxPlatform } from "../src/platform/linux.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import { createRobotKeyboard } from "../src/platform/robot.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import type { RunResult } from "../src/platform/windows.ts";

const ACCOUNT = "EQUIPO-DE-PRUEBA\\usuario-de-prueba";

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "minideck-test-"));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Run {
  command: string;
  args: string[];
  /** Lo que había en el archivo cuando se llamó a icacls. */
  contentAtCall: string;
}

function fakeWindows(results: RunResult[] = []) {
  const runs: Run[] = [];
  const platform = createWindowsPlatform({
    account: ACCOUNT,
    runSync: (command, args) => {
      runs.push({ command, args, contentAtCall: readFileSync(args[0] as string, "utf8") });
      return results[runs.length - 1] ?? { status: 0 };
    },
  });
  return { platform, runs };
}

describe("platform: selección", () => {
  it("elige por el identificador del sistema; lo desconocido cae en linux", () => {
    expect(selectPlatform("win32").name).toBe("windows");
    expect(selectPlatform("darwin").name).toBe("macos");
    expect(selectPlatform("linux").name).toBe("linux");
    expect(selectPlatform("freebsd").name).toBe("linux");
  });
});

describe("platform: cómo abrir", () => {
  it("windows usa rundll32 con el target como un único argumento", () => {
    const open = fakeWindows().platform.openCommand("C:\\a b\\c & d.txt", false);
    expect(open).toEqual({
      command: "rundll32.exe",
      args: ["url.dll,FileProtocolHandler", "C:\\a b\\c & d.txt"],
      options: { windowsVerbatimArguments: true },
    });
  });

  it("macos distingue app, ruta y URL", () => {
    const mac = createMacosPlatform();
    expect(mac.openCommand("Safari", false)).toEqual({ command: "open", args: ["-a", "Safari"], options: {} });
    expect(mac.openCommand("/tmp/a b.pdf", false)).toEqual({ command: "open", args: ["/tmp/a b.pdf"], options: {} });
    expect(mac.openCommand("https://example.com", true)).toEqual({
      command: "open",
      args: ["https://example.com"],
      options: {},
    });
    // Una URL sin "/" igual va como URL, no como nombre de app.
    expect(mac.openCommand("mailto:x", true).args).toEqual(["mailto:x"]);
  });

  it("linux usa xdg-open", () => {
    expect(createLinuxPlatform().openCommand("https://example.com", true)).toEqual({
      command: "xdg-open",
      args: ["https://example.com"],
      options: {},
    });
  });
});

describe("platform: teclado", () => {
  it("no carga el módulo nativo hasta la primera pulsación, y lo carga una sola vez", () => {
    const taps: unknown[][] = [];
    let loads = 0;
    const keyboard = createRobotKeyboard(() => {
      loads += 1;
      return { keyTap: (...args: unknown[]) => taps.push(args), typeString: (text: string) => taps.push(["texto", text]) };
    });
    expect(loads).toBe(0);
    keyboard.tap("a", []);
    keyboard.tap("s", ["control", "shift"]);
    expect(loads).toBe(1);
    // Sin modificadores no se pasa el segundo argumento.
    expect(taps).toEqual([["a"], ["s", ["control", "shift"]]]);
  });

  it("las tres plataformas entregan el teclado con el cargador inyectado", () => {
    for (const create of [createWindowsPlatform, createMacosPlatform, createLinuxPlatform]) {
      const taps: unknown[][] = [];
      const platform = create({ loadRobot: () => ({ keyTap: (...args: unknown[]) => taps.push(args), typeString: () => taps.push(["texto"]) }) });
      platform.createKeyboard().tap("f5", []);
      expect(taps, platform.name).toEqual([["f5"]]);
    }
  });
});

describe("platform: archivo privado en Windows (icacls)", () => {
  it("restringe al usuario actual con array de argumentos y recién después escribe", () => {
    const { platform, runs } = fakeWindows();
    const file = join(tempDir(), "secreto.local.json");
    const warns: string[] = [];
    platform.writePrivateFile(file, "contenido-secreto", (line) => warns.push(line));

    expect(runs.map(({ command, args }) => ({ command, args }))).toEqual([
      { command: "icacls.exe", args: [file, "/grant:r", `${ACCOUNT}:F`] },
      { command: "icacls.exe", args: [file, "/inheritance:r"] },
    ]);
    // Mientras icacls corría, el archivo todavía estaba vacío.
    expect(runs.map((run) => run.contentAtCall)).toEqual(["", ""]);
    expect(readFileSync(file, "utf8")).toBe("contenido-secreto");
    expect(warns).toEqual([]);
  });

  it("si icacls falla: una advertencia sin el contenido ni la ruta, y sigue", () => {
    const failures: RunResult[][] = [
      [{ status: 5 }],
      [{ status: null, error: new Error("spawn icacls.exe ENOENT") }],
      [{ status: 0, error: new Error("timeout") }],
      [{ status: 0 }, { status: 1 }],
    ];
    for (const results of failures) {
      const { platform, runs } = fakeWindows(results);
      const dir = tempDir();
      const file = join(dir, "secreto.local.json");
      const warns: string[] = [];
      expect(() => platform.writePrivateFile(file, "contenido-secreto", (line) => warns.push(line))).not.toThrow();

      expect(warns).toHaveLength(1);
      expect(warns[0]).toContain("secreto.local.json");
      expect(warns[0]).toContain("icacls");
      expect(warns[0]).not.toContain("contenido-secreto");
      expect(warns[0]).not.toContain(dir);
      expect(warns[0]).not.toContain("ENOENT");
      // El archivo se escribe igual.
      expect(readFileSync(file, "utf8")).toBe("contenido-secreto");
      // Si el primer paso falla no se toca la herencia.
      expect(runs).toHaveLength(results.length);
    }
  });

  it("no pisa un archivo que ya existe", () => {
    const { platform, runs } = fakeWindows();
    const file = join(tempDir(), "secreto.local.json");
    writeFileSync(file, "original");
    expect(() => platform.writePrivateFile(file, "nuevo", () => {})).toThrow();
    expect(readFileSync(file, "utf8")).toBe("original");
    expect(runs).toHaveLength(0);
  });

  it("config.local.json nuevo: pasa por icacls y la advertencia nunca trae el token", () => {
    const { platform, runs } = fakeWindows([{ status: 5 }]);
    const dir = tempDir();
    const warns: string[] = [];
    const { config, created } = loadOrCreateConfig(dir, platform, (line) => warns.push(line));
    expect(created).toBe(true);
    expect(runs[0]?.args[0]).toBe(join(dir, CONFIG_FILE));
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain(CONFIG_FILE);
    expect(warns[0]).not.toContain(config.token);
    expect(warns[0]).not.toMatch(/[0-9a-f]{32}/);
    expect(JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8"))).toEqual(config);

    // Segundo arranque: el archivo ya existe, no se vuelve a tocar.
    expect(loadOrCreateConfig(dir, platform, (line) => warns.push(line)).created).toBe(false);
    expect(runs).toHaveLength(1);
    expect(warns).toHaveLength(1);
  });
});

describe("platform: archivo privado en macOS y Linux", () => {
  it("escribe el contenido, sin avisos, y no pisa uno existente", () => {
    for (const platform of [createMacosPlatform(), createLinuxPlatform()]) {
      const file = join(tempDir(), "secreto.local.json");
      const warns: string[] = [];
      platform.writePrivateFile(file, "contenido", (line) => warns.push(line));
      expect(readFileSync(file, "utf8")).toBe("contenido");
      expect(warns).toEqual([]);
      expect(() => platform.writePrivateFile(file, "otro", () => {})).toThrow();
      expect(readFileSync(file, "utf8")).toBe("contenido");
    }
  });
});

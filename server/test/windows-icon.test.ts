// Ataques a la extracción de íconos con PowerShell. Spawn falso: nada se
// ejecuta. Lo central: el texto del script es fijo y la ruta viaja solo como
// variable de entorno, nunca dentro del comando ni de los argumentos.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { IconError } from "../src/icon-error.ts";
import {
  CONVERT_IMAGE_SCRIPT,
  EXTRACT_ICON_SCRIPT,
  ICON_SPAWN_OPTIONS,
  ICON_TIMEOUT_MS,
  STEAM_PATH_SCRIPT,
  createWindowsImageTools,
  isLocalIconFile,
  isLocalIconTarget,
} from "../src/platform/windows-icon.ts";
import type { IconProcess, SpawnIcon } from "../src/platform/windows-icon.ts";

const POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const OUT = "C:\\Datos\\MiniDeck\\iconos\\tmp-0123456789abcdef.part";

interface Call {
  command: string;
  args: string[];
  env: Record<string, string>;
}

type Behavior = { code?: number | null; stdout?: string; hang?: boolean; error?: boolean; throws?: boolean };

function fakeSpawn(behave: (call: Call) => Behavior = () => ({ code: 0 })) {
  const calls: Call[] = [];
  const kills: number[] = [];
  const spawn: SpawnIcon = (command, args, env) => {
    const call = { command, args: [...args], env: { ...env } };
    calls.push(call);
    const behavior = behave(call);
    if (behavior.throws) throw new Error("spawn falló");
    const proc = new EventEmitter() as EventEmitter & IconProcess;
    const stdout = new PassThrough();
    Object.assign(proc, {
      stdout,
      kill: () => {
        kills.push(calls.length);
        setImmediate(() => proc.emit("close", null));
        return true;
      },
    });
    if (!behavior.hang) {
      setImmediate(() => {
        if (behavior.error) {
          proc.emit("error", new Error("ENOENT"));
          return;
        }
        if (behavior.stdout !== undefined) stdout.write(behavior.stdout);
        stdout.end();
        setImmediate(() => proc.emit("close", "code" in behavior ? behavior.code : 0));
      });
    }
    return proc;
  };
  return { spawn, calls, kills };
}

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (err) {
    return err instanceof IconError ? err.code : `otro: ${(err as Error).message}`;
  }
}

function decoded(args: string[]): string {
  const at = args.indexOf("-EncodedCommand");
  expect(at).toBeGreaterThanOrEqual(0);
  return Buffer.from(args[at + 1] ?? "", "base64").toString("utf16le");
}

const DANGEROUS = [
  'C:\\Juegos\\a"b.exe',
  "C:\\x;calc.exe",
  "C:\\x; Start-Process calc;.exe",
  "C:\\$(Start-Process calc).exe",
  "C:\\a' ; Start-Process calc; '.exe",
  "C:\\`$(whoami)`$PSHOME.lnk",
  "C:\\a&b|c>d.exe",
  "C:\\Program Files\\Juego (x86)\\juego.EXE",
  "D:\\Atajos\\juego.lnk",
];

describe("extracción de íconos: sin inyección", () => {
  it("rutas con comillas, ; , $( ), ' y & lanzan el MISMO comando y argumentos; la ruta solo va en MINIDECK_ICON_IN", async () => {
    const { spawn, calls } = fakeSpawn();
    const tools = createWindowsImageTools({ powershell: POWERSHELL, spawn });
    for (const path of DANGEROUS) {
      expect(await codeOf(tools.extractFileIcon(path, OUT)), path).toBeNull();
    }
    expect(calls).toHaveLength(DANGEROUS.length);
    const first = calls[0]!;
    expect(first.command).toBe(POWERSHELL);
    expect(first.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-NoLogo"]);
    expect(decoded(first.args)).toBe(EXTRACT_ICON_SCRIPT);
    calls.forEach((call, i) => {
      const path = DANGEROUS[i]!;
      expect(call.command).toBe(first.command);
      expect(call.args).toEqual(first.args);
      expect(call.args.join(" ")).not.toContain(path);
      expect(decoded(call.args)).not.toContain(path);
      expect(call.env).toEqual({ MINIDECK_ICON_IN: path, MINIDECK_ICON_OUT: OUT });
    });
  });

  it("spawn sin shell, sin ventana y con stdin cerrado", () => {
    expect(ICON_SPAWN_OPTIONS.shell).toBe(false);
    expect(ICON_SPAWN_OPTIONS.windowsHide).toBe(true);
    expect(ICON_SPAWN_OPTIONS.stdio[0]).toBe("ignore");
  });

  it("UNC, relativas, sin unidad, flujos alternos, otra extensión o caracteres de control: bad_target sin lanzar nada", async () => {
    const { spawn, calls } = fakeSpawn();
    const tools = createWindowsImageTools({ powershell: POWERSHELL, spawn });
    const bad = [
      "\\\\servidor\\compartido\\juego.exe",
      "//servidor/compartido/juego.exe",
      "\\\\?\\C:\\juego.exe",
      "\\\\.\\C:\\juego.exe",
      "juego.exe",
      ".\\juego.exe",
      "..\\juego.exe",
      "\\juego.exe",
      "C:juego.exe",
      "C:\\juego.exe:oculto.exe",
      "C:\\$env:USERNAME.exe",
      "C:\\juego.txt",
      "C:\\juego.exe.txt",
      "C:\\carpeta\\",
      "C:\\jue\ngo.exe",
      "C:\\jue\u0000go.exe",
      "-C:\\juego.exe",
      `C:\\${"a".repeat(1100)}.exe`,
      "",
    ];
    for (const path of bad) {
      expect(isLocalIconTarget(path), JSON.stringify(path)).toBe(false);
      expect(await codeOf(tools.extractFileIcon(path, OUT)), JSON.stringify(path)).toBe("bad_target");
    }
    expect(calls).toEqual([]);
    for (const path of ["C:\\a.exe", "c:/Juegos/b.LNK", "Z:\\x\\y z.exe"]) expect(isLocalIconTarget(path), path).toBe(true);
  });

  it(`plazo (${ICON_TIMEOUT_MS} ms por defecto): si se pasa, kill y timeout`, async () => {
    expect(ICON_TIMEOUT_MS).toBe(15_000);
    const { spawn, kills } = fakeSpawn(() => ({ hang: true }));
    const tools = createWindowsImageTools({ powershell: POWERSHELL, spawn, timeoutMs: 30 });
    expect(await codeOf(tools.extractFileIcon("C:\\a.exe", OUT))).toBe("timeout");
    expect(kills).toEqual([1]);
  });

  it("código 3 (destino no local según el script) es bad_target; otro código, error o spawn que lanza: extract_failed", async () => {
    for (const [behavior, code] of [
      [{ code: 3 }, "bad_target"],
      [{ code: 1 }, "extract_failed"],
      [{ code: null }, "extract_failed"],
      [{ error: true }, "extract_failed"],
      [{ throws: true }, "extract_failed"],
    ] as const) {
      const { spawn } = fakeSpawn(() => behavior);
      const tools = createWindowsImageTools({ powershell: POWERSHELL, spawn });
      expect(await codeOf(tools.extractFileIcon("C:\\a.exe", OUT)), JSON.stringify(behavior)).toBe(code);
    }
  });

  it("una a la vez: con una en curso, la siguiente da busy sin lanzar otro proceso", async () => {
    const { spawn, calls } = fakeSpawn(() => ({ hang: true }));
    const tools = createWindowsImageTools({ powershell: POWERSHELL, spawn, timeoutMs: 40 });
    const first = codeOf(tools.extractFileIcon("C:\\a.exe", OUT));
    expect(await codeOf(tools.convertImage(OUT, "ico", OUT))).toBe("busy");
    expect(await codeOf(tools.steamDir())).toBe("busy");
    expect(calls).toHaveLength(1);
    expect(await first).toBe("timeout");
    // Terminada la primera, se puede de nuevo.
    expect(await codeOf(tools.extractFileIcon("C:\\a.exe", OUT))).toBe("timeout");
    expect(calls).toHaveLength(2);
  });
});

describe("extractIconFile (el IconFile de un .url): mismo script y mismas reglas", () => {
  it("script fijo de extracción; ruta e índice solo por entorno", async () => {
    const { spawn, calls } = fakeSpawn();
    const tools = createWindowsImageTools({ powershell: POWERSHELL, spawn });
    await tools.extractIconFile("C:\\Program Files (x86)\\Steam\\steam\\games\\abc.ico", 0, OUT);
    await tools.extractIconFile("D:\\x; Start-Process calc;\\shell32.DLL", -25, OUT);
    await tools.extractIconFile("C:\\Juegos\\juego.exe", 3, OUT);
    expect(calls).toHaveLength(3);
    expect(decoded(calls[0]!.args)).toBe(EXTRACT_ICON_SCRIPT);
    expect(calls[1]!.args).toEqual(calls[0]!.args);
    expect(calls[0]!.env).toEqual({
      MINIDECK_ICON_IN: "C:\\Program Files (x86)\\Steam\\steam\\games\\abc.ico",
      MINIDECK_ICON_OUT: OUT,
      MINIDECK_ICON_INDEX: "0",
    });
    expect(calls[1]!.env.MINIDECK_ICON_INDEX).toBe("-25");
    expect(calls[2]!.env.MINIDECK_ICON_INDEX).toBe("3");
  });

  it("UNC, relativa, flujo alterno, .lnk u otra extensión, índice no entero: bad_target sin lanzar nada", async () => {
    const { spawn, calls } = fakeSpawn();
    const tools = createWindowsImageTools({ powershell: POWERSHELL, spawn });
    for (const path of [
      "\\\\servidor\\compartido\\icono.ico",
      "//servidor/compartido/icono.ico",
      "\\\\?\\C:\\icono.ico",
      "icono.ico",
      "C:icono.ico",
      "C:\\icono.ico:oculto",
      "C:\\atajo.lnk",
      "C:\\icono.png",
      "C:\\ico\nno.ico",
      "",
    ]) {
      expect(isLocalIconFile(path), JSON.stringify(path)).toBe(false);
      expect(await codeOf(tools.extractIconFile(path, 0, OUT)), JSON.stringify(path)).toBe("bad_target");
    }
    for (const index of [1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e7, -1e7]) {
      expect(await codeOf(tools.extractIconFile("C:\\a.ico", index, OUT)), String(index)).toBe("bad_target");
    }
    expect(await codeOf(tools.extractIconFile("C:\\a.ico", 0, "\\\\servidor\\salida.png"))).toBe("bad_target");
    expect(calls).toEqual([]);
    for (const path of ["C:\\a.ico", "c:/x/b.EXE", "Z:\\y\\shell32.dll"]) expect(isLocalIconFile(path), path).toBe(true);
  });

  it("el script usa MINIDECK_ICON_INDEX solo si es un entero chico; extractFileIcon no lo manda", () => {
    expect(EXTRACT_ICON_SCRIPT).toContain("$env:MINIDECK_ICON_INDEX -match '^-?[0-9]{1,6}$'");
    // El índice se fija antes de mirar si es .lnk (que lo reemplaza con su IconLocation).
    expect(EXTRACT_ICON_SCRIPT.indexOf("MINIDECK_ICON_INDEX")).toBeLessThan(EXTRACT_ICON_SCRIPT.indexOf("-match '\\.lnk$'"));
  });
});

describe("conversión y Steam: mismo esquema", () => {
  it("convertImage: script fijo, entrada, salida y tipo solo por entorno; tipo fuera de ico|other no lanza nada", async () => {
    const { spawn, calls } = fakeSpawn();
    const tools = createWindowsImageTools({ powershell: POWERSHELL, spawn });
    const input = "C:\\Datos\\MiniDeck\\iconos\\tmp-fedcba9876543210.part";
    await tools.convertImage(input, "ico", OUT);
    await tools.convertImage(input, "other", OUT);
    expect(calls).toHaveLength(2);
    expect(decoded(calls[0]!.args)).toBe(CONVERT_IMAGE_SCRIPT);
    expect(calls[0]!.args).toEqual(calls[1]!.args);
    expect(calls[0]!.env).toEqual({ MINIDECK_ICON_IN: input, MINIDECK_ICON_OUT: OUT, MINIDECK_ICON_KIND: "ico" });
    expect(calls[1]!.env.MINIDECK_ICON_KIND).toBe("other");
    expect(await codeOf(tools.convertImage(input, "x; calc" as "ico", OUT))).toBe("bad_target");
    expect(await codeOf(tools.convertImage("\\\\servidor\\x.png", "other", OUT))).toBe("bad_target");
    expect(await codeOf(tools.convertImage(input, "other", "\\\\servidor\\salida.png"))).toBe("bad_target");
    expect(calls).toHaveLength(2);
  });

  it("steamDir: lee la salida del script fijo; vacía, no local o con error da null", async () => {
    for (const [behavior, expected] of [
      [{ stdout: "C:\\Program Files (x86)\\Steam\r\n" }, "C:\\Program Files (x86)\\Steam"],
      [{ stdout: "" }, null],
      [{ stdout: "\\\\servidor\\steam" }, null],
      [{ stdout: "relativa\\steam" }, null],
      [{ stdout: "C:\\Steam", code: 1 }, null],
    ] as const) {
      const { spawn, calls } = fakeSpawn(() => behavior);
      const tools = createWindowsImageTools({ powershell: POWERSHELL, spawn });
      expect(await tools.steamDir(), JSON.stringify(behavior)).toBe(expected);
      expect(decoded(calls[0]!.args)).toBe(STEAM_PATH_SCRIPT);
      expect(calls[0]!.env).toEqual({});
    }
  });
});

describe("texto de los scripts fijos", () => {
  it("solo leen rutas de $env:MINIDECK_*; nada que evalúe texto como código", () => {
    for (const script of [EXTRACT_ICON_SCRIPT, CONVERT_IMAGE_SCRIPT, STEAM_PATH_SCRIPT]) {
      expect(script.length).toBeGreaterThan(50);
      expect(script).not.toMatch(/Invoke-Expression|\biex\b|Invoke-Command|Start-Process|\.Invoke\(|&\s*\$|ScriptBlock/i);
      expect(script).not.toMatch(/\$args|\$input\b/i);
    }
    expect(EXTRACT_ICON_SCRIPT).toContain("$env:MINIDECK_ICON_IN");
    expect(EXTRACT_ICON_SCRIPT).toContain("$env:MINIDECK_ICON_OUT");
    expect(CONVERT_IMAGE_SCRIPT).toContain("$env:MINIDECK_ICON_KIND");
  });

  it("solo unidades locales: DriveInfo con DriveType Fixed o Removable; Network, CDRom, Unknown y NoRootDirectory no pasan", () => {
    for (const script of [EXTRACT_ICON_SCRIPT, CONVERT_IMAGE_SCRIPT, STEAM_PATH_SCRIPT]) {
      expect(script).toContain("function Test-Local");
      expect(script).toContain("[System.IO.DriveInfo]");
      expect(script).toContain("[System.IO.DriveType]::Fixed");
      expect(script).toContain("[System.IO.DriveType]::Removable");
      // Lista blanca: ningún otro tipo de unidad aparece como aceptado.
      expect(script).not.toMatch(/DriveType\]::(Network|CDRom|Unknown|NoRootDirectory|Ram)/);
      // Letra de unidad + barra invertida: ni UNC (\\servidor) ni relativas.
      expect(script).toContain("'^[A-Za-z]:\\\\'");
    }
  });

  it("el .exe, el TargetPath y el IconLocation del .lnk pasan por Test-Local antes de abrirse", () => {
    expect(EXTRACT_ICON_SCRIPT).toMatch(/if \(-not \(Test-Local \$in\)\) \{ exit 3 \}/);
    expect(EXTRACT_ICON_SCRIPT).toMatch(/\$target = \$shortcut\.TargetPath/);
    expect(EXTRACT_ICON_SCRIPT).toMatch(/if \(\$target -and -not \(Test-Local \$target\)\) \{ exit 3 \}/);
    expect(EXTRACT_ICON_SCRIPT).toMatch(/\$shortcut\.IconLocation/);
    expect(EXTRACT_ICON_SCRIPT).toMatch(/if \(\$iconPath -and -not \(Test-Local \$iconPath\)\) \{ exit 3 \}/);
    // Las comprobaciones van antes de cualquier lectura del archivo.
    const firstRead = EXTRACT_ICON_SCRIPT.search(/SHDefExtractIconW\(\$source|ExtractAssociatedIcon\(\$source/);
    expect(firstRead).toBeGreaterThan(EXTRACT_ICON_SCRIPT.indexOf("Test-Local $iconPath"));
    expect(STEAM_PATH_SCRIPT).toMatch(/Test-Local \$steam/);
    expect(CONVERT_IMAGE_SCRIPT).toMatch(/if \(-not \(Test-Local \$in\)\) \{ exit 3 \}/);
  });

  it("la salida es un PNG de 128×128", () => {
    for (const script of [EXTRACT_ICON_SCRIPT, CONVERT_IMAGE_SCRIPT]) {
      expect(script).toContain("$size = 128");
      expect(script).toContain("[System.Drawing.Imaging.ImageFormat]::Png");
    }
  });
});

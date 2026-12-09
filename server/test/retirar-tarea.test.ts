// autostart.ts remove --solo-la-de-minideck (I3): el instalador retira la
// tarea "MiniDeck" del modo repo solo si es la que creó MiniDeck (su acción
// corre el lanzador de %LOCALAPPDATA%\MiniDeck\arranque). Todo simulado: ni
// schtasks ni ningún otro programa de verdad (runSync y runOutput falsos que
// solo registran) y carpetas temporales en lugar de LOCALAPPDATA y WINDIR.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cli } from "../src/autostart.ts";
import type { CliDeps } from "../src/autostart.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import { LAUNCHER_EXE, TASK_NAME, createWindowsAutostart, taskXml } from "../src/platform/windows-autostart.ts";
import type { OutputResult, RunResult } from "../src/platform/windows-autostart.ts";

const FLAG = "--solo-la-de-minideck";
const FOREIGN = "Hay una tarea MiniDeck que no creó MiniDeck: no se tocó.";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-retirar-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Call {
  via: "runSync" | "runOutput";
  command: string;
  args: string[];
}

interface Scenario {
  /** Lo que devuelve schtasks /Query /TN MiniDeck /XML. */
  query?: OutputResult;
  /** Código de schtasks /Delete. */
  delete?: number;
  /** false = sin LOCALAPPDATA. */
  localAppData?: boolean;
  /** Deja el lanzador en su carpeta (como lo dejó autostart:install). */
  launcher?: boolean;
}

/** La tarea tal como la crea autostart:install, apuntando a `launcher`. */
function exported(launcher: string): string {
  return taskXml({
    userId: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    launcher,
    node: "C:\\Programas\\node\\node.exe",
    script: "C:\\repo\\server\\src\\index.ts",
    workDir: "C:\\repo\\server",
  });
}

function setup(scenario: (launcher: string) => Scenario = () => ({})) {
  const root = tempDir();
  const localAppData = join(root, "local");
  const windir = join(root, "win");
  mkdirSync(localAppData);
  const launcherDir = join(localAppData, "MiniDeck", "arranque");
  const launcher = join(launcherDir, LAUNCHER_EXE);
  const options = scenario(launcher);
  if (options.launcher !== false) {
    mkdirSync(launcherDir, { recursive: true });
    writeFileSync(launcher, "exe falso: nunca se ejecuta");
  }
  const calls: Call[] = [];
  const tools = createWindowsAutostart({
    env: { LOCALAPPDATA: options.localAppData === false ? undefined : localAppData, WINDIR: windir, SystemRoot: windir },
    account: () => "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    runSync(command, args): RunResult {
      calls.push({ via: "runSync", command, args });
      if (args[0] === "/Delete") return { status: options.delete ?? 0 };
      // /Query sin /XML: la tarea existe (lo que miraba el remove de siempre).
      return { status: 0 };
    },
    runOutput(command, args): OutputResult {
      calls.push({ via: "runOutput", command, args });
      if (args[0] === "/Query") return options.query ?? { status: 0, stdout: exported(launcher) };
      return { status: 1, stdout: "" };
    },
  });
  const out: string[] = [];
  const err: string[] = [];
  const deps: CliDeps = {
    dir: tempDir(),
    appDir: tempDir(),
    platform: { ...createMacosPlatform(), autostart: tools },
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    probe: { now: () => 0, uptimeMs: () => 0, isAlive: () => false, probePort: async () => false },
    requestShutdown: async () => false,
    open: () => {},
    sleep: async () => {},
    nodePath: "C:\\Programas\\node\\node.exe",
  };
  const schtasks = join(windir, "System32", "schtasks.exe");
  const deletes = () => calls.filter((call) => call.args[0] === "/Delete");
  return { tools, calls, deps, out, err, launcher, launcherDir, localAppData, schtasks, deletes };
}

async function removeOwn(s: ReturnType<typeof setup>, flags: string[] = [FLAG]): Promise<number> {
  return (cli as (command: string, deps: CliDeps, flags: string[]) => Promise<number>)("remove", s.deps, flags);
}

describe("remove --solo-la-de-minideck", () => {
  it("la tarea corre el lanzador de MiniDeck: la lee como XML, /Delete con argumentos fijos y borra el lanzador", async () => {
    const s = setup();
    expect(await removeOwn(s)).toBe(0);
    expect(s.calls[0]).toEqual({ via: "runOutput", command: s.schtasks, args: ["/Query", "/TN", TASK_NAME, "/XML"] });
    expect(s.deletes()).toEqual([{ via: "runSync", command: s.schtasks, args: ["/Delete", "/TN", TASK_NAME, "/F"] }]);
    expect(existsSync(s.launcher)).toBe(false);
    expect(existsSync(join(s.localAppData, "MiniDeck"))).toBe(false);
    expect(s.err).toEqual([]);
  });

  it("sin distinguir mayúsculas en la ruta del lanzador", async () => {
    const s = setup((launcher) => ({ query: { status: 0, stdout: exported(launcher.toUpperCase()) } }));
    expect(await removeOwn(s)).toBe(0);
    expect(s.calls[0]!.args).toEqual(["/Query", "/TN", TASK_NAME, "/XML"]);
    expect(s.deletes()).toHaveLength(1);
  });

  it("la tarea apunta a otra cosa: sin /Delete, el lanzador queda y sale con 0 diciéndolo", async () => {
    const s = setup(() => ({ query: { status: 0, stdout: exported("C:\\Otro\\programa.exe") } }));
    expect(await removeOwn(s)).toBe(0);
    expect(s.deletes()).toEqual([]);
    expect(existsSync(s.launcher)).toBe(true);
    expect([...s.out, ...s.err].join("\n")).toContain(FOREIGN);
  });

  it("parecidos al lanzador (otra carpeta, otro nombre, con comillas o argumentos): sin /Delete", async () => {
    const variants = (launcher: string): string[] => [
      join(launcher, "..", "..", LAUNCHER_EXE),
      launcher.replace(LAUNCHER_EXE, "MiniDeckOculto2.exe"),
      `"${launcher}"`,
      `${launcher} --otra-cosa`,
      ` ${launcher}x`,
      launcher.replace(/\\/g, "/"),
      `${launcher}.exe`,
    ];
    const probe = setup();
    for (const command of variants(probe.launcher)) {
      const s = setup(() => ({ query: { status: 0, stdout: exported(command) } }));
      expect(await removeOwn(s), command).toBe(0);
      expect(s.deletes(), command).toEqual([]);
      expect(existsSync(s.launcher), command).toBe(true);
    }
  });

  it("XML roto o vacío: sin /Delete y el lanzador queda", async () => {
    const broken = (launcher: string): string[] => [
      "",
      "   ",
      "<Task><Actions><Exec><Command>",
      `<Task><Actions><Exec><Command>${launcher}</Command>`,
      `<Command>${launcher}`,
      "no es xml",
    ];
    const probe = setup();
    for (const stdout of broken(probe.launcher)) {
      const s = setup(() => ({ query: { status: 0, stdout } }));
      expect(await removeOwn(s), JSON.stringify(stdout)).toBe(0);
      expect(s.deletes(), JSON.stringify(stdout)).toEqual([]);
      expect(existsSync(s.launcher), JSON.stringify(stdout)).toBe(true);
    }
  });

  it("dos acciones (la de MiniDeck y otra): sin /Delete", async () => {
    const s = setup((launcher) => {
      const xml = exported(launcher).replace(
        "  </Actions>",
        "    <Exec>\r\n      <Command>C:\\Otro\\programa.exe</Command>\r\n    </Exec>\r\n  </Actions>",
      );
      return { query: { status: 0, stdout: xml } };
    });
    expect(await removeOwn(s)).toBe(0);
    expect(s.deletes()).toEqual([]);
  });

  it("sin la tarea: sin /Delete, borra el lanzador que quedó y sale con 0", async () => {
    const s = setup(() => ({ query: { status: 1, stdout: "" } }));
    expect(await removeOwn(s)).toBe(0);
    expect(s.deletes()).toEqual([]);
    expect(existsSync(s.launcherDir)).toBe(false);
  });

  it("schtasks no se pudo correr: error 1, sin /Delete y el lanzador queda", async () => {
    const s = setup(() => ({
      query: { status: null, stdout: "", error: Object.assign(new Error("bloqueado"), { code: "EPERM" }) },
    }));
    expect(await removeOwn(s)).toBe(1);
    expect(s.deletes()).toEqual([]);
    expect(existsSync(s.launcher)).toBe(true);
  });

  it("Windows no deja borrar la tarea: error 1 y el lanzador no se toca", async () => {
    const s = setup(() => ({ delete: 1 }));
    expect(await removeOwn(s)).toBe(1);
    expect(s.deletes()).toHaveLength(1);
    expect(readdirSync(s.launcherDir)).toEqual([LAUNCHER_EXE]);
  });

  it("sin LOCALAPPDATA (no se sabe cuál es el lanzador): error 1 sin consultar ni borrar", async () => {
    const s = setup(() => ({ localAppData: false }));
    expect(await removeOwn(s)).toBe(1);
    expect(s.deletes()).toEqual([]);
  });

  it("flag desconocido o mal escrito en remove: error 1 sin tocar ninguna tarea", async () => {
    for (const flags of [["--solo-la-de-minideck=1"], ["--solo"], [FLAG, "--otra"]]) {
      const s = setup();
      expect(await removeOwn(s, flags), flags.join(" ")).toBe(1);
      expect(s.calls, flags.join(" ")).toEqual([]);
      expect(existsSync(s.launcher), flags.join(" ")).toBe(true);
    }
  });

  it("remove sin el flag sigue igual: no lee el XML y borra la tarea que haya", async () => {
    const s = setup(() => ({ query: { status: 0, stdout: exported("C:\\Otro\\programa.exe") } }));
    expect(await cli("remove", s.deps)).toBe(0);
    expect(s.calls.map((call) => [call.via, ...call.args])).toEqual([
      ["runSync", "/Query", "/TN", TASK_NAME],
      ["runSync", "/Delete", "/TN", TASK_NAME, "/F"],
    ]);
  });
});

describe("remove --solo-la-de-minideck: revisión adversarial", () => {
  it("XML de UTF-16 leído como UTF-8 (NUL entre letras): se reconoce igual", async () => {
    const s = setup((launcher) => ({
      query: { status: 0, stdout: Buffer.from(exported(launcher), "utf16le").toString("utf8") },
    }));
    expect(await removeOwn(s)).toBe(0);
    expect(s.deletes()).toHaveLength(1);
  });

  it("comentario, otra acción o entidad numérica junto a la acción de MiniDeck: sin /Delete", async () => {
    const tricks: ((xml: string) => string)[] = [
      (xml) => xml.replace("    <Exec>", "    <!-- <Exec><Command>x</Command></Exec> -->\r\n    <Exec>"),
      (xml) => xml.replace("  </Actions>", "    <ComHandler><ClassId>{00000000-0000-0000-0000-000000000000}</ClassId></ComHandler>\r\n  </Actions>"),
      (xml) => xml.replace("MiniDeckOculto.exe</Command>", "MiniDeckOculto&#46;exe</Command>"),
      (xml) => xml.replace("<Command>", "<Command><![CDATA[").replace("</Command>", "]]></Command>"),
      (xml) => `${xml}<Task><Actions><Exec><Command>C:\Otro.exe</Command></Exec></Actions></Task>`,
      (xml) => xml.replace("<Exec>", '<Exec id="otra">'),
    ];
    for (const [i, trick] of tricks.entries()) {
      const s = setup((launcher) => ({ query: { status: 0, stdout: trick(exported(launcher)) } }));
      expect(await removeOwn(s), `truco ${i}`).toBe(0);
      expect(s.deletes(), `truco ${i}`).toEqual([]);
      expect(existsSync(s.launcher), `truco ${i}`).toBe(true);
    }
  });

  it("LOCALAPPDATA con & en la ruta: la entidad se deshace y se reconoce", async () => {
    const root = tempDir();
    const localAppData = join(root, "datos & cía");
    const launcher = join(localAppData, "MiniDeck", "arranque", LAUNCHER_EXE);
    mkdirSync(join(launcher, ".."), { recursive: true });
    writeFileSync(launcher, "exe falso");
    const calls: string[][] = [];
    const tools = createWindowsAutostart({
      env: { LOCALAPPDATA: localAppData, WINDIR: join(root, "win") },
      account: () => "x",
      runSync: (_command, args) => (calls.push(args), { status: 0 }),
      runOutput: (_command, args) => (calls.push(args), { status: 0, stdout: exported(launcher) }),
    });
    expect(exported(launcher)).toContain("&amp;");
    expect(tools.removeOwn!()).toEqual({ outcome: "removed" });
    expect(calls.map((args) => args[0])).toEqual(["/Query", "/Delete"]);
    expect(existsSync(launcher)).toBe(false);
  });

  it("el lanzador en uso al borrarlo: la tarea quedó quitada, 0 y un aviso", async () => {
    const s = setup();
    // Una carpeta con el nombre del lanzador no se puede borrar con rmSync sin recursive.
    rmSync(s.launcher);
    mkdirSync(s.launcher);
    writeFileSync(join(s.launcher, "dentro"), "x");
    expect(await removeOwn(s)).toBe(0);
    expect(s.deletes()).toHaveLength(1);
    expect(s.out.join("\n")).toMatch(/sigue en uso/);
  });
});

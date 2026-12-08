// Arranque con Windows (npm run autostart:*): XML de la tarea, argumentos de
// schtasks, compilación del lanzador y limpieza si algo falla. Todo simulado:
// ni schtasks, ni csc, ni tasklist, ni taskkill de verdad (runSync falso) y
// carpetas temporales en lugar de LOCALAPPDATA y WINDIR.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cli } from "../src/autostart.ts";
import type { CliDeps } from "../src/autostart.ts";
import type { AutostartInstall } from "../src/platform/index.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import { LAUNCHER_EXE, TASK_NAME, createWindowsAutostart, taskXml } from "../src/platform/windows-autostart.ts";
import type { OutputResult, TaskSpec } from "../src/platform/windows-autostart.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-arranque-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const SPEC: TaskSpec = {
  userId: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
  launcher: "C:\\Datos & Cía\\arranque\\MiniDeckOculto.exe",
  node: "C:\\Programas\\node\\node.exe",
  script: "C:\\repo <prueba>\\server\\src\\index.ts",
  workDir: "C:\\repo <prueba>\\server",
};

/** El contenido de un elemento del XML (el primero con ese nombre). */
function element(xml: string, name: string): string | null {
  const match = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return match ? match[1]!.trim() : null;
}

describe("XML de la tarea", () => {
  const xml = taskXml(SPEC);

  it("al iniciar sesión de esta cuenta, con 20 s de espera", () => {
    const trigger = element(xml, "LogonTrigger");
    expect(trigger).not.toBeNull();
    expect(element(trigger!, "UserId")).toBe("EQUIPO-DE-PRUEBA\\usuario-de-prueba");
    expect(element(trigger!, "Delay")).toBe("PT20S");
    expect(element(trigger!, "Enabled")).toBe("true");
    // Un solo disparador: nada de BootTrigger ni de horarios.
    expect(element(xml, "Triggers")!.match(/<\w+Trigger>/g)).toEqual(["<LogonTrigger>"]);
  });

  it("solo con la sesión iniciada y sin admin", () => {
    const principal = element(xml, "Principal");
    expect(element(principal!, "UserId")).toBe("EQUIPO-DE-PRUEBA\\usuario-de-prueba");
    expect(element(principal!, "LogonType")).toBe("InteractiveToken");
    expect(element(principal!, "RunLevel")).toBe("LeastPrivilege");
    expect(xml).not.toMatch(/HighestAvailable|Password|S4U|ServiceAccount/);
  });

  // Comprobado a mano: tras taskkill /F al node la tarea quedó "Listo" con
  // resultado 1 y no se reinició. El reinicio lo hace el lanzador; dejar aquí
  // un RestartOnFailure que no actúa solo engaña (y si algún día actuara,
  // sumaría sus reintentos a los del lanzador).
  it("sin RestartOnFailure: el reinicio es del lanzador", () => {
    expect(xml).not.toContain("RestartOnFailure");
  });

  it("sin límite de tiempo, con batería y con prioridad normal", () => {
    expect(element(xml, "ExecutionTimeLimit")).toBe("PT0S");
    expect(element(xml, "DisallowStartIfOnBatteries")).toBe("false");
    expect(element(xml, "StopIfGoingOnBatteries")).toBe("false");
    expect(element(xml, "MultipleInstancesPolicy")).toBe("IgnoreNew");
    // 7 (lo que pone schtasks por defecto) es "bajo lo normal" y lo hereda node.
    expect(Number(element(xml, "Priority"))).toBeLessThanOrEqual(6);
  });

  it("lanza el lanzador con node y el script entre comillas, todo escapado", () => {
    expect(element(xml, "Command")).toBe("C:\\Datos &amp; Cía\\arranque\\MiniDeckOculto.exe");
    expect(element(xml, "Arguments")).toBe(
      "&quot;C:\\Programas\\node\\node.exe&quot; &quot;C:\\repo &lt;prueba&gt;\\server\\src\\index.ts&quot;",
    );
    expect(element(xml, "WorkingDirectory")).toBe("C:\\repo &lt;prueba&gt;\\server");
    // Ningún & ni < sueltos fuera de las entidades.
    expect(xml.replace(/&(amp|lt|gt|quot|apos);/g, "")).not.toMatch(/&/);
  });

  it("una ruta con comillas no se acepta (en Windows no existe y rompería los argumentos)", () => {
    expect(() => taskXml({ ...SPEC, script: 'C:\\x"y\\index.ts' })).toThrow();
    expect(() => taskXml({ ...SPEC, node: 'C:\\x"y\\node.exe' })).toThrow();
  });
});

describe("lanzador C# (fuente)", () => {
  const source = readFileSync(join(import.meta.dirname, "..", "tools", "arranque", "MiniDeckOculto.cs"), "utf8");

  it("sin ventana, espera a node y devuelve su código de salida", () => {
    expect(source).toMatch(/CreateNoWindow\s*=\s*true/);
    expect(source).toMatch(/UseShellExecute\s*=\s*false/);
    expect(source).toMatch(/WaitForExit\(\)/);
    expect(source).toMatch(/return\s+\w+\.ExitCode/);
    expect(source).toContain("--autostart");
  });

  // El .cs no corre en vitest (y las pruebas no lanzan procesos reales): la
  // regla de reinicio se comprueba por la forma del código. La lógica está
  // aislada en ShouldRestart, sin reloj ni procesos, para que se lea entera.
  /** El cuerpo de un método por su nombre (hasta la llave que lo cierra). */
  function method(name: string): string {
    const start = source.search(new RegExp(`static\\s+[\\w<>?]+\\s+${name}\\s*\\(`));
    expect(start, name).toBeGreaterThan(-1);
    let depth = 0;
    for (let i = source.indexOf("{", start); i < source.length; i++) {
      if (source[i] === "{") depth++;
      if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
    }
    throw new Error(`${name} sin cerrar`);
  }

  it("reinicio: hasta 3 veces en 10 min, 5 s después de la caída", () => {
    expect(source).toMatch(/const\s+int\s+MaxRestarts\s*=\s*3\s*;/);
    expect(source).toMatch(/const\s+int\s+RestartWindowMinutes\s*=\s*10\s*;/);
    expect(source).toMatch(/const\s+int\s+RestartDelayMs\s*=\s*5000\s*;/);
    expect(source).toMatch(/Thread\.Sleep\(RestartDelayMs\)/);
  });

  it("ShouldRestart: con 0 nunca; con error, solo si hubo menos de 3 en la ventana", () => {
    const body = method("ShouldRestart");
    // Primero el 0 (autostart:stop): sale sin relanzar.
    expect(body).toMatch(/if\s*\(\s*exitCode\s*==\s*0\s*\)\s*return\s+false\s*;/);
    // Olvida los reinicios fuera de la ventana y cuenta los que quedan.
    expect(body).toMatch(/RemoveAll/);
    expect(body).toMatch(/TimeSpan\.FromMinutes\(RestartWindowMinutes\)/);
    expect(body).toMatch(/return\s+\w+\.Count\s*<\s*MaxRestarts\s*;/);
    // Sin efectos: ni procesos, ni archivos, ni reloj propio.
    expect(body).not.toMatch(/Process|File|Sleep|DateTime\.(Utc)?Now/);
  });

  it("el bucle: relanza solo si ShouldRestart lo dice; si no, sale con el código de node", () => {
    const main = method("Main");
    expect(main).toMatch(/while\s*\(\s*true\s*\)/);
    expect(main).toMatch(/if\s*\(\s*!ShouldRestart\(\s*code\s*,/);
    expect(main).toMatch(/return\s+code\s*;/);
    // Reloj monótono: un cambio de hora no borra ni inventa reinicios.
    expect(source).toMatch(/Stopwatch\.StartNew\(\)/);
    // Cada reinicio se anota antes de dormir y relanzar.
    const restart = main.slice(main.search(/if\s*\(\s*!ShouldRestart/));
    const add = restart.search(/\.Add\(/);
    const log = restart.search(/Log\(/);
    const sleep = restart.search(/Thread\.Sleep/);
    expect(add).toBeGreaterThan(-1);
    expect(log).toBeGreaterThan(-1);
    expect(add).toBeLessThan(sleep);
    expect(log).toBeLessThan(sleep);
  });

  it("log: una línea por reinicio en logs\\minideck.log, UTF-8 con BOM al crear, sin rutas", () => {
    expect(source).toContain('"logs"');
    expect(source).toContain('"minideck.log"');
    const log = method("Log");
    expect(log).toMatch(/0xEF,\s*0xBB,\s*0xBF|Bom/);
    expect(log).toMatch(/Length\s*==\s*0/);
    expect(log).toMatch(/new\s+UTF8Encoding\(\s*false\s*\)/);
    // La misma fecha que el logger de node (toISOString).
    expect(source).toContain("yyyy-MM-dd'T'HH:mm:ss.fff'Z'");
    // Nunca lanza: sin log antes que sin MiniDeck.
    expect(log).toMatch(/catch/);
    // Las líneas llevan el código y la cuenta; nunca la ruta de node, del script ni de la carpeta.
    const calls = source.match(/\bLog\([^;]*;/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
    // Fuera del texto entre comillas ("node terminó…" es texto, no la variable).
    for (const call of calls) expect(call.replace(/"[^"]*"/g, '""')).not.toMatch(/\b(node|script|info|args|workDir)\b/);
  });

  it("C# 5 (el csc del .NET Framework): sin interpolación ni =>", () => {
    expect(source).not.toMatch(/\$"/);
    expect(source).not.toMatch(/=>/);
    expect(source).not.toMatch(/\?\./);
  });
});

interface Call {
  command: string;
  args: string[];
  /** El XML tal como estaba al llamar a schtasks /Create (después se borra). */
  xml?: string;
}

interface Scenario {
  /** Qué hace el compilador falso. */
  csc?: "ok" | "falla" | "no-arranca" | "sin-exe";
  /** Código de schtasks /Create. */
  create?: number;
  /** Código de schtasks /Query (0 = la tarea existe). */
  query?: number;
  /** false = no hay csc.exe en WINDIR. */
  hasCsc?: boolean;
  tasklist?: string;
}

function fakeAutostart(scenario: Scenario = {}) {
  const root = tempDir();
  const localAppData = join(root, "local");
  const windir = join(root, "win");
  const csc = join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  mkdirSync(localAppData);
  if (scenario.hasCsc !== false) {
    mkdirSync(join(csc, ".."), { recursive: true });
    writeFileSync(csc, "csc falso: nunca se ejecuta");
  }
  const calls: Call[] = [];
  const tools = createWindowsAutostart({
    env: { LOCALAPPDATA: localAppData, WINDIR: windir, SystemRoot: windir },
    account: () => "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    runSync(command, args) {
      const call: Call = { command, args };
      calls.push(call);
      if (command === csc) {
        const out = args.find((arg) => arg.startsWith("/out:"))?.slice(5);
        switch (scenario.csc ?? "ok") {
          case "ok":
            writeFileSync(out!, "exe falso");
            return { status: 0 };
          case "falla":
            // Un csc que deja un exe a medias antes de fallar.
            writeFileSync(out!, "exe a medias");
            return { status: 1 };
          case "no-arranca":
            return { status: null, error: Object.assign(new Error("bloqueado"), { code: "EPERM" }) };
          case "sin-exe":
            return { status: 0 };
        }
      }
      if (args[0] === "/Create") {
        const xmlPath = args[args.indexOf("/XML") + 1]!;
        const bytes = readFileSync(xmlPath);
        call.xml = bytes.subarray(2).toString("utf16le");
        expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xfe]);
        return { status: scenario.create ?? 0 };
      }
      if (args[0] === "/Query") return { status: scenario.query ?? 0 };
      return { status: 0 };
    },
    runOutput(command, args): OutputResult {
      calls.push({ command, args });
      return { status: 0, stdout: scenario.tasklist ?? "" };
    },
  });
  const launcherDir = join(localAppData, "MiniDeck", "arranque");
  const spec: AutostartInstall = {
    node: "C:\\Programas\\node\\node.exe",
    script: join(root, "repo", "server", "src", "index.ts"),
    workDir: join(root, "repo", "server"),
    source: join(root, "repo", "server", "tools", "arranque", "MiniDeckOculto.cs"),
  };
  return { tools, calls, csc, launcherDir, localAppData, spec };
}

describe("autostart:install", () => {
  it("compila el lanzador fuera del repo y crea la tarea con argumentos fijos", () => {
    const { tools, calls, csc, launcherDir, spec } = fakeAutostart();
    expect(tools.install(spec)).toEqual({ ok: true });

    const compile = calls.find((call) => call.command === csc)!;
    expect(compile.args.slice(0, 3)).toEqual(["/nologo", "/target:winexe", "/optimize+"]);
    expect(compile.args.at(-1)).toBe(spec.source);
    expect(compile.args).toHaveLength(5);

    const create = calls.find((call) => call.args[0] === "/Create")!;
    expect(create.command.toLowerCase()).toMatch(/[\\/]system32[\\/]schtasks\.exe$/);
    expect(create.args).toEqual(["/Create", "/TN", TASK_NAME, "/XML", join(launcherDir, "tarea.xml"), "/F"]);
    expect(element(create.xml!, "Command")).toBe(join(launcherDir, LAUNCHER_EXE));
    expect(element(create.xml!, "Delay")).toBe("PT20S");
    expect(create.xml).not.toContain("RestartOnFailure");

    // Queda solo el lanzador: ni el XML ni el temporal de la compilación.
    expect(readdirSync(launcherDir)).toEqual([LAUNCHER_EXE]);
  });

  const failures: [string, Scenario, RegExp][] = [
    ["sin csc.exe", { hasCsc: false }, /csc\.exe/],
    ["la compilación falla", { csc: "falla" }, /compil/i],
    ["csc no puede ni arrancar (antivirus)", { csc: "no-arranca" }, /antivirus/i],
    ["csc termina pero el exe no aparece (antivirus)", { csc: "sin-exe" }, /antivirus/i],
  ];
  for (const [name, scenario, reason] of failures) {
    it(`${name}: motivo claro, sin tarea y sin archivos a medias`, () => {
      const { tools, calls, launcherDir, localAppData, spec } = fakeAutostart(scenario);
      const result = tools.install(spec);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.reason).toMatch(reason);
      // Nunca rutas en el mensaje (llevan el nombre del usuario).
      expect(!result.ok && result.reason).not.toContain(localAppData);
      expect(calls.some((call) => call.args[0] === "/Create")).toBe(false);
      expect(existsSync(launcherDir)).toBe(false);
      expect(readdirSync(localAppData)).toEqual([]);
    });
  }

  it("Windows rechaza la tarea: motivo, y se borra lo que se acababa de crear", () => {
    const { tools, launcherDir, spec } = fakeAutostart({ create: 1 });
    const result = tools.install(spec);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/schtasks|tarea/i);
    expect(existsSync(launcherDir)).toBe(false);
  });

  it("reinstalar con un lanzador anterior: si la compilación falla, el anterior queda intacto", () => {
    const { tools, launcherDir, spec } = fakeAutostart({ csc: "falla" });
    mkdirSync(launcherDir, { recursive: true });
    writeFileSync(join(launcherDir, LAUNCHER_EXE), "lanzador anterior");
    expect(tools.install(spec).ok).toBe(false);
    expect(readdirSync(launcherDir)).toEqual([LAUNCHER_EXE]);
    expect(readFileSync(join(launcherDir, LAUNCHER_EXE), "utf8")).toBe("lanzador anterior");
  });

  it("sin LOCALAPPDATA válida: error sin crear nada ni compilar", () => {
    const calls: string[] = [];
    const tools = createWindowsAutostart({
      env: { LOCALAPPDATA: "relativa" },
      account: () => "x",
      runSync: (command) => (calls.push(command), { status: 0 }),
      runOutput: (command) => (calls.push(command), { status: 0, stdout: "" }),
    });
    const result = tools.install(fakeAutostart().spec);
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("autostart:remove", () => {
  it("con tarea: /Delete con argumentos fijos y borra el lanzador", () => {
    const { tools, calls, launcherDir, spec } = fakeAutostart();
    tools.install(spec);
    calls.length = 0;
    expect(tools.remove()).toMatchObject({ existed: true });
    expect(calls.map((call) => call.args)).toEqual([
      ["/Query", "/TN", TASK_NAME],
      ["/Delete", "/TN", TASK_NAME, "/F"],
    ]);
    expect(existsSync(launcherDir)).toBe(false);
  });

  it("Windows no deja borrar la tarea: error y el lanzador no se toca", () => {
    const { tools, launcherDir, spec } = fakeAutostart();
    tools.install(spec);
    // Mismo entorno, pero /Delete falla.
    const failing = createWindowsAutostart({
      env: { LOCALAPPDATA: join(launcherDir, "..", ".."), WINDIR: "C:\\Windows" },
      account: () => "x",
      runSync: (_command, args) => ({ status: args[0] === "/Delete" ? 1 : 0 }),
      runOutput: () => ({ status: 0, stdout: "" }),
    });
    const result = failing.remove();
    expect(result.existed).toBe(true);
    expect(result.error).toMatch(/no quitó/);
    expect(readdirSync(launcherDir)).toEqual([LAUNCHER_EXE]);
  });

  it("sin tarea: no llama a /Delete", () => {
    const { tools, calls } = fakeAutostart({ query: 1 });
    expect(tools.remove()).toMatchObject({ existed: false });
    expect(calls.map((call) => call.args[0])).toEqual(["/Query"]);
  });
});

describe("isInstalled (para los mensajes de cómo arrancar)", () => {
  it("schtasks /Query de la tarea, con argumentos fijos y solo eso", () => {
    const { tools, calls } = fakeAutostart();
    expect(tools.isInstalled()).toBe(true);
    expect(calls.map((call) => call.args)).toEqual([["/Query", "/TN", TASK_NAME]]);
    expect(calls[0]!.command.toLowerCase()).toMatch(/[\\/]system32[\\/]schtasks\.exe$/);
  });

  it("sin tarea, o si schtasks no se pudo correr: no instalada", () => {
    expect(fakeAutostart({ query: 1 }).tools.isInstalled()).toBe(false);
    const broken = createWindowsAutostart({
      env: { WINDIR: "C:\\Windows" },
      account: () => "x",
      runSync: () => ({ status: null, error: new Error("ENOENT") }),
      runOutput: () => ({ status: 0, stdout: "" }),
    });
    expect(broken.isInstalled()).toBe(false);
  });
});

describe("procesos (detener a la fuerza)", () => {
  it("isNodeProcess: tasklist con filtro fijo por PID, y solo node.exe cuenta", () => {
    const yes = fakeAutostart({ tasklist: '"node.exe","4242","Console","1","45.000 K"\r\n' });
    expect(yes.tools.isNodeProcess(4242)).toBe(true);
    expect(yes.calls.at(-1)!.args).toEqual(["/FI", "PID eq 4242", "/FO", "CSV", "/NH"]);
    expect(yes.calls.at(-1)!.command.toLowerCase()).toMatch(/[\\/]system32[\\/]tasklist\.exe$/);

    expect(fakeAutostart({ tasklist: '"nvidia-smi.exe","4242","Console","1","5.000 K"\r\n' }).tools.isNodeProcess(4242)).toBe(false);
    expect(fakeAutostart({ tasklist: "INFO: No tasks are running which match the specified criteria.\r\n" }).tools.isNodeProcess(4242)).toBe(false);
    expect(fakeAutostart({ tasklist: '"node.exe.evil","4242"' }).tools.isNodeProcess(4242)).toBe(false);
    // node.exe, pero con otro PID (salida rara o filtro ignorado): no es ese.
    expect(fakeAutostart({ tasklist: '"node.exe","42420","Console","1","45.000 K"\r\n' }).tools.isNodeProcess(4242)).toBe(false);
    expect(fakeAutostart({ tasklist: 'x "node.exe","4242"' }).tools.isNodeProcess(4242)).toBe(false);
    // Salida con solo \n y sangría: igual se lee.
    expect(fakeAutostart({ tasklist: '\n  "node.exe","4242","Console"\n' }).tools.isNodeProcess(4242)).toBe(true);
  });

  it("isNodeProcess: si tasklist falla, no es node (no se mata nada)", () => {
    const tools = createWindowsAutostart({
      env: { WINDIR: "C:\\Windows" },
      account: () => "x",
      runSync: () => ({ status: 0 }),
      runOutput: () => ({ status: 1, stdout: '"node.exe","4242"' }),
    });
    expect(tools.isNodeProcess(4242)).toBe(false);
    const broken = createWindowsAutostart({
      env: { WINDIR: "C:\\Windows" },
      account: () => "x",
      runSync: () => ({ status: 0 }),
      runOutput: () => ({ status: null, stdout: '"node.exe","4242"', error: new Error("no arrancó") }),
    });
    expect(broken.isNodeProcess(4242)).toBe(false);
  });

  it("isNodeProcess: un PID que no es entero positivo ni se consulta", () => {
    const { tools, calls } = fakeAutostart({ tasklist: '"node.exe","1"' });
    for (const pid of [0, -1, 1.5, Number.NaN]) expect(tools.isNodeProcess(pid)).toBe(false);
    expect(calls).toEqual([]);
  });

  it("killTree: taskkill del árbol de ESE PID, nunca por nombre", () => {
    const { tools, calls } = fakeAutostart();
    expect(tools.killTree(4242)).toBe(true);
    expect(calls.at(-1)!.args).toEqual(["/PID", "4242", "/T", "/F"]);
    expect(calls.at(-1)!.command.toLowerCase()).toMatch(/[\\/]system32[\\/]taskkill\.exe$/);
    expect(calls.flatMap((call) => call.args)).not.toContain("/IM");
  });

  it("endTask: schtasks /End de la tarea", () => {
    const { tools, calls } = fakeAutostart();
    tools.endTask();
    expect(calls.at(-1)!.args).toEqual(["/End", "/TN", TASK_NAME]);
  });
});

function cliDeps(overrides: Partial<CliDeps> = {}): CliDeps & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    dir: tempDir(),
    appDir: tempDir(),
    platform: createMacosPlatform(),
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    probe: { now: () => 0, uptimeMs: () => 0, isAlive: () => false, probePort: async () => false },
    requestShutdown: async () => false,
    open: () => {},
    sleep: async () => {},
    nodePath: "/usr/bin/node",
    ...overrides,
    out,
    err,
  };
}

describe("npm run autostart:* (CLI)", () => {
  it("en un sistema sin arranque (macOS): lo dice y sale con 1", async () => {
    for (const command of ["install", "remove"]) {
      const deps = cliDeps();
      expect(await cli(command, deps)).toBe(1);
      expect(deps.err.join("\n")).toMatch(/solo Windows/i);
    }
  });

  it("install: pasa node, el script del repo y la fuente del lanzador", async () => {
    const seen: AutostartInstall[] = [];
    const platform = {
      ...createMacosPlatform(),
      autostart: {
        install: (spec: AutostartInstall) => (seen.push(spec), { ok: true as const }),
        remove: () => ({ existed: true }),
        isInstalled: () => true,
        endTask: () => {},
        isNodeProcess: () => false,
        killTree: () => false,
      },
    };
    const deps = cliDeps({ platform, nodePath: "C:\\node\\node.exe" });
    expect(await cli("install", deps)).toBe(0);
    expect(seen).toEqual([
      {
        node: "C:\\node\\node.exe",
        script: join(deps.appDir, "src", "index.ts"),
        workDir: deps.appDir,
        source: join(deps.appDir, "tools", "arranque", "MiniDeckOculto.cs"),
      },
    ]);
    expect(deps.out.join("\n")).toMatch(/iniciar sesión/i);
  });

  it("install que falla: muestra el motivo y sale con 1", async () => {
    const platform = {
      ...createMacosPlatform(),
      autostart: {
        install: () => ({ ok: false as const, reason: "motivo de prueba" }),
        remove: () => ({ existed: false }),
        isInstalled: () => false,
        endTask: () => {},
        isNodeProcess: () => false,
        killTree: () => false,
      },
    };
    const deps = cliDeps({ platform });
    expect(await cli("install", deps)).toBe(1);
    expect(deps.err.join("\n")).toContain("motivo de prueba");
  });

  it("comando desconocido: ayuda y 1", async () => {
    const deps = cliDeps();
    expect(await cli("borrar-todo", deps)).toBe(1);
    expect(deps.err.join("\n")).toMatch(/install.*remove.*stop/s);
  });
});

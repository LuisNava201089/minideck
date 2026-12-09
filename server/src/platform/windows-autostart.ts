// Arranque con Windows (npm run autostart:*): una tarea programada del usuario
// actual, "al iniciar sesión", que corre un lanzador sin ventana compilado aquí
// mismo con el csc.exe del .NET Framework 4.x que trae Windows.
//
// Por qué un lanzador: node.exe es un programa de consola y, lanzado directo
// por la tarea, abre una ventana. El lanzador es de tipo ventana (winexe, sin
// consola), arranca node con CreateNoWindow, espera a que termine y devuelve
// su código de salida. Si node se cae (código distinto de 0) el propio lanzador
// lo relanza: el RestartOnFailure de la tarea no actúa cuando el programa ya
// arrancó y después sale con error (comprobado con taskkill /F al node).
//
// Todo con argumentos fijos y sin shell. Si algo falla no queda nada a medias.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { win32 } from "node:path";
import type { AutostartInstall, AutostartTools } from "./index.ts";

export const TASK_NAME = "MiniDeck";
export const LAUNCHER_EXE = "MiniDeckOculto.exe";
/** Salida de csc antes de ponerla en su lugar. */
const LAUNCHER_TMP = "MiniDeckOculto.nuevo.exe";
const TASK_XML = "tarea.xml";

export interface TaskSpec {
  /** Cuenta como "EQUIPO\\usuario". */
  userId: string;
  launcher: string;
  node: string;
  script: string;
  workDir: string;
}

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Una ruta de Windows nunca lleva comillas: si las trae, rompería los argumentos. */
function quoted(path: string): string {
  if (path.includes('"')) throw new Error("Una ruta con comillas no es válida en Windows.");
  return `"${path}"`;
}

/**
 * La tarea en XML (lo que schtasks /XML espera). Con flags de línea no se
 * puede quitar el límite de 72 h ni permitir batería.
 */
export function taskXml(spec: TaskSpec): string {
  const user = xmlEscape(spec.userId);
  const args = `${quoted(spec.node)} ${quoted(spec.script)}`;
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "  <RegistrationInfo>",
    "    <Description>MiniDeck: arranca el servidor al iniciar sesión, sin ventana (npm run autostart:install).</Description>",
    "  </RegistrationInfo>",
    "  <Triggers>",
    "    <LogonTrigger>",
    "      <Enabled>true</Enabled>",
    `      <UserId>${user}</UserId>`,
    // Que el escritorio termine de cargar antes de abrir puertos y procesos.
    "      <Delay>PT20S</Delay>",
    "    </LogonTrigger>",
    "  </Triggers>",
    "  <Principals>",
    '    <Principal id="Author">',
    `      <UserId>${user}</UserId>`,
    // Solo con la sesión iniciada, en el escritorio del usuario y sin admin.
    "      <LogonType>InteractiveToken</LogonType>",
    "      <RunLevel>LeastPrivilege</RunLevel>",
    "    </Principal>",
    "  </Principals>",
    "  <Settings>",
    "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "    <AllowHardTerminate>true</AllowHardTerminate>",
    "    <StartWhenAvailable>false</StartWhenAvailable>",
    "    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>",
    "    <IdleSettings>",
    "      <StopOnIdleEnd>false</StopOnIdleEnd>",
    "      <RestartOnIdle>false</RestartOnIdle>",
    "    </IdleSettings>",
    "    <AllowStartOnDemand>true</AllowStartOnDemand>",
    "    <Enabled>true</Enabled>",
    "    <Hidden>false</Hidden>",
    "    <RunOnlyIfIdle>false</RunOnlyIfIdle>",
    "    <WakeToRun>false</WakeToRun>",
    // Sin límite: el de por defecto (72 h) mataría MiniDeck a los tres días.
    "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
    // 4 = prioridad normal. La de por defecto (7) es "bajo lo normal" y la heredaría node.
    "    <Priority>4</Priority>",
    // Sin RestartOnFailure: no actúa si el lanzador ya arrancó; reinicia el lanzador (ver MiniDeckOculto.cs).
    "  </Settings>",
    '  <Actions Context="Author">',
    "    <Exec>",
    `      <Command>${xmlEscape(spec.launcher)}</Command>`,
    `      <Arguments>${xmlEscape(args)}</Arguments>`,
    `      <WorkingDirectory>${xmlEscape(spec.workDir)}</WorkingDirectory>`,
    "    </Exec>",
    "  </Actions>",
    "</Task>",
    "",
  ].join("\r\n");
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Deshace xmlEscape. null si hay un & que no es una de esas cinco entidades. */
function xmlUnescape(text: string): string | null {
  if (/&(?!(?:amp|lt|gt|quot|apos);)/.test(text)) return null;
  return text.replace(/&(amp|lt|gt|quot|apos);/g, (_match, name: string) => XML_ENTITIES[name]!);
}

/** Cuántas veces abre el elemento `name` (con o sin atributos). */
function opens(text: string, name: string): number {
  return (text.match(new RegExp(`<${name}[\\s>]`, "g")) ?? []).length;
}

/**
 * El <Command> de la única acción de la tarea (lo que da schtasks /Query /XML),
 * o null si el XML no tiene exactamente esa forma: un solo <Actions> con una
 * sola <Exec> y nada más (ni otra acción, ni comentarios), y un solo <Command>
 * en todo el documento. Ante cualquier duda, null: la tarea no se toca.
 */
export function taskCommand(xml: string): string | null {
  // Si schtasks entrega UTF-16 y se leyó como UTF-8, quedan NUL entre letras.
  const text = xml.replace(/\u0000/g, "").trim();
  if (opens(text, "Task") !== 1 || !text.endsWith("</Task>")) return null;
  if (opens(text, "Actions") !== 1 || opens(text, "Exec") !== 1 || opens(text, "Command") !== 1) return null;
  const actions = /<Actions(?:\s[^>]*)?>([\s\S]*?)<\/Actions>/.exec(text);
  if (actions === null) return null;
  const exec = /<Exec>([\s\S]*?)<\/Exec>/.exec(actions[1]!);
  if (exec === null || actions[1]!.replace(exec[0], "").trim() !== "") return null;
  const command = /<Command>([^<]*)<\/Command>/.exec(exec[1]!);
  return command === null ? null : xmlUnescape(command[1]!);
}

export interface RunResult {
  status: number | null;
  error?: Error;
}

export interface OutputResult extends RunResult {
  stdout: string;
}

export interface WindowsAutostartDeps {
  runSync: (command: string, args: string[]) => RunResult;
  runOutput: (command: string, args: string[]) => OutputResult;
  env: Record<string, string | undefined>;
  account: () => string;
}

export const defaultRunOutput = (command: string, args: string[]): OutputResult => {
  const result = spawnSync(command, args, {
    shell: false,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf8",
    timeout: 10_000,
  });
  return { status: result.status, stdout: result.stdout ?? "", error: result.error };
};

/** Solo rutas con letra de unidad: nunca la carpeta actual ni una ruta de red. */
function driveBase(value: string | undefined): string | null {
  return value !== undefined && /^[a-zA-Z]:[\\/]/.test(value) ? value : null;
}

function errnoCode(err: unknown): string {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : "error";
}

export function createWindowsAutostart(deps: WindowsAutostartDeps): AutostartTools {
  const windir = driveBase(deps.env.SystemRoot) ?? driveBase(deps.env.WINDIR) ?? "C:\\Windows";
  const system32 = (exe: string): string => win32.join(windir, "System32", exe);
  const schtasks = system32("schtasks.exe");
  /** El csc del .NET Framework 4.x (C# 5) que trae Windows. */
  const csc = win32.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");

  /** %LOCALAPPDATA%\MiniDeck\arranque: fuera del repo, por usuario y sin roaming. */
  function launcherDir(): string | null {
    const base = driveBase(deps.env.LOCALAPPDATA);
    return base === null ? null : win32.join(base, "MiniDeck", "arranque");
  }

  /** Borra la carpeta si quedó vacía (y su padre MiniDeck, si también). */
  function removeIfEmpty(dir: string): void {
    for (const target of [dir, win32.dirname(dir)]) {
      try {
        if (readdirSync(target).length > 0) return;
        rmdirSync(target);
      } catch {
        return;
      }
    }
  }

  /** Borra el lanzador y sus restos. Un aviso si sigue en uso; si no, undefined. */
  function removeLauncher(dir: string): string | undefined {
    try {
      rmSync(win32.join(dir, LAUNCHER_TMP), { force: true });
      rmSync(win32.join(dir, TASK_XML), { force: true });
      rmSync(win32.join(dir, LAUNCHER_EXE), { force: true });
      removeIfEmpty(dir);
      return undefined;
    } catch {
      return "El lanzador sigue en uso: se borrará la próxima vez que corras npm run autostart:remove con MiniDeck detenido.";
    }
  }

  function compile(source: string, out: string): string | null {
    if (!existsSync(csc)) {
      return (
        "No se encontró el compilador de C# de Windows (csc.exe del .NET Framework 4.x). " +
        'Actívalo en "Características de Windows" (.NET Framework 4.8) y vuelve a intentar.'
      );
    }
    const result = deps.runSync(csc, ["/nologo", "/target:winexe", "/optimize+", `/out:${out}`, source]);
    if (result.error) {
      return `No se pudo ejecutar csc.exe (${errnoCode(result.error)}). Puede que un antivirus lo esté bloqueando.`;
    }
    if (result.status !== 0) {
      return `La compilación del lanzador falló (csc.exe terminó con código ${result.status ?? "desconocido"}).`;
    }
    if (!existsSync(out)) {
      return "csc.exe terminó pero el lanzador no aparece: puede que un antivirus lo haya bloqueado o borrado.";
    }
    return null;
  }

  return {
    install(spec: AutostartInstall) {
      const dir = launcherDir();
      if (dir === null) {
        return { ok: false, reason: "No se encontró la carpeta LOCALAPPDATA de Windows." };
      }
      const exe = win32.join(dir, LAUNCHER_EXE);
      const tmp = win32.join(dir, LAUNCHER_TMP);
      const xml = win32.join(dir, TASK_XML);
      const hadLauncher = existsSync(exe);
      let placed = false;
      const fail = (reason: string) => {
        rmSync(tmp, { force: true });
        rmSync(xml, { force: true });
        // El lanzador nuevo solo se borra si antes no había uno (no se toca la instalación anterior).
        if (placed && !hadLauncher) rmSync(exe, { force: true });
        removeIfEmpty(dir);
        return { ok: false as const, reason };
      };
      let content: string;
      try {
        content = taskXml({ userId: deps.account(), launcher: exe, node: spec.node, script: spec.script, workDir: spec.workDir });
      } catch (err) {
        return { ok: false, reason: (err as Error).message };
      }
      try {
        mkdirSync(dir, { recursive: true });
        rmSync(tmp, { force: true });
      } catch (err) {
        return fail(`No se pudo preparar la carpeta del lanzador (${errnoCode(err)}).`);
      }
      const compileError = compile(spec.source, tmp);
      if (compileError !== null) return fail(compileError);
      try {
        renameSync(tmp, exe);
        placed = true;
      } catch (err) {
        return fail(
          `No se pudo poner el lanzador en su lugar (${errnoCode(err)}). ` +
            "Si MiniDeck está corriendo, detenlo con npm run autostart:stop y vuelve a intentar.",
        );
      }
      try {
        // UTF-16 con BOM: el formato que schtasks espera para /XML.
        writeFileSync(xml, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, "utf16le")]));
      } catch (err) {
        return fail(`No se pudo escribir la definición de la tarea (${errnoCode(err)}).`);
      }
      const created = deps.runSync(schtasks, ["/Create", "/TN", TASK_NAME, "/XML", xml, "/F"]);
      rmSync(xml, { force: true });
      if (created.error || created.status !== 0) {
        return fail(
          `Windows no aceptó la tarea programada (schtasks terminó con código ${created.status ?? errnoCode(created.error)}). ` +
            "Si dice acceso denegado, tu cuenta no puede crear tareas al iniciar sesión sin ser administrador.",
        );
      }
      return { ok: true };
    },

    remove() {
      const exists = deps.runSync(schtasks, ["/Query", "/TN", TASK_NAME]);
      const existed = !exists.error && exists.status === 0;
      let note: string | undefined;
      if (existed) {
        const deleted = deps.runSync(schtasks, ["/Delete", "/TN", TASK_NAME, "/F"]);
        if (deleted.error || deleted.status !== 0) {
          return { existed, error: `Windows no quitó la tarea (schtasks terminó con código ${deleted.status ?? "desconocido"}).` };
        }
      }
      const dir = launcherDir();
      if (dir !== null) note = removeLauncher(dir);
      return note === undefined ? { existed } : { existed, note };
    },

    removeOwn() {
      // Sin LOCALAPPDATA no se sabe cuál es el lanzador: no se puede confirmar nada.
      const dir = launcherDir();
      if (dir === null) return { error: "No se encontró la carpeta LOCALAPPDATA de Windows: no se tocó la tarea MiniDeck." };
      const query = deps.runOutput(schtasks, ["/Query", "/TN", TASK_NAME, "/XML"]);
      if (query.error) return { error: `No se pudo consultar la tarea MiniDeck (${errnoCode(query.error)}): no se tocó.` };
      if (query.status !== 0) {
        // No hay tarea: solo queda el lanzador, si quedó.
        const note = removeLauncher(dir);
        return note === undefined ? { outcome: "absent" as const } : { outcome: "absent" as const, note };
      }
      const command = taskCommand(query.stdout);
      // Sin distinguir mayúsculas (Windows), pero la ruta exacta: ni comillas, ni argumentos, ni otra carpeta.
      if (command === null || command.toLowerCase() !== win32.join(dir, LAUNCHER_EXE).toLowerCase()) {
        return { outcome: "foreign" as const };
      }
      const deleted = deps.runSync(schtasks, ["/Delete", "/TN", TASK_NAME, "/F"]);
      if (deleted.error || deleted.status !== 0) {
        return { error: `Windows no quitó la tarea (schtasks terminó con código ${deleted.status ?? "desconocido"}).` };
      }
      const note = removeLauncher(dir);
      return note === undefined ? { outcome: "removed" as const } : { outcome: "removed" as const, note };
    },

    isInstalled() {
      const result = deps.runSync(schtasks, ["/Query", "/TN", TASK_NAME]);
      return !result.error && result.status === 0;
    },

    endTask() {
      deps.runSync(schtasks, ["/End", "/TN", TASK_NAME]);
    },

    isNodeProcess(pid) {
      if (!Number.isInteger(pid) || pid <= 0) return false;
      const result = deps.runOutput(system32("tasklist.exe"), ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]);
      if (result.error || result.status !== 0) return false;
      // "node.exe","4242","Console","1","45.000 K": se exige el nombre y el PID exactos.
      return result.stdout
        .split(/\r?\n/)
        .some((line) => {
          const fields = /^"([^"]*)","(\d+)"/.exec(line.trim());
          return fields !== null && fields[1]!.toLowerCase() === "node.exe" && Number(fields[2]) === pid;
        });
    },

    killTree(pid) {
      if (!Number.isInteger(pid) || pid <= 0) return false;
      const result = deps.runSync(system32("taskkill.exe"), ["/PID", String(pid), "/T", "/F"]);
      return !result.error && result.status === 0;
    },
  };
}

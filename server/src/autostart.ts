// npm run autostart:install | autostart:remove | autostart:stop | abrir-panel
//
// Arranque con la sesión sin instalador ni bandeja, en modo repo: la tarea
// corre src/index.ts --autostart con la misma carpeta de datos que npm start
// (mismo token: el iPad sigue emparejado).
//
// - install / remove: la tarea programada (ver src/platform/windows-autostart.ts).
//   remove --solo-la-de-minideck (el instalador): solo si la tarea corre el lanzador de MiniDeck.
// - stop: cierre ordenado por el panel (POST /api/apagar); si no alcanza, a la
//   fuerza sobre ESE PID, solo si está CONFIRMADO (node.exe con la hora de
//   inicio anotada, ±2000 ms). Nunca por nombre de proceso.
// - abrir-panel: abre la URL guardada sin mostrarla.
import { spawn } from "node:child_process";
import { request } from "node:http";
import { join, resolve } from "node:path";
import { confirmedPid, configuredPort, defaultProbeDeps, livePid } from "./instance.ts";
import type { ProbeDeps } from "./instance.ts";
import { currentPlatform } from "./platform/index.ts";
import type { Platform } from "./platform/index.ts";
import { readPanelUrl, readPidRecord, removePanelUrl, removePidFile, validPanelUrl } from "./runtime-files.ts";

export interface CliDeps {
  /** Carpeta de datos (modo repo: la misma que la del programa). */
  dir: string;
  /** Carpeta del programa (server/). */
  appDir: string;
  platform: Platform;
  print: (line: string) => void;
  printError: (line: string) => void;
  probe: ProbeDeps;
  requestShutdown: (url: string) => Promise<boolean>;
  /** Abre la URL en el navegador predeterminado. */
  open: (url: string) => void;
  sleep: (ms: number) => Promise<void>;
  /** node.exe que la tarea va a usar (el de hoy). */
  nodePath: string;
  /** Cuánto esperar a que se cierre (en orden, y después a la fuerza). Default 10 s. */
  waitMs?: number;
  pollMs?: number;
}

const USAGE = "Uso: npm run autostart:install | autostart:remove | autostart:stop | abrir-panel";
const ONLY_WINDOWS = "El arranque con la sesión es solo Windows por ahora.";
const START_TASK = "Arráncalo con: schtasks /Run /TN MiniDeck";
const START_NPM = "Arráncalo con: npm start";
/** El PID anotado no se pudo confirmar como este MiniDeck (C8): nunca se mata. */
const NOT_CONFIRMED = "No pude confirmar que el proceso sea MiniDeck: no lo detuve. Ciérralo desde el panel.";

/** Cómo arrancarlo de nuevo: la tarea si está instalada (mismo modo sin ventana), si no npm start. */
function startHint(deps: CliDeps): string {
  return deps.platform.autostart?.isInstalled() === true ? START_TASK : START_NPM;
}

/** remove solo si la tarea es la que creó MiniDeck (lo usa el instalador al migrar). */
const OWN_ONLY_FLAG = "--solo-la-de-minideck";
const FOREIGN_TASK = "Hay una tarea MiniDeck que no creó MiniDeck: no se tocó.";

/** `flags`: lo que va después del comando. Solo remove lo mira. */
export async function cli(command: string | undefined, deps: CliDeps, flags: readonly string[] = []): Promise<number> {
  switch (command) {
    case "install":
      return install(deps);
    case "remove":
      if (flags.length === 0) return remove(deps);
      // Un flag mal escrito no puede caer en el remove de siempre (que borra cualquier tarea MiniDeck).
      if (flags.length !== 1 || flags[0] !== OWN_ONLY_FLAG) {
        deps.printError(`Uso: node src/autostart.ts remove [${OWN_ONLY_FLAG}]`);
        return 1;
      }
      return removeOwn(deps);
    case "stop":
      return stop(deps);
    case "abrir-panel":
      return openPanel(deps);
    default:
      deps.printError(USAGE);
      return 1;
  }
}

function install(deps: CliDeps): number {
  const tools = deps.platform.autostart;
  if (!tools) {
    deps.printError(ONLY_WINDOWS);
    return 1;
  }
  const result = tools.install({
    node: deps.nodePath,
    script: join(deps.appDir, "src", "index.ts"),
    workDir: deps.appDir,
    source: join(deps.appDir, "tools", "arranque", "MiniDeckOculto.cs"),
  });
  if (!result.ok) {
    deps.printError(`No se creó el arranque con la sesión: ${result.reason}`);
    return 1;
  }
  deps.print("Listo: MiniDeck arrancará solo, sin ventana, 20 s después de iniciar sesión.");
  deps.print("Para arrancarlo ahora sin cerrar la sesión: schtasks /Run /TN MiniDeck");
  deps.print("Si cambias de versión de node o mueves el repo, vuelve a correr npm run autostart:install.");
  return 0;
}

function remove(deps: CliDeps): number {
  const tools = deps.platform.autostart;
  if (!tools) {
    deps.printError(ONLY_WINDOWS);
    return 1;
  }
  const result = tools.remove();
  if (result.error !== undefined) {
    deps.printError(result.error);
    return 1;
  }
  deps.print(result.existed ? "Arranque con la sesión quitado." : "No había arranque con la sesión.");
  if (result.note !== undefined) deps.print(result.note);
  if (result.existed) {
    deps.print("Si MiniDeck está corriendo, sigue hasta que lo detengas (npm run autostart:stop) o cierres la sesión.");
  }
  return 0;
}

/** remove --solo-la-de-minideck: la tarea se quita solo si corre el lanzador de MiniDeck. */
function removeOwn(deps: CliDeps): number {
  const tools = deps.platform.autostart;
  if (!tools?.removeOwn) {
    deps.printError(ONLY_WINDOWS);
    return 1;
  }
  const result = tools.removeOwn();
  if ("error" in result) {
    deps.printError(result.error);
    return 1;
  }
  switch (result.outcome) {
    case "removed":
      deps.print("Arranque con la sesión del modo repo quitado (tarea MiniDeck y su lanzador).");
      break;
    case "absent":
      deps.print("No había tarea MiniDeck.");
      break;
    case "foreign":
      deps.print(FOREIGN_TASK);
      break;
  }
  if (result.note !== undefined) deps.print(result.note);
  return 0;
}

/** true si el proceso desaparece antes de `waitMs` (se cuenta por vueltas: sin reloj real). */
async function waitGone(deps: CliDeps, pid: number): Promise<boolean> {
  const waitMs = deps.waitMs ?? 10_000;
  const pollMs = deps.pollMs ?? 200;
  for (let waited = 0; ; waited += pollMs) {
    if (!deps.probe.isAlive(pid)) return true;
    if (waited >= waitMs) return false;
    await deps.sleep(pollMs);
  }
}

async function stop(deps: CliDeps): Promise<number> {
  const { dir, probe } = deps;
  const record = readPidRecord(dir);
  const pid = livePid(dir, probe);
  if (pid === null) {
    // Restos de un cierre brusco o de antes de reiniciar el PC.
    if (record !== null) removePidFile(dir, record.pid);
    removePanelUrl(dir);
    const port = configuredPort(dir);
    if (await probe.probePort(port)) {
      deps.printError(`El puerto ${port} está ocupado, pero no por un MiniDeck que este comando reconozca: no se toca ese proceso.`);
      return 1;
    }
    deps.print("MiniDeck no está corriendo.");
    deps.print(startHint(deps));
    return 0;
  }
  const autostart = record?.autostart === true;
  const again = autostart ? " Vuelve a arrancar solo al iniciar sesión de nuevo." : "";
  const cleanup = (): void => {
    removePidFile(dir, pid);
    removePanelUrl(dir);
  };
  const stopped = (line: string): number => {
    cleanup();
    deps.print(line);
    deps.print(startHint(deps));
    return 0;
  };

  // 1) En orden: el propio MiniDeck mata nvidia-smi, el PowerShell de red, el micrófono y ffmpeg, y sale con 0.
  const url = readPanelUrl(dir);
  if (url !== null) await deps.requestShutdown(url).catch(() => false);
  if (await waitGone(deps, pid)) return stopped(`MiniDeck detenido.${again}`);

  // 2) A la fuerza, solo sobre ese PID y solo si está confirmado: es node.exe y
  //    arrancó a la hora anotada (Windows reutiliza los PID).
  const tools = deps.platform.autostart;
  if (!tools) {
    deps.printError("MiniDeck no se cerró a tiempo y en este sistema no se puede forzar: ciérralo a mano.");
    return 1;
  }
  if (!tools.isNodeProcess(pid)) {
    deps.printError("El proceso anotado ya no es node.exe (no es MiniDeck): no se toca.");
    deps.printError(NOT_CONFIRMED);
    return 1;
  }
  // Se relee el registro: tiene que seguir anotando ESE PID.
  if (confirmedPid(dir, probe) !== pid) {
    deps.printError(NOT_CONFIRMED);
    return 1;
  }
  // Primero la tarea: termina el lanzador, que si no relanzaría node al verlo morir.
  if (autostart) tools.endTask();
  // /T: el árbol entero, con nvidia-smi y el PowerShell de red si siguen vivos.
  tools.killTree(pid);
  if (await waitGone(deps, pid)) return stopped(`MiniDeck detenido a la fuerza (no respondió al cierre ordenado).${again}`);
  deps.printError("MiniDeck no se detuvo ni a la fuerza. Ciérralo desde el Administrador de tareas (node.exe).");
  return 1;
}

async function openPanel(deps: CliDeps): Promise<number> {
  if (livePid(deps.dir, deps.probe) === null) {
    deps.printError(`MiniDeck no está corriendo. ${startHint(deps)}`);
    return 1;
  }
  const url = readPanelUrl(deps.dir);
  if (url === null) {
    deps.printError(
      'No se encontró la dirección del panel: puede estar apagado ("panel": false en config.local.json) ' +
        "o con su puerto ocupado. Revisa el log (carpeta logs).",
    );
    return 1;
  }
  // La URL lleva el token: se abre, nunca se muestra.
  deps.open(url);
  deps.print("Panel abierto en el navegador.");
  return 0;
}

/** POST /<token>/api/apagar al panel, como lo haría el propio panel. true si respondió ok. */
export function requestShutdown(url: string, timeoutMs = 3000): Promise<boolean> {
  const valid = validPanelUrl(url);
  if (valid === null) return Promise.resolve(false);
  const target = new URL(valid);
  const port = Number(target.port);
  return new Promise((done) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: `${target.pathname}api/apagar`,
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          "Content-Type": "application/json",
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          try {
            done(res.statusCode === 200 && (JSON.parse(Buffer.concat(chunks).toString("utf8")) as { ok?: unknown }).ok === true);
          } catch {
            done(false);
          }
        });
        res.on("error", () => done(false));
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => done(false));
    req.end("{}");
  });
}

/** Abre `url` con el programa asociado del sistema, suelto y sin shell. */
function openInBrowser(platform: Platform): (url: string) => void {
  return (url) => {
    const command = platform.openCommand(url, true);
    const child = spawn(command.command, command.args, {
      ...command.options,
      shell: false,
      stdio: "ignore",
      windowsHide: true,
      detached: command.attached !== true,
    });
    child.on("error", () => {});
    child.unref();
  };
}

if (import.meta.main) {
  // Modo repo: la carpeta de datos es la del programa (server/), igual que npm start.
  const appDir = resolve(import.meta.dirname, "..");
  const platform = currentPlatform();
  cli(process.argv[2], {
    dir: appDir,
    appDir,
    platform,
    print: (line) => console.log(line),
    printError: (line) => console.error(line),
    probe: defaultProbeDeps(platform),
    requestShutdown: (url) => requestShutdown(url),
    open: openInBrowser(platform),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    nodePath: process.execPath,
  }, process.argv.slice(3)).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      console.error("Error inesperado.");
      process.exitCode = 1;
    },
  );
}

// Una sola instancia: antes de arrancar se mira si ya hay un MiniDeck (archivo
// de PID fresco y vivo, o el puerto del deck ocupado). Si lo hay, npm start /
// panel / pair lo dicen y salen con 0, sin el error crudo de npm; --bandeja,
// con EXIT_ALREADY_RUNNING.
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { uptime } from "node:os";
import { join } from "node:path";
import { CONFIG_FILE } from "./data-files.ts";
import { DEFAULT_PORT, parseConfig } from "./config.ts";
import { isFresh, readPidRecord } from "./runtime-files.ts";

export type RunMode = "start" | "panel" | "pair" | "autostart" | "bandeja";

/**
 * --bandeja: ya hay otro MiniDeck. La bandeja no lo relanza y avisa. Los demás
 * modos salen con 0 (el lanzador de la tarea toma 0 como "detenido").
 */
export const EXIT_ALREADY_RUNNING = 4;

export interface ProbeDeps {
  now(): number;
  /** Milisegundos desde que arrancó el equipo. */
  uptimeMs(): number;
  /** true si existe un proceso con ese PID. */
  isAlive(pid: number): boolean;
  /** true si algo acepta conexiones en 127.0.0.1:<port>. */
  probePort(port: number): Promise<boolean>;
  /** PID de este proceso: nunca cuenta como "otro". */
  selfPid?: number;
}

/** Existe el proceso (señal 0: no le hace nada). EPERM = existe pero es de otro usuario. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function defaultProbeDeps(): ProbeDeps {
  return {
    now: () => Date.now(),
    uptimeMs: () => uptime() * 1000,
    isAlive: pidAlive,
    probePort: (port) => probeLocalPort(port),
    selfPid: process.pid,
  };
}

/** El puerto del deck según la config, sin crearla ni validarla de más. 47800 si no se puede leer. */
export function configuredPort(dir: string): number {
  try {
    return parseConfig(readFileSync(join(dir, CONFIG_FILE), "utf8")).port;
  } catch {
    return DEFAULT_PORT;
  }
}

/** El PID guardado si es de un MiniDeck que sigue vivo en este arranque del equipo; si no, null. */
export function livePid(dir: string, deps: ProbeDeps): number | null {
  const record = readPidRecord(dir);
  if (record === null || record.pid === (deps.selfPid ?? process.pid)) return null;
  if (!isFresh(record, deps.now(), deps.uptimeMs())) return null;
  return deps.isAlive(record.pid) ? record.pid : null;
}

/** "pid" o "port" si ya hay un MiniDeck en `dir`; null si no. */
export async function runningInstance(dir: string, deps: ProbeDeps): Promise<"pid" | "port" | null> {
  if (livePid(dir, deps) !== null) return "pid";
  return (await deps.probePort(configuredPort(dir))) ? "port" : null;
}

/** Conexión de prueba a 127.0.0.1:<port>. No manda nada: se cierra apenas conecta. */
export function probeLocalPort(port: number, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (result: boolean): void => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

export function runModeOf(argv: string[]): RunMode {
  if (argv.includes("--bandeja")) return "bandeja";
  if (argv.includes("--autostart")) return "autostart";
  if (argv.includes("--pair")) return "pair";
  if (argv.includes("--panel")) return "panel";
  return "start";
}

const RUNNING = "MiniDeck ya está corriendo (iniciado con Windows o en otra consola).";

/** Qué decir cuando ya hay otro: una línea, sin rutas. */
export function runningMessage(mode: RunMode): string {
  switch (mode) {
    case "start":
      return `${RUNNING} No hace falta arrancarlo otra vez. Panel: npm run abrir-panel. Para detenerlo: npm run autostart:stop.`;
    case "panel":
      return `${RUNNING} Abre su panel con npm run abrir-panel.`;
    case "pair":
      return (
        `${RUNNING} Empareja desde su panel (npm run abrir-panel, botón Emparejar iPad), ` +
        "o detenlo con npm run autostart:stop y vuelve a correr npm run pair."
      );
    case "autostart":
      return `${RUNNING} Este arranque no hace nada.`;
    case "bandeja":
      // Puede ser el del repo, o algo que ocupa su puerto: sin comandos de npm.
      return `${RUNNING} Este arranque no hace nada: deja un solo MiniDeck (el instalado o el del repo).`;
  }
}

// Un proceso auxiliar de larga duración que imprime una línea (o unas pocas)
// cada ~2 s: nvidia-smi y el PowerShell de la red comparten este ciclo de vida.
// Sin shell. Nunca dos procesos a la vez. Si falta o muere, se entrega la
// muestra "sin datos" y se reintenta como máximo cada 60 s.
import { spawn as nodeSpawn } from "node:child_process";

export interface LongProcess {
  stdout: { on(event: "data", cb: (chunk: Buffer | string) => void): unknown } | null;
  on(event: "error", cb: (err: Error) => void): unknown;
  on(event: "exit", cb: (code: number | null) => void): unknown;
  kill(): unknown;
}
export type LongSpawn = (command: string, args: string[]) => LongProcess;

export interface Source<T> {
  /** Arranca el proceso (si no corre ya). Cada vuelta llama a `onSample`; si falla, con la muestra vacía. */
  start(onSample: (sample: T) => void): void;
  /** Mata el proceso y cancela reintentos. Idempotente. */
  stop(): void;
}

/** Si el proceso falta o muere, no se vuelve a lanzar antes de esto. */
export const LONG_RETRY_MS = 60_000;
/** Dos tandas más juntas que esto son de la misma vuelta (varias GPU): vale la primera. */
const SAME_ROUND_MS = 1000;
/** Un buffer de línea sin salto más largo que esto es basura. */
const MAX_PENDING = 4096;

export const realLongSpawn: LongSpawn = (command, args) =>
  nodeSpawn(command, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }) as unknown as LongProcess;

/** Devuelve la muestra de una línea, o undefined para ignorarla. */
export type LineParser<T> = (line: string, now: number) => T | undefined;

export interface LongProcessOptions<T> {
  command: string;
  args: readonly string[];
  /** Muestra "sin datos". */
  empty: T;
  /** Se llama en cada lanzamiento: el estado del parser empieza de cero. */
  parser: () => LineParser<T>;
  spawn?: LongSpawn;
  retryMs?: number;
}

interface Run {
  proc: LongProcess;
  /** Lo matamos nosotros (stop): su fin no es un fallo. */
  killed: boolean;
}

export function createLongProcess<T>(options: LongProcessOptions<T>): Source<T> {
  const spawn = options.spawn ?? realLongSpawn;
  const retryMs = options.retryMs ?? LONG_RETRY_MS;
  let onSample: ((sample: T) => void) | undefined;
  let started = false;
  /** Único proceso que existe, aunque ya se le haya pedido morir. */
  let live: Run | undefined;
  let timer: NodeJS.Timeout | undefined;
  let lastSpawnAt = 0;
  let failed = false;

  const emit = (sample: T): void => {
    if (started) onSample?.(sample);
  };

  function attempt(): void {
    if (!started || live || timer) return;
    const wait = failed ? lastSpawnAt + retryMs - Date.now() : 0;
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = undefined;
        attempt();
      }, wait);
      return;
    }
    lastSpawnAt = Date.now();
    let run: Run;
    try {
      run = { proc: spawn(options.command, [...options.args]), killed: false };
    } catch {
      failed = true;
      emit(options.empty);
      attempt();
      return;
    }
    live = run;
    const parse = options.parser();
    let pending = "";
    let lastAcceptedAt = -Infinity;
    const ended = (): void => {
      if (live !== run) return;
      live = undefined;
      if (!started) return;
      if (!run.killed) {
        failed = true;
        emit(options.empty);
      }
      attempt();
    };
    run.proc.on("error", ended);
    run.proc.on("exit", ended);
    run.proc.stdout?.on("data", (chunk) => {
      if (live !== run || run.killed) return;
      pending += chunk.toString();
      const cut = pending.lastIndexOf("\n");
      if (cut < 0) {
        if (pending.length > MAX_PENDING) pending = "";
        return;
      }
      const lines = pending
        .slice(0, cut)
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      pending = pending.slice(cut + 1);
      if (lines.length === 0) return;
      const now = Date.now();
      if (now - lastAcceptedAt < SAME_ROUND_MS) return;
      const sample = parse(lines[0]!, now);
      if (sample === undefined) return;
      lastAcceptedAt = now;
      failed = false;
      emit(sample);
    });
  }

  return {
    start(callback) {
      onSample = callback;
      started = true;
      attempt();
    },
    stop() {
      started = false;
      onSample = undefined;
      clearTimeout(timer);
      timer = undefined;
      if (live && !live.killed) {
        live.killed = true;
        try {
          live.proc.kill();
        } catch {
          // ya estaba muerto
        }
      }
    },
  };
}

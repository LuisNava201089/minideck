import { spawn as nodeSpawn } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { existsSync } from "node:fs";
import { MODIFIERS, countActions, isTypableText, normalizeUrl, resolveKey } from "./buttons.ts";
import type { Action, MediaKey, MultiStep, ObsAction, SimpleAction } from "./buttons.ts";
import type { Keyboard, OpenCommand, Platform } from "./platform/index.ts";
import type { MicOp } from "./platform/mic.ts";

/** Error cuyo `code` es seguro para mandar al cliente (sin rutas ni detalles). */
export class ActionError extends Error {
  code: string;
  /** En una multi: en qué acción se detuvo y de cuántas. */
  step?: number;
  total?: number;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ActionError";
    this.code = code;
  }
}

export interface SpawnedProcess {
  once(event: "spawn", listener: () => void): unknown;
  once(event: "error", listener: (err: Error) => void): unknown;
  unref(): void;
}

export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => SpawnedProcess;

/** Quien ejecuta las acciones de OBS (ObsBridge). Lanza ActionError. */
export interface ObsRunner {
  run(action: ObsAction): Promise<void>;
}

/** Quien ejecuta las acciones del micrófono (MicMonitor). Lanza ActionError. */
export interface MicRunner {
  run(op: MicOp): Promise<void>;
}

export interface ActionDeps {
  keyboard: Keyboard;
  /** Ausente si no hay obs.local.json: las acciones obs responden obs_off. */
  obs?: ObsRunner;
  /** Ausente si ningún botón usa el micrófono. */
  mic?: MicRunner;
  allowShell: boolean;
  platform: Platform;
  spawn?: SpawnFn;
  /** Si existe un archivo local. Solo las pruebas lo cambian. */
  exists?: (path: string) => boolean;
  /** Espera de las multi. Debe rechazar si `signal` se aborta. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface MultiProgress {
  /** Acción en curso (o la última terminada, durante una espera), desde 1. */
  step: number;
  total: number;
  /** Espera que empieza ahora; 0 si empieza una acción. */
  waitMs: number;
}

/** Lo propio de una pulsación concreta. */
export interface RunContext {
  /** Aborta los pasos que faltan de una multi. */
  signal?: AbortSignal;
  onProgress?: (progress: MultiProgress) => void;
  /** Se llama justo antes de cada acción que pide elevación. */
  onElevate?: () => void;
}

const MEDIA_TO_KEY: Readonly<Record<MediaKey, string>> = {
  playpause: "audio_play",
  next: "audio_next",
  prev: "audio_prev",
  volup: "audio_vol_up",
  voldown: "audio_vol_down",
  mute: "audio_mute",
};

const DETACHED: SpawnOptions = { shell: false, detached: true, stdio: "ignore" };

function cancelled(): ActionError {
  return new ActionError("cancelled", "multi cancelada");
}

/** setTimeout que se cancela con la señal. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelled());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(cancelled());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Lanza un proceso suelto y resuelve cuando arrancó (no espera a que termine). */
function launch(
  spawn: SpawnFn,
  command: string,
  args: string[],
  options: SpawnOptions,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let child: SpawnedProcess;
    try {
      child = spawn(command, args, options);
    } catch (err) {
      reject(err as Error);
      return;
    }
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

/** Ejecuta la acción de un botón. Lanza ActionError si no se puede. */
export async function runAction(action: Action, deps: ActionDeps, context: RunContext = {}): Promise<void> {
  if (action.type === "multi") return runMulti(action.steps, deps, context);
  return runSimple(action, deps, context);
}

/** Pasos en orden; se detiene en el primero que falla o si se aborta. */
async function runMulti(steps: MultiStep[], deps: ActionDeps, context: RunContext): Promise<void> {
  const sleep = deps.sleep ?? abortableSleep;
  const total = countActions(steps);
  let done = 0;
  for (const step of steps) {
    const current = "wait" in step ? Math.max(done, 1) : done + 1;
    try {
      if (context.signal?.aborted) throw cancelled();
      context.onProgress?.({ step: current, total, waitMs: "wait" in step ? step.wait : 0 });
      if ("wait" in step) {
        await sleep(step.wait, context.signal);
      } else {
        await runSimple(step, deps, context);
        done++;
      }
    } catch (err) {
      const failure =
        err instanceof ActionError ? err : new ActionError("action_failed", "un paso de la multi falló");
      failure.step = current;
      failure.total = total;
      throw failure;
    }
  }
}

async function runSimple(action: SimpleAction, deps: ActionDeps, context: RunContext): Promise<void> {
  const spawn = deps.spawn ?? (nodeSpawn as SpawnFn);

  /**
   * Abre con el programa asociado del sistema. Siempre con array de argumentos
   * y shell:false: el target nunca pasa por un intérprete de comandos.
   */
  const open = (command: OpenCommand): Promise<void> => {
    // `attached` solo puede quitar el detached, nunca tocar shell ni stdio.
    const attached: SpawnOptions = command.attached ? { detached: false, windowsHide: true } : {};
    // DETACHED va después de las opciones: la plataforma no puede volver a habilitar el shell.
    return launch(spawn, command.command, command.args, { ...command.options, ...DETACHED, ...attached });
  };

  switch (action.type) {
    case "hotkey": {
      const names = action.keys.map(resolveKey);
      if (names.length === 0 || names.some((name) => name === null)) {
        throw new ActionError("bad_action", "hotkey con teclas no permitidas");
      }
      const resolved = names as string[];
      const key = resolved[resolved.length - 1] as string;
      const modifiers = resolved.slice(0, -1);
      if (!modifiers.every((name) => Object.values(MODIFIERS).includes(name))) {
        throw new ActionError("bad_action", "hotkey con modificadores inválidos");
      }
      deps.keyboard.tap(key, modifiers);
      return;
    }
    case "media": {
      if (!Object.hasOwn(MEDIA_TO_KEY, action.key)) {
        throw new ActionError("bad_action", "tecla de media desconocida");
      }
      deps.keyboard.tap(MEDIA_TO_KEY[action.key], []);
      return;
    }
    case "text": {
      // Se vuelve a mirar aquí: nada que no pase el validador (un Enter, por
      // ejemplo) llega nunca al teclado. Se manda tal cual, sin recortar.
      if (!isTypableText(action.text)) throw new ActionError("bad_action", "texto no permitido");
      if (!deps.keyboard.typeText) {
        throw new ActionError("text_unsupported", "escribir texto no está disponible en este sistema");
      }
      deps.keyboard.typeText(action.text);
      return;
    }
    case "url": {
      const url = normalizeUrl(action.url);
      if (url === null) throw new ActionError("bad_action", "url no permitida");
      await open(deps.platform.openCommand(url, true));
      return;
    }
    case "open": {
      if (action.target.length === 0 || action.target.startsWith("-")) {
        throw new ActionError("bad_action", "target no permitido");
      }
      const admin = action.admin === true;
      // Antes de cualquier comprobación: todo intento de elevar queda registrado.
      if (admin) context.onElevate?.();
      // Abrir una ruta que no existe "arranca" igual y el botón diría ok.
      const path = deps.platform.localPath(action.target);
      if (path !== null && !(deps.exists ?? existsSync)(path)) {
        throw new ActionError("not_found", "el programa o archivo no existe");
      }
      if (!admin) {
        await open(deps.platform.openCommand(action.target, false));
        return;
      }
      if (!deps.platform.elevatedCommand) {
        throw new ActionError("admin_unsupported", "abrir como administrador solo existe en Windows");
      }
      await open(deps.platform.elevatedCommand(action.target));
      return;
    }
    case "obs": {
      if (!deps.obs) throw new ActionError("obs_off", "el módulo OBS está apagado (falta obs.local.json)");
      await deps.obs.run(action);
      return;
    }
    case "mic": {
      if (!deps.mic) throw new ActionError("mic_unsupported", "el micrófono no está disponible");
      await deps.mic.run(action.op);
      return;
    }
    case "shell": {
      if (!deps.allowShell) {
        throw new ActionError(
          "shell_disabled",
          "las acciones shell están deshabilitadas (allowShell no es true)",
        );
      }
      // Único camino que usa un shell, y solo con allowShell:true en la config local.
      await launch(spawn, action.cmd, [], { ...DETACHED, shell: true });
      return;
    }
  }
}

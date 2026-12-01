import { spawn as nodeSpawn } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { MODIFIERS, normalizeHttpUrl, resolveKey } from "./buttons.ts";
import type { Action, MediaKey } from "./buttons.ts";
import type { Keyboard } from "./keyboard.ts";

/** Error cuyo `code` es seguro para mandar al cliente (sin rutas ni detalles). */
export class ActionError extends Error {
  code: string;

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

export interface ActionDeps {
  keyboard: Keyboard;
  allowShell: boolean;
  platform?: NodeJS.Platform;
  spawn?: SpawnFn;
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

/**
 * Abre `target` con el programa asociado del sistema. Siempre con array de
 * argumentos y shell:false: el target nunca pasa por un intérprete de comandos.
 */
function openTarget(
  spawn: SpawnFn,
  platform: NodeJS.Platform,
  target: string,
  isUrl: boolean,
): Promise<void> {
  if (platform === "win32") {
    // rundll32 entrega TODO lo que sigue a la coma+función como un único
    // string a ShellExecute. Con windowsVerbatimArguments Node no agrega
    // comillas, así que no hay nada que escapar ni que partir.
    return launch(spawn, "rundll32.exe", ["url.dll,FileProtocolHandler", target], {
      ...DETACHED,
      windowsVerbatimArguments: true,
    });
  }
  if (platform === "darwin") {
    // Sin "/" se interpreta como nombre de app ("Safari"); con "/" es una ruta.
    const args = isUrl || target.includes("/") ? [target] : ["-a", target];
    return launch(spawn, "open", args, DETACHED);
  }
  return launch(spawn, "xdg-open", [target], DETACHED);
}

/** Ejecuta la acción de un botón. Lanza ActionError si no se puede. */
export async function runAction(action: Action, deps: ActionDeps): Promise<void> {
  const platform = deps.platform ?? process.platform;
  const spawn = deps.spawn ?? (nodeSpawn as SpawnFn);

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
    case "url": {
      const url = normalizeHttpUrl(action.url);
      if (url === null) throw new ActionError("bad_action", "url no permitida");
      await openTarget(spawn, platform, url, true);
      return;
    }
    case "open": {
      if (action.target.length === 0 || action.target.startsWith("-")) {
        throw new ActionError("bad_action", "target no permitido");
      }
      await openTarget(spawn, platform, action.target, false);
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

// Diálogo nativo "elegir archivo" para el panel. El navegador no puede
// entregar la ruta real de un archivo, así que el diálogo lo abre el servidor.
import { spawn as nodeSpawn } from "node:child_process";

/** Lo mínimo de un ChildProcess que se usa. Las pruebas usan uno falso. */
export interface PickerProcess {
  stdout: NodeJS.ReadableStream | null;
  once(event: "error", listener: (err: Error) => void): unknown;
  once(event: "close", listener: (code: number | null) => void): unknown;
  kill(): unknown;
}

/** Siempre con array de argumentos y sin shell. */
export type SpawnPicker = (command: string, args: string[]) => PickerProcess;

export const defaultSpawnPicker: SpawnPicker = (command, args) =>
  nodeSpawn(command, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });

/** Si nadie elige nada en este tiempo, se cierra el diálogo. */
export const PICKER_TIMEOUT_MS = 10 * 60_000;
/** Una ruta no necesita más; lo que sobre se descarta. */
const MAX_OUTPUT = 64 * 1024;

/**
 * Corre el diálogo y resuelve con la ruta elegida, o null si se canceló (o
 * salió con error). Solo rechaza si el programa no se pudo lanzar.
 */
export function runPicker(
  spawn: SpawnPicker,
  command: string,
  args: string[],
  timeoutMs = PICKER_TIMEOUT_MS,
): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let child: PickerProcess;
    try {
      child = spawn(command, args);
    } catch (err) {
      reject(err as Error);
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (size >= MAX_OUTPUT) return;
      size += chunk.length;
      chunks.push(chunk);
    });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    timer.unref();
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      // La última línea con algo: lo que imprima el sistema antes no cuenta.
      const lines = Buffer.concat(chunks).toString("utf8").split(/\r?\n/).map((line) => line.trim());
      const path = lines.filter((line) => line.length > 0).pop();
      resolve(code === 0 && path !== undefined && path.length <= 1024 ? path : null);
    });
  });
}

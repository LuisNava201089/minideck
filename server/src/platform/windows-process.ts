// Hora de inicio de un proceso por su PID, según Windows (C8 del plan del
// instalador). Windows reutiliza los PID: un número anotado por MiniDeck puede
// ser hoy otro programa u otro node.exe. Solo se trata como MiniDeck si es
// node.exe y arrancó a la hora que MiniDeck anotó (la comparación la hace
// instance.ts).
//
// Una sola llamada a powershell.exe de System32, sin shell, con el PID ya
// validado como entero: el texto del comando es fijo salvo ese número.
import type { OutputResult } from "./windows-autostart.ts";

export interface WindowsProcessDeps {
  /** Ruta completa de powershell.exe (System32). */
  powershell: string;
  runOutput: (command: string, args: string[]) => OutputResult;
}

/** Mayor PID posible en Windows (DWORD). */
const MAX_PID = 0xffffffff;

/** Imprime "<nombre>|<ms de inicio>" o nada si el PID no existe. Error = salida distinta de 0. */
export function processStartScript(pid: number): string {
  return (
    "$ErrorActionPreference = 'Stop'; " +
    `$p = Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${pid}'; ` +
    "if ($p) { [Console]::Out.Write($p.Name + '|' + ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds()) }"
  );
}

/** "node.exe|1765400000123", exacto y en una sola línea. */
const OUTPUT_RE = /^([^|\r\n]+)\|(\d{1,15})$/;

export function nodeProcessStart(pid: number, deps: WindowsProcessDeps): number | null {
  if (!Number.isInteger(pid) || pid <= 0 || pid > MAX_PID) return null;
  let result: OutputResult;
  try {
    result = deps.runOutput(deps.powershell, ["-NoProfile", "-NonInteractive", "-Command", processStartScript(pid)]);
  } catch {
    return null;
  }
  if (result.error || result.status !== 0) return null;
  const match = OUTPUT_RE.exec(result.stdout.trim());
  if (match === null || match[1]!.toLowerCase() !== "node.exe") return null;
  const startMs = Number(match[2]);
  return Number.isSafeInteger(startMs) ? startMs : null;
}

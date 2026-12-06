// Red (bytes/s de bajada y subida) con UN powershell.exe de larga duración que
// imprime cada 2 s los totales de los adaptadores físicos activos. Script
// fijo: no lleva datos del usuario. No se usan contadores por nombre
// (typeperf, Get-Counter): en Windows están traducidos.
import { LONG_RETRY_MS, createLongProcess } from "./long-process.ts";
import type { LongSpawn, Source } from "./long-process.ts";

export interface NetSample {
  /** Bytes por segundo recibidos / enviados. */
  rx: number | null;
  tx: number | null;
}
export const NO_NET: NetSample = Object.freeze({ rx: null, tx: null });

export type NetSource = Source<NetSample>;

/** Una línea "NET <índice>:<recibidos>:<enviados> ..." cada 2 s. */
export const NET_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "while ($true) {",
  "  $line = 'NET'",
  "  foreach ($a in @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' })) {",
  "    $s = $a | Get-NetAdapterStatistics",
  "    if ($s) { $line += ' ' + $a.ifIndex + ':' + $s.ReceivedBytes + ':' + $s.SentBytes }",
  "  }",
  "  [Console]::Out.WriteLine($line)",
  "  [Console]::Out.Flush()",
  "  Start-Sleep -Seconds 2",
  "}",
].join("\n");

const NET_LINE = /^NET((?: \d{1,9}:\d{1,16}:\d{1,16})*)$/;

/** Totales por adaptador de una línea. null si no es una línea de red. */
export function parseNetLine(line: string): Map<number, { rx: number; tx: number }> | null {
  const match = NET_LINE.exec(line.trim().replace(/ +/g, " "));
  if (!match) return null;
  const adapters = new Map<number, { rx: number; tx: number }>();
  for (const item of match[1]!.split(" ")) {
    if (item === "") continue;
    const [index, rx, tx] = item.split(":").map(Number) as [number, number, number];
    if (!Number.isSafeInteger(rx) || !Number.isSafeInteger(tx)) return null;
    adapters.set(index, { rx, tx });
  }
  return adapters;
}

/**
 * Convierte totales acumulados en bytes por segundo. Solo cuentan los
 * adaptadores presentes en las dos muestras (uno que aparece trae un total
 * que no es una tasa) y cuyo contador no retrocedió. undefined: no pasó tiempo.
 */
export function createNetRates(): (line: string, now: number) => NetSample | undefined {
  let prev: { at: number; adapters: Map<number, { rx: number; tx: number }> } | null = null;
  return (line, now) => {
    const adapters = parseNetLine(line);
    if (adapters === null) {
      prev = null;
      return NO_NET;
    }
    const before = prev;
    if (before && now <= before.at) return undefined;
    prev = { at: now, adapters };
    if (!before) return NO_NET;
    const seconds = (now - before.at) / 1000;
    let rx = 0;
    let tx = 0;
    let counted = 0;
    for (const [index, cur] of adapters) {
      const old = before.adapters.get(index);
      if (!old || cur.rx < old.rx || cur.tx < old.tx) continue;
      rx += cur.rx - old.rx;
      tx += cur.tx - old.tx;
      counted++;
    }
    if (counted === 0) return NO_NET;
    return { rx: Math.round(rx / seconds), tx: Math.round(tx / seconds) };
  };
}

export interface WindowsNetOptions {
  /** Ruta completa de powershell.exe. */
  powershell: string;
  spawn?: LongSpawn;
  retryMs?: number;
}

export function createWindowsNet(options: WindowsNetOptions): NetSource {
  return createLongProcess<NetSample>({
    command: options.powershell,
    args: ["-NoProfile", "-NonInteractive", "-Command", NET_SCRIPT],
    empty: NO_NET,
    parser: () => createNetRates(),
    spawn: options.spawn,
    retryMs: options.retryMs ?? LONG_RETRY_MS,
  });
}

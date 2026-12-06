// GPU, VRAM, consumo y nombre con UN proceso nvidia-smi de larga duración.
// Sin shell, argumentos fijos. Solo Windows lo usa por ahora (createMetrics).
import { LONG_RETRY_MS, createLongProcess } from "./long-process.ts";
import type { LongProcess, LongSpawn, Source } from "./long-process.ts";

export interface GpuSample {
  /** Uso de la GPU, 0–100. */
  gpu: number | null;
  /** Temperatura en °C, 0–150. */
  gpuTemp: number | null;
  /** MiB. */
  vramUsed: number | null;
  vramTotal: number | null;
  /** Consumo en W, 0–2000. */
  gpuPower: number | null;
  /** Nombre de la tarjeta, hasta 64 caracteres. */
  gpuName: string | null;
}

export const NO_GPU: GpuSample = Object.freeze({
  gpu: null,
  gpuTemp: null,
  vramUsed: null,
  vramTotal: null,
  gpuPower: null,
  gpuName: null,
});

// El nombre va al final: si trajera comas, se junta lo que sobre.
export const NVIDIA_SMI_ARGS: readonly string[] = [
  "--query-gpu=utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw,name",
  "--format=csv,noheader,nounits",
  "-l",
  "2",
];

export const GPU_RETRY_MS = LONG_RETRY_MS;
const NAME_MAX = 64;

const NUMBER = /^\d{1,9}(\.\d{1,4})?$/;

function field(text: string | undefined, max: number): number | null {
  const value = text?.trim() ?? "";
  if (!NUMBER.test(value)) return null; // "[N/A]", "", "1e3", "-5", "NaN"...
  const n = Number(value);
  return n <= max ? n : null;
}

function nameOf(text: string): string | null {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, NAME_MAX).trim();
  return clean === "" || clean === "[N/A]" ? null : clean;
}

/** Una línea csv de nvidia-smi. Nunca lanza: lo que no sirve queda null. */
export function parseGpuLine(line: string): GpuSample {
  const parts = line.split(",");
  if (parts.length < 6) return NO_GPU;
  let vramUsed = field(parts[2], 1e9);
  let vramTotal = field(parts[3], 1e9);
  if (vramUsed === null || vramTotal === null || vramTotal <= 0 || vramUsed > vramTotal) {
    vramUsed = null;
    vramTotal = null;
  }
  return {
    gpu: field(parts[0], 100),
    gpuTemp: field(parts[1], 150),
    vramUsed,
    vramTotal,
    gpuPower: field(parts[4], 2000),
    gpuName: nameOf(parts.slice(5).join(",")),
  };
}

export type GpuProcess = LongProcess;
export type GpuSpawn = LongSpawn;
export type GpuSource = Source<GpuSample>;

export interface GpuSourceOptions {
  spawn?: GpuSpawn;
  retryMs?: number;
}

export function createGpuSource(options: GpuSourceOptions = {}): GpuSource {
  return createLongProcess<GpuSample>({
    command: "nvidia-smi",
    args: NVIDIA_SMI_ARGS,
    empty: NO_GPU,
    // Con varias GPU, vale la primera línea de la tanda.
    parser: () => (line) => parseGpuLine(line),
    spawn: options.spawn,
    retryMs: options.retryMs,
  });
}

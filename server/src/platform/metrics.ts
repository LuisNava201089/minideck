// Contrato de las métricas del PC. Cada plataforma entrega un MetricsProvider
// y todo lo que no pueda dar va null o ausente (el iPad muestra "—").
import { statfs } from "node:fs/promises";
import type { GpuSource } from "./gpu.ts";
import type { NetSource } from "./windows-net.ts";

export interface DiskInfo {
  /** "C:" en Windows, "/" en macOS y Linux. */
  name: string;
  /** % usado, 0–100, un decimal. */
  usedPct: number | null;
  /** MiB. */
  total: number | null;
}

export interface MetricsProvider {
  /** GPU, VRAM, temperatura, consumo y nombre. Sin esto, esos campos van null. */
  gpu?: GpuSource | null;
  /** Bytes/s de red. Sin esto, null. */
  net?: NetSource | null;
  /** Discos locales. Sin esto, null. */
  disks?: (() => Promise<DiskInfo[]>) | null;
}

export interface FsStat {
  bsize: number;
  blocks: number;
  bfree: number;
  bavail: number;
}

export const DISK_TIMEOUT_MS = 2000;
const MIB = 1024 * 1024;

export interface FsDisksOptions {
  /** Raíces a mirar (se llama en cada lectura: pueden aparecer y desaparecer). */
  roots: () => string[];
  /** Solo las pruebas lo cambian. */
  statfs?: (path: string) => Promise<FsStat>;
  timeoutMs?: number;
}

const realStatfs = (path: string): Promise<FsStat> => statfs(path);

function diskName(root: string): string {
  return root.length > 1 ? root.replace(/[\\/]+$/, "") : root;
}

const valid = (n: number): boolean => Number.isFinite(n) && n >= 0;

/**
 * Una lectura de statfs por raíz, en paralelo. La que falla o no contesta a tiempo se omite.
 * Una raíz cuyo statfs anterior sigue sin volver (unidad de red colgada) también se omite
 * y no se vuelve a pedir: cada pedido colgado ocupa un hilo de libuv y, apilados, dejarían
 * sin hilos a las demás unidades.
 */
export function createFsDisks(options: FsDisksOptions): () => Promise<DiskInfo[]> {
  const stat = options.statfs ?? realStatfs;
  const timeoutMs = options.timeoutMs ?? DISK_TIMEOUT_MS;
  const pending = new Set<string>();
  const one = async (root: string): Promise<DiskInfo | null> => {
    if (pending.has(root)) return null;
    pending.add(root);
    const reading = (async () => stat(root))();
    void reading.then(
      () => pending.delete(root),
      () => pending.delete(root),
    );
    let timer: NodeJS.Timeout | undefined;
    try {
      const s = await Promise.race([
        reading,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
        }),
      ]);
      if (!valid(s.bsize) || !valid(s.blocks) || !valid(s.bfree) || s.bsize === 0 || s.blocks === 0 || s.bfree > s.blocks) return null;
      const used = ((s.blocks - s.bfree) / s.blocks) * 100;
      return {
        name: diskName(root),
        usedPct: Math.round(Math.min(100, Math.max(0, used)) * 10) / 10,
        total: Math.round((s.bsize * s.blocks) / MIB),
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  return async () => {
    const found = await Promise.all(options.roots().map(one));
    return found.filter((d): d is DiskInfo => d !== null);
  };
}

/** C: a Z: (la A: y la B: son disqueteras que ya no existen). */
export function windowsDriveRoots(): string[] {
  const roots: string[] = [];
  for (let code = "C".charCodeAt(0); code <= "Z".charCodeAt(0); code++) roots.push(String.fromCharCode(code) + ":\\");
  return roots;
}

/** macOS y Linux: solo lo que da el sistema de archivos (el resto, null). */
export function createUnixMetrics(): MetricsProvider {
  return { gpu: null, net: null, disks: createFsDisks({ roots: () => ["/"] }) };
}

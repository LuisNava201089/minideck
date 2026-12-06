// Métricas del PC para el iPad: CPU, RAM, GPU, discos, red y el estado del
// espejo. Solo mide mientras haya alguien suscrito. Memorias y discos en MiB.
// Todo lo que no se pueda medir va null: nunca se inventa un valor.
import { cpus, freemem, totalmem } from "node:os";
import type { CpuInfo } from "node:os";
import type { GpuSample } from "./platform/gpu.ts";
import { NO_GPU } from "./platform/gpu.ts";
import type { DiskInfo, MetricsProvider } from "./platform/metrics.ts";
import type { NetSample } from "./platform/windows-net.ts";
import { NO_NET } from "./platform/windows-net.ts";

export const METRICS_INTERVAL_MS = 2000;
/** Los discos cambian despacio: se releen cada tanto, no en cada mensaje. */
export const DISKS_INTERVAL_MS = 10_000;
const MIB = 1024 * 1024;

export interface CpuTimes {
  idle: number;
  total: number;
}

/** Suma de los tiempos de todos los núcleos (acumulados desde el arranque). */
export function readCpuTimes(list: readonly Pick<CpuInfo, "times">[] = cpus()): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const { times } of list) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

/** CPU % entre dos muestras, un decimal. null si no pasó tiempo o los contadores retrocedieron. */
export function cpuUsage(prev: CpuTimes, curr: CpuTimes): number | null {
  const total = curr.total - prev.total;
  const idle = curr.idle - prev.idle;
  if (!(total > 0)) return null;
  const busy = Math.min(100, Math.max(0, (1 - idle / total) * 100));
  return Math.round(busy * 10) / 10;
}

export interface MetricsSink {
  send(message: Record<string, unknown>): void;
}

/** Estado del espejo de pantalla (ScreenHub.mirrorState). */
export interface MirrorInfo {
  live: boolean;
  fps: number | null;
  encoder: string | null;
}

export interface MetricsHubOptions extends MetricsProvider {
  /** Nombre para mostrar del equipo (el mismo del welcome). Nunca una IP. */
  host?: string | null;
  /** Estado del espejo; sin esto (o si falla), `mirror` va null. */
  mirror?: (() => MirrorInfo | null) | null;
  intervalMs?: number;
  diskEveryMs?: number;
  /** Solo las pruebas lo cambian. */
  cpuTimes?: () => CpuTimes;
  memory?: () => { used: number; total: number };
}

export class MetricsHub {
  private readonly options: MetricsHubOptions;
  private readonly intervalMs: number;
  private readonly diskEveryMs: number;
  private readonly cpuTimes: () => CpuTimes;
  private readonly memory: () => { used: number; total: number };
  private readonly sinks = new Set<MetricsSink>();
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private gpu: GpuSample = NO_GPU;
  private net: NetSample = NO_NET;
  private disks: DiskInfo[] | null = null;
  private lastDisksAt = -Infinity;
  private disksBusy = false;
  /** Cambia en cada arranque y parada: una lectura de discos de una vuelta vieja no se aplica. */
  private epoch = 0;
  private lastCpu: CpuTimes | undefined;

  constructor(options: MetricsHubOptions) {
    this.options = options;
    this.intervalMs = options.intervalMs ?? METRICS_INTERVAL_MS;
    this.diskEveryMs = options.diskEveryMs ?? DISKS_INTERVAL_MS;
    this.cpuTimes = options.cpuTimes ?? (() => readCpuTimes());
    this.memory = options.memory ?? (() => ({ used: totalmem() - freemem(), total: totalmem() }));
  }

  subscribe(sink: MetricsSink): void {
    if (this.stopped || this.sinks.has(sink)) return;
    this.sinks.add(sink);
    if (this.sinks.size > 1) return;
    this.epoch++;
    this.lastCpu = this.cpuTimes();
    this.options.gpu?.start((s) => {
      this.gpu = s;
    });
    this.options.net?.start((s) => {
      this.net = s;
    });
    this.refreshDisks();
    this.timer = setInterval(() => this.tick(), this.intervalMs);
  }

  unsubscribe(sink: MetricsSink): void {
    if (!this.sinks.delete(sink) || this.sinks.size > 0) return;
    this.halt();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.sinks.clear();
    this.halt();
  }

  private halt(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.epoch++;
    this.lastCpu = undefined;
    this.gpu = NO_GPU;
    this.net = NO_NET;
    this.disks = null;
    this.disksBusy = false;
    this.lastDisksAt = -Infinity;
    this.options.gpu?.stop();
    this.options.net?.stop();
  }

  private refreshDisks(): void {
    const read = this.options.disks;
    if (!read || this.disksBusy) return;
    this.lastDisksAt = Date.now();
    this.disksBusy = true;
    const epoch = this.epoch;
    let pending: Promise<DiskInfo[]>;
    try {
      pending = read();
    } catch {
      pending = Promise.reject(new Error("disks"));
    }
    pending.then(
      (list) => {
        if (epoch !== this.epoch) return;
        this.disksBusy = false;
        this.disks = list.length > 0 ? list : null;
      },
      () => {
        if (epoch !== this.epoch) return;
        this.disksBusy = false;
        this.disks = null;
      },
    );
  }

  private mirror(): MirrorInfo | null {
    try {
      return this.options.mirror?.() ?? null;
    } catch {
      return null;
    }
  }

  private tick(): void {
    const now = this.cpuTimes();
    const cpu = this.lastCpu ? cpuUsage(this.lastCpu, now) : null;
    this.lastCpu = now;
    if (Date.now() - this.lastDisksAt >= this.diskEveryMs) this.refreshDisks();
    const ram = this.memory();
    const message = {
      type: "metrics",
      host: this.options.host ?? null,
      cpu,
      ramUsed: Math.round(ram.used / MIB),
      ramTotal: Math.round(ram.total / MIB),
      gpu: this.gpu.gpu,
      gpuTemp: this.gpu.gpuTemp,
      gpuName: this.gpu.gpuName,
      gpuPower: this.gpu.gpuPower,
      vramUsed: this.gpu.vramUsed,
      vramTotal: this.gpu.vramTotal,
      disks: this.disks,
      netRx: this.net.rx,
      netTx: this.net.tx,
      mirror: this.mirror(),
      cpuTemp: null,
      ts: Date.now(),
    };
    for (const sink of [...this.sinks]) {
      try {
        sink.send(message);
      } catch {
        // un socket roto no frena a los demás
      }
    }
  }
}

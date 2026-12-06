// Métricas con dobles: sin nvidia-smi ni lecturas reales del equipo.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MetricsHub, cpuUsage, readCpuTimes } from "../src/metrics.ts";
import type { CpuTimes, MetricsHubOptions } from "../src/metrics.ts";
import { NO_GPU } from "../src/platform/gpu.ts";
import type { GpuSample, GpuSource } from "../src/platform/gpu.ts";
import type { DiskInfo } from "../src/platform/metrics.ts";
import type { NetSample, NetSource } from "../src/platform/windows-net.ts";

afterEach(() => {
  vi.useRealTimers();
});

describe("cálculo de CPU %", () => {
  it("diferencia entre muestras", () => {
    expect(cpuUsage({ idle: 100, total: 200 }, { idle: 150, total: 300 })).toBe(50);
    expect(cpuUsage({ idle: 0, total: 0 }, { idle: 0, total: 100 })).toBe(100);
    expect(cpuUsage({ idle: 0, total: 0 }, { idle: 100, total: 100 })).toBe(0);
  });
  it("sin tiempo transcurrido o contadores que retroceden: null", () => {
    expect(cpuUsage({ idle: 10, total: 20 }, { idle: 10, total: 20 })).toBeNull();
    expect(cpuUsage({ idle: 10, total: 20 }, { idle: 5, total: 10 })).toBeNull();
  });
  it("el tiempo ocioso no puede salirse de 0–100", () => {
    expect(cpuUsage({ idle: 0, total: 0 }, { idle: 150, total: 100 })).toBe(0);
    expect(cpuUsage({ idle: 100, total: 100 }, { idle: 0, total: 200 })).toBe(100);
  });
  it("redondea a un decimal", () => {
    expect(cpuUsage({ idle: 0, total: 0 }, { idle: 1, total: 3 })).toBe(66.7);
  });
  it("readCpuTimes suma todos los núcleos", () => {
    const cpus = [
      { times: { user: 10, nice: 1, sys: 5, idle: 20, irq: 2 } },
      { times: { user: 30, nice: 0, sys: 5, idle: 40, irq: 0 } },
    ];
    expect(readCpuTimes(cpus as never)).toEqual({ idle: 60, total: 113 });
  });
});

class FakeGpu implements GpuSource {
  starts = 0;
  stops = 0;
  running = false;
  on: ((s: GpuSample) => void) | undefined;
  start(onSample: (s: GpuSample) => void): void {
    this.starts++;
    this.running = true;
    this.on = onSample;
  }
  stop(): void {
    this.stops++;
    this.running = false;
  }
}

class FakeNet implements NetSource {
  starts = 0;
  stops = 0;
  running = false;
  on: ((s: NetSample) => void) | undefined;
  start(onSample: (s: NetSample) => void): void {
    this.starts++;
    this.running = true;
    this.on = onSample;
  }
  stop(): void {
    this.stops++;
    this.running = false;
  }
}

const G = (over: Partial<GpuSample> = {}): GpuSample => ({ ...NO_GPU, ...over });

function sink() {
  const got: Record<string, unknown>[] = [];
  return { got, send: (m: Record<string, unknown>) => void got.push(m) };
}

function setup(cpu: CpuTimes[] = [], extra: Partial<MetricsHubOptions> = {}) {
  const gpu = new FakeGpu();
  const net = new FakeNet();
  let n = 0;
  const hub = new MetricsHub({
    gpu,
    net,
    host: "equipo-de-prueba",
    cpuTimes: () => cpu[Math.min(n++, cpu.length - 1)] ?? { idle: 0, total: 0 },
    memory: () => ({ used: 4 * 1024 ** 3, total: 16 * 1024 ** 3 }),
    ...extra,
  });
  return { gpu, net, hub };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("MetricsHub", () => {
  it("sin suscriptores no mide ni lanza nada", () => {
    vi.useFakeTimers();
    const { gpu, net, hub } = setup();
    vi.advanceTimersByTime(10_000);
    expect(gpu.starts).toBe(0);
    expect(net.starts).toBe(0);
    hub.stop();
  });

  it("el primer suscriptor arranca GPU y red; el último los detiene", () => {
    vi.useFakeTimers();
    const { gpu, net, hub } = setup();
    const a = sink();
    const b = sink();
    hub.subscribe(a);
    expect(gpu.running && net.running).toBe(true);
    hub.subscribe(b);
    expect(gpu.starts).toBe(1);
    expect(net.starts).toBe(1);
    hub.unsubscribe(a);
    expect(gpu.running && net.running).toBe(true);
    hub.unsubscribe(b);
    expect(gpu.running || net.running).toBe(false);
    expect(gpu.stops).toBe(1);
    expect(net.stops).toBe(1);
  });

  it("suscribir dos veces el mismo sink cuenta uno; desuscribir uno ajeno no hace nada", () => {
    vi.useFakeTimers();
    const { gpu, hub } = setup();
    const a = sink();
    hub.subscribe(a);
    hub.subscribe(a);
    hub.unsubscribe(sink());
    expect(gpu.running).toBe(true);
    hub.unsubscribe(a);
    expect(gpu.running).toBe(false);
    hub.unsubscribe(a);
    expect(gpu.stops).toBe(1);
  });

  it("manda el mensaje completo cada 2 s solo a los suscritos", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const disks: DiskInfo[] = [{ name: "C:", usedPct: 70, total: 3906 }];
    const { gpu, net, hub } = setup(
      [
        { idle: 0, total: 0 },
        { idle: 50, total: 100 },
      ],
      { disks: async () => disks, mirror: () => ({ live: true, fps: 29.5, encoder: "h264" }) },
    );
    const a = sink();
    const other = sink();
    hub.subscribe(a);
    await flush();
    gpu.on?.(G({ gpu: 30, gpuTemp: 55, vramUsed: 1000, vramTotal: 8000, gpuPower: 120.5, gpuName: "RTX" }));
    net.on?.({ rx: 1000, tx: 500 });
    vi.advanceTimersByTime(1999);
    expect(a.got).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(a.got).toEqual([
      {
        type: "metrics",
        host: "equipo-de-prueba",
        cpu: 50,
        ramUsed: 4096,
        ramTotal: 16384,
        gpu: 30,
        gpuTemp: 55,
        gpuName: "RTX",
        gpuPower: 120.5,
        vramUsed: 1000,
        vramTotal: 8000,
        disks: [{ name: "C:", usedPct: 70, total: 3906 }],
        netRx: 1000,
        netTx: 500,
        mirror: { live: true, fps: 29.5, encoder: "h264" },
        cpuTemp: null,
        ts: 1_700_000_002_000,
      },
    ]);
    expect(other.got).toEqual([]);
    vi.advanceTimersByTime(2000);
    expect(a.got).toHaveLength(2);
  });

  it("sin proveedores todo lo opcional va null (el iPad muestra —)", () => {
    vi.useFakeTimers();
    const hub = new MetricsHub({ cpuTimes: () => ({ idle: 1, total: 2 }), memory: () => ({ used: 1, total: 2 }) });
    const a = sink();
    hub.subscribe(a);
    vi.advanceTimersByTime(2000);
    expect(a.got[0]).toMatchObject({
      host: null,
      gpu: null,
      gpuTemp: null,
      gpuName: null,
      gpuPower: null,
      vramUsed: null,
      vramTotal: null,
      disks: null,
      netRx: null,
      netTx: null,
      mirror: null,
      cpuTemp: null,
    });
    hub.stop();
  });

  it("sin muestra de GPU ni de red, esos campos van null", () => {
    vi.useFakeTimers();
    const { hub } = setup([{ idle: 0, total: 0 }, { idle: 1, total: 2 }]);
    const a = sink();
    hub.subscribe(a);
    vi.advanceTimersByTime(2000);
    expect(a.got[0]).toMatchObject({ gpu: null, gpuTemp: null, gpuName: null, gpuPower: null, vramUsed: null, vramTotal: null, netRx: null, netTx: null, cpuTemp: null });
  });

  it("si la GPU o la red mueren (muestra null), el siguiente mensaje lleva null", () => {
    vi.useFakeTimers();
    const { gpu, net, hub } = setup([{ idle: 0, total: 0 }, { idle: 1, total: 2 }]);
    const a = sink();
    hub.subscribe(a);
    gpu.on?.(G({ gpu: 30, gpuName: "RTX", vramUsed: 1, vramTotal: 2 }));
    net.on?.({ rx: 5, tx: 6 });
    gpu.on?.(NO_GPU);
    net.on?.({ rx: null, tx: null });
    vi.advanceTimersByTime(2000);
    expect(a.got[0]).toMatchObject({ gpu: null, gpuName: null, vramTotal: null, netRx: null, netTx: null });
  });

  it("al quedar sin suscriptores se acaban los mensajes y las muestras viejas no sobreviven", () => {
    vi.useFakeTimers();
    const { gpu, net, hub } = setup([{ idle: 0, total: 0 }, { idle: 1, total: 2 }]);
    const a = sink();
    hub.subscribe(a);
    gpu.on?.(G({ gpu: 30, gpuName: "RTX", vramUsed: 1, vramTotal: 2 }));
    net.on?.({ rx: 5, tx: 6 });
    hub.unsubscribe(a);
    vi.advanceTimersByTime(10_000);
    expect(a.got).toEqual([]);
    const b = sink();
    hub.subscribe(b);
    vi.advanceTimersByTime(2000);
    expect(b.got[0]).toMatchObject({ gpu: null, gpuName: null, netRx: null });
  });

  it("un sink que lanza no frena a los demás", () => {
    vi.useFakeTimers();
    const { hub } = setup([{ idle: 0, total: 0 }, { idle: 1, total: 2 }]);
    const bad = {
      send: () => {
        throw new Error("socket muerto");
      },
    };
    const good = sink();
    hub.subscribe(bad);
    hub.subscribe(good);
    vi.advanceTimersByTime(2000);
    expect(good.got).toHaveLength(1);
  });

  it("stop() detiene todo y es idempotente; después no arranca de nuevo", () => {
    vi.useFakeTimers();
    const { gpu, net, hub } = setup();
    const a = sink();
    hub.subscribe(a);
    hub.stop();
    hub.stop();
    expect(gpu.running || net.running).toBe(false);
    expect(gpu.stops).toBe(1);
    expect(net.stops).toBe(1);
    hub.subscribe(sink());
    expect(gpu.starts).toBe(1);
    vi.advanceTimersByTime(10_000);
    expect(a.got).toEqual([]);
  });

  it("sin dobles usa las lecturas reales del sistema (RAM coherente, CPU medible)", () => {
    vi.useFakeTimers();
    const hub = new MetricsHub({});
    const a = sink();
    hub.subscribe(a);
    vi.advanceTimersByTime(2000);
    const m = a.got[0] as { ramUsed: number; ramTotal: number; cpu: number | null };
    expect(m.ramTotal).toBeGreaterThan(0);
    expect(m.ramUsed).toBeGreaterThan(0);
    expect(m.ramUsed).toBeLessThanOrEqual(m.ramTotal);
    hub.stop();
  });

  it("un cpuUsage inválido (null) va como cpu null", () => {
    vi.useFakeTimers();
    const { hub } = setup([{ idle: 5, total: 5 }]);
    const a = sink();
    hub.subscribe(a);
    vi.advanceTimersByTime(2000);
    expect(a.got[0]).toMatchObject({ cpu: null });
  });

  describe("discos", () => {
    it("se leen al suscribirse y se refrescan cada 10 s, no en cada mensaje", async () => {
      vi.useFakeTimers();
      let calls = 0;
      const { hub } = setup([{ idle: 0, total: 0 }, { idle: 1, total: 2 }], {
        disks: async () => {
          calls++;
          return [{ name: "C:", usedPct: calls, total: 1 }];
        },
      });
      const a = sink();
      hub.subscribe(a);
      await flush();
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(8000);
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(calls).toBe(2);
      await vi.advanceTimersByTimeAsync(2000);
      expect(a.got.at(-1)).toMatchObject({ disks: [{ name: "C:", usedPct: 2, total: 1 }] });
    });

    it("si la lectura falla o devuelve lista vacía, disks es null y no hay crash", async () => {
      vi.useFakeTimers();
      for (const disks of [async () => Promise.reject(new Error("x")), async () => [] as DiskInfo[], () => {
        throw new Error("síncrono");
      }]) {
        const { hub } = setup([{ idle: 0, total: 0 }, { idle: 1, total: 2 }], { disks: disks as () => Promise<DiskInfo[]> });
        const a = sink();
        hub.subscribe(a);
        await vi.advanceTimersByTimeAsync(2000);
        expect(a.got[0]).toMatchObject({ disks: null });
        hub.stop();
      }
    });

    it("no se piden dos lecturas a la vez", async () => {
      vi.useFakeTimers();
      let calls = 0;
      const { hub } = setup([{ idle: 0, total: 0 }, { idle: 1, total: 2 }], {
        disks: () => {
          calls++;
          return new Promise<DiskInfo[]>(() => {});
        },
      });
      hub.subscribe(sink());
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(1);
    });

    it("una lectura que termina después de quedar sin suscriptores no se aplica", async () => {
      vi.useFakeTimers();
      let release: (d: DiskInfo[]) => void = () => {};
      let first = true;
      const { hub } = setup([{ idle: 0, total: 0 }, { idle: 1, total: 2 }], {
        disks: () => {
          if (first) {
            first = false;
            return new Promise<DiskInfo[]>((r) => (release = r));
          }
          return new Promise<DiskInfo[]>(() => {});
        },
      });
      const a = sink();
      hub.subscribe(a);
      hub.unsubscribe(a);
      release([{ name: "VIEJO:", usedPct: 1, total: 1 }]);
      await flush();
      const b = sink();
      hub.subscribe(b);
      await vi.advanceTimersByTimeAsync(2000);
      expect(b.got[0]).toMatchObject({ disks: null });
    });
  });

  describe("espejo", () => {
    it("si leer el estado lanza, mirror es null y el mensaje sale igual", () => {
      vi.useFakeTimers();
      const { hub } = setup([{ idle: 0, total: 0 }, { idle: 1, total: 2 }], {
        mirror: () => {
          throw new Error("x");
        },
      });
      const a = sink();
      hub.subscribe(a);
      vi.advanceTimersByTime(2000);
      expect(a.got[0]).toMatchObject({ type: "metrics", mirror: null });
    });
  });
});

// nvidia-smi simulado: ninguna prueba lanza el programa real.
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GPU_RETRY_MS, NO_GPU, NVIDIA_SMI_ARGS, createGpuSource, parseGpuLine } from "../src/platform/gpu.ts";
import type { GpuProcess, GpuSample } from "../src/platform/gpu.ts";
import { realLongSpawn } from "../src/platform/long-process.ts";
import { takeProcessAttempts } from "./setup/proceso-real.ts";

afterEach(() => {
  vi.useRealTimers();
});

describe("parseGpuLine", () => {
  const G = "NVIDIA GeForce RTX 4070";
  it("una línea normal (uso, temperatura, VRAM usada y total, consumo, nombre)", () => {
    expect(parseGpuLine("37, 61, 2048, 8192, 120.5, " + G)).toEqual({
      gpu: 37,
      gpuTemp: 61,
      vramUsed: 2048,
      vramTotal: 8192,
      gpuPower: 120.5,
      gpuName: G,
    });
  });
  it("tolera \r y espacios", () => {
    expect(parseGpuLine("  5 ,40,100 ,200, 33 ,  " + G + " \r")).toEqual({
      gpu: 5,
      gpuTemp: 40,
      vramUsed: 100,
      vramTotal: 200,
      gpuPower: 33,
      gpuName: G,
    });
  });
  it("[N/A] en un campo lo deja null y el resto vale", () => {
    expect(parseGpuLine("[N/A], 55, 100, 200, 10, X")).toMatchObject({ gpu: null, gpuTemp: 55, vramUsed: 100, gpuPower: 10, gpuName: "X" });
    expect(parseGpuLine("10, [N/A], 100, 200, 10, X")).toMatchObject({ gpu: 10, gpuTemp: null, vramTotal: 200 });
    expect(parseGpuLine("10, 50, 100, 200, [N/A], X")).toMatchObject({ gpu: 10, gpuPower: null, gpuName: "X" });
    expect(parseGpuLine("10, 50, 100, 200, 10, [N/A]")).toMatchObject({ gpu: 10, gpuPower: 10, gpuName: null });
  });
  it("[N/A] en la memoria deja null los dos campos de VRAM", () => {
    expect(parseGpuLine("10, 50, [N/A], 200, 10, X")).toMatchObject({ gpu: 10, vramUsed: null, vramTotal: null });
    expect(parseGpuLine("10, 50, 100, [N/A], 10, X")).toMatchObject({ gpu: 10, vramUsed: null, vramTotal: null });
  });
  it("línea vacía o basura: todo null, sin lanzar", () => {
    for (const line of ["", "   ", "hola", "NVIDIA-SMI has failed because it couldn't communicate", "1,2,3", "1,2,3,4", "1,2,3,4,5", ",,,,,"]) {
      expect(parseGpuLine(line), JSON.stringify(line)).toEqual(NO_GPU);
    }
  });
  it("valores no numéricos o raros → null", () => {
    for (const bad of ["abc", "1e3", "0x10", "Infinity", "NaN", "-5", ""]) {
      expect(parseGpuLine(bad + ", 50, 100, 200, 10, X").gpu, bad).toBeNull();
      expect(parseGpuLine("10, 50, 100, 200, " + bad + ", X").gpuPower, bad).toBeNull();
    }
  });
  it("fuera de rango → null", () => {
    expect(parseGpuLine("101, 50, 100, 200, 10, X").gpu).toBeNull();
    expect(parseGpuLine("100, 50, 100, 200, 10, X").gpu).toBe(100);
    expect(parseGpuLine("0, 50, 100, 200, 10, X").gpu).toBe(0);
    expect(parseGpuLine("10, 151, 100, 200, 10, X").gpuTemp).toBeNull();
    expect(parseGpuLine("10, 150, 100, 200, 10, X").gpuTemp).toBe(150);
    expect(parseGpuLine("10, -1, 100, 200, 10, X").gpuTemp).toBeNull();
    expect(parseGpuLine("10, 50, 100, 200, 2001, X").gpuPower).toBeNull();
    expect(parseGpuLine("10, 50, 100, 200, 2000, X").gpuPower).toBe(2000);
  });
  it("VRAM usada mayor que la total, o total 0: los dos null", () => {
    expect(parseGpuLine("10, 50, 300, 200, 10, X")).toMatchObject({ vramUsed: null, vramTotal: null, gpu: 10 });
    expect(parseGpuLine("10, 50, 0, 0, 10, X")).toMatchObject({ vramUsed: null, vramTotal: null });
    expect(parseGpuLine("10, 50, 200, 200, 10, X").vramUsed).toBe(200);
  });
  it("hasta 4 decimales; con 5 no es un número válido", () => {
    expect(parseGpuLine("12.3456, 50, 100, 200, 10, X").gpu).toBe(12.3456);
    expect(parseGpuLine("12.34567, 50, 100, 200, 10, X").gpu).toBeNull();
  });
  it("el nombre se recorta a 64 y no queda con un espacio al final", () => {
    expect(parseGpuLine("1, 2, 3, 4, 5, " + "n".repeat(63) + " resto").gpuName).toBe("n".repeat(63));
  });
  it("decimales válidos se aceptan", () => {
    expect(parseGpuLine("12.5, 50, 100, 200, 10, X").gpu).toBe(12.5);
  });
  it("el nombre con comas se conserva entero; sin caracteres de control; recortado a 64", () => {
    expect(parseGpuLine("1, 2, 3, 4, 5, Tarjeta, Edición Especial").gpuName).toBe("Tarjeta, Edición Especial");
    expect(parseGpuLine("1, 2, 3, 4, 5, Mala\u0007Tarjeta\u001b[31m").gpuName).toBe("MalaTarjeta[31m");
    expect(parseGpuLine("1, 2, 3, 4, 5, " + "n".repeat(200)).gpuName).toHaveLength(64);
  });
});

class FakeProc extends EventEmitter {
  stdout = new EventEmitter();
  killed = false;
  kill(): boolean {
    this.killed = true;
    queueMicrotask(() => this.emit("exit", null));
    return true;
  }
  say(text: string): void {
    this.stdout.emit("data", Buffer.from(text));
  }
}

function fakeSpawn(options: { failWith?: Error } = {}) {
  const procs: FakeProc[] = [];
  const calls: { command: string; args: string[] }[] = [];
  const spawn = (command: string, args: string[]): GpuProcess => {
    calls.push({ command, args });
    const proc = new FakeProc();
    procs.push(proc);
    if (options.failWith) queueMicrotask(() => proc.emit("error", options.failWith));
    return proc as unknown as GpuProcess;
  };
  return { spawn, procs, calls };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("createGpuSource", () => {
  it("lanza nvidia-smi con argumentos fijos y sin shell", () => {
    const f = fakeSpawn();
    createGpuSource({ spawn: f.spawn }).start(() => {});
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.command).toBe("nvidia-smi");
    expect(f.calls[0]!.args).toEqual([
      "--query-gpu=utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw,name",
      "--format=csv,noheader,nounits",
      "-l",
      "2",
    ]);
    expect(NVIDIA_SMI_ARGS).toEqual(f.calls[0]!.args);
  });

  it("entrega la muestra de la línea, aunque llegue partida en trozos", () => {
    const f = fakeSpawn();
    const got: GpuSample[] = [];
    createGpuSource({ spawn: f.spawn }).start((s) => got.push(s));
    f.procs[0]!.say("37, 61, 20");
    expect(got).toHaveLength(0);
    f.procs[0]!.say("48, 8192, 99, RTX\n");
    expect(got).toEqual([{ gpu: 37, gpuTemp: 61, vramUsed: 2048, vramTotal: 8192, gpuPower: 99, gpuName: "RTX" }]);
  });

  it("varias GPU en una tanda: usa la primera", () => {
    const f = fakeSpawn();
    const got: GpuSample[] = [];
    createGpuSource({ spawn: f.spawn }).start((s) => got.push(s));
    f.procs[0]!.say("10, 40, 100, 1000, 50, A\n90, 80, 900, 1000, 60, B\n");
    expect(got).toEqual([{ gpu: 10, gpuTemp: 40, vramUsed: 100, vramTotal: 1000, gpuPower: 50, gpuName: "A" }]);
  });

  it("líneas vacías y basura entre tandas no rompen", () => {
    const f = fakeSpawn();
    const got: GpuSample[] = [];
    createGpuSource({ spawn: f.spawn }).start((s) => got.push(s));
    f.procs[0]!.say("\n\n");
    expect(got).toEqual([]);
    f.procs[0]!.say("basura rara\n");
    expect(got).toEqual([NO_GPU]);
  });

  it("la vuelta siguiente (2 s después) sí se entrega; la tanda pegada de otra GPU no", async () => {
    vi.useFakeTimers();
    const f = fakeSpawn();
    const got: GpuSample[] = [];
    createGpuSource({ spawn: f.spawn }).start((s) => got.push(s));
    f.procs[0]!.say("10, 40, 100, 1000, 5, A\n");
    f.procs[0]!.say("90, 80, 900, 1000, 5, B\n");
    await vi.advanceTimersByTimeAsync(2000);
    f.procs[0]!.say("20, 41, 110, 1000, 5, A\n");
    expect(got.map((g) => g.gpu)).toEqual([10, 20]);
  });

  it("basura enorme sin salto de línea no crece sin límite ni rompe lo siguiente", async () => {
    vi.useFakeTimers();
    const f = fakeSpawn();
    const got: GpuSample[] = [];
    createGpuSource({ spawn: f.spawn }).start((s) => got.push(s));
    for (let i = 0; i < 100; i++) f.procs[0]!.say("x".repeat(1000));
    f.procs[0]!.say("\n");
    await vi.advanceTimersByTimeAsync(2000);
    f.procs[0]!.say("7, 8, 9, 10, 11, N\n");
    expect(got.at(-1)).toEqual({ gpu: 7, gpuTemp: 8, vramUsed: 9, vramTotal: 10, gpuPower: 11, gpuName: "N" });
  });

  it("detener mata el proceso y deja de entregar", async () => {
    const f = fakeSpawn();
    const got: GpuSample[] = [];
    const src = createGpuSource({ spawn: f.spawn });
    src.start((s) => got.push(s));
    src.stop();
    expect(f.procs[0]!.killed).toBe(true);
    f.procs[0]!.say("1, 2, 3, 4, 5, N\n");
    await flush();
    expect(got).toEqual([]);
  });

  it("nvidia-smi ausente: muestra null y no reintenta antes de 60 s", async () => {
    vi.useFakeTimers();
    const f = fakeSpawn({ failWith: Object.assign(new Error("spawn nvidia-smi ENOENT"), { code: "ENOENT" }) });
    const got: GpuSample[] = [];
    createGpuSource({ spawn: f.spawn }).start((s) => got.push(s));
    await flush();
    expect(got).toEqual([NO_GPU]);
    expect(f.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(GPU_RETRY_MS - 1);
    expect(f.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(GPU_RETRY_MS);
    expect(f.calls).toHaveLength(3);
  });

  it("si el proceso muere: null y reintento a los 60 s, nunca dos a la vez", async () => {
    vi.useFakeTimers();
    const f = fakeSpawn();
    const got: GpuSample[] = [];
    createGpuSource({ spawn: f.spawn }).start((s) => got.push(s));
    f.procs[0]!.say("1, 2, 3, 4, 5, N\n");
    f.procs[0]!.emit("exit", 1);
    expect(got.at(-1)).toEqual(NO_GPU);
    expect(f.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(GPU_RETRY_MS);
    expect(f.calls).toHaveLength(2);
  });

  it("detener durante la espera cancela el reintento", async () => {
    vi.useFakeTimers();
    const f = fakeSpawn({ failWith: new Error("x") });
    const src = createGpuSource({ spawn: f.spawn });
    src.start(() => {});
    await flush();
    src.stop();
    await vi.advanceTimersByTimeAsync(GPU_RETRY_MS * 3);
    expect(f.calls).toHaveLength(1);
  });

  it("parar y arrancar rápido con nvidia-smi caído no salta la espera de 60 s", async () => {
    vi.useFakeTimers();
    const f = fakeSpawn({ failWith: new Error("x") });
    const src = createGpuSource({ spawn: f.spawn });
    src.start(() => {});
    await flush();
    src.stop();
    src.start(() => {});
    await flush();
    expect(f.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(GPU_RETRY_MS);
    expect(f.calls).toHaveLength(2);
  });

  it("parar y arrancar mientras el viejo aún no murió: no hay dos procesos", async () => {
    const f = fakeSpawn();
    const proc0Kill = FakeProc.prototype.kill;
    // El proceso tarda en morir: kill no emite exit todavía.
    FakeProc.prototype.kill = function (this: FakeProc): boolean {
      this.killed = true;
      return true;
    };
    try {
      const src = createGpuSource({ spawn: f.spawn });
      src.start(() => {});
      src.stop();
      src.start(() => {});
      expect(f.calls).toHaveLength(1);
      f.procs[0]!.emit("exit", null);
      expect(f.calls).toHaveLength(2);
    } finally {
      FakeProc.prototype.kill = proc0Kill;
    }
  });

  it("error y exit del mismo proceso cuentan una sola caída: una muestra null y un solo reintento", async () => {
    vi.useFakeTimers();
    const f = fakeSpawn();
    const got: GpuSample[] = [];
    createGpuSource({ spawn: f.spawn }).start((s) => got.push(s));
    f.procs[0]!.emit("error", new Error("x"));
    f.procs[0]!.emit("exit", 1);
    expect(got).toEqual([NO_GPU]);
    await vi.advanceTimersByTimeAsync(GPU_RETRY_MS);
    expect(f.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(GPU_RETRY_MS - 1);
    expect(f.calls).toHaveLength(2);
  });

  it("dos tandas separadas exactamente 1 s son dos vueltas distintas", async () => {
    vi.useFakeTimers();
    const f = fakeSpawn();
    const got: GpuSample[] = [];
    createGpuSource({ spawn: f.spawn }).start((s) => got.push(s));
    f.procs[0]!.say("1, 2, 3, 4, 5, A" + String.fromCharCode(10));
    await vi.advanceTimersByTimeAsync(1000);
    f.procs[0]!.say("9, 2, 3, 4, 5, A" + String.fromCharCode(10));
    expect(got.map((g) => g.gpu)).toEqual([1, 9]);
  });

  it("tras un arranque que funcionó, parar y arrancar no espera los 60 s", async () => {
    vi.useFakeTimers();
    const calls: number[] = [];
    let n = 0;
    const procs: FakeProc[] = [];
    const spawn = (): GpuProcess => {
      const p = new FakeProc();
      procs.push(p);
      calls.push(n++);
      if (n === 1) queueMicrotask(() => p.emit("error", new Error("x")));
      return p as unknown as GpuProcess;
    };
    const src = createGpuSource({ spawn });
    src.start(() => {});
    await vi.advanceTimersByTimeAsync(GPU_RETRY_MS);
    expect(calls).toHaveLength(2);
    procs[1]!.say("1, 2, 3, 4, 5, A" + String.fromCharCode(10));
    src.stop();
    await flush();
    src.start(() => {});
    expect(calls).toHaveLength(3);
  });

  it("el spawn real lanza node:child_process sin shell (la guarda de pruebas lo bloquea)", () => {
    expect(() => realLongSpawn("nvidia-smi", ["-l", "2"])).toThrow(/prueba bloqueada/);
    expect(takeProcessAttempts()).toHaveLength(1);
  });

  it("start dos veces seguidas no lanza dos procesos", () => {
    const f = fakeSpawn();
    const src = createGpuSource({ spawn: f.spawn });
    src.start(() => {});
    src.start(() => {});
    expect(f.calls).toHaveLength(1);
  });

  it("un spawn que lanza una excepción cuenta como fallo, sin crash", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const got: GpuSample[] = [];
    createGpuSource({
      spawn: () => {
        calls++;
        throw new Error("boom");
      },
    }).start((s) => got.push(s));
    expect(got).toEqual([NO_GPU]);
    await vi.advanceTimersByTimeAsync(GPU_RETRY_MS);
    expect(calls).toBe(2);
  });
});

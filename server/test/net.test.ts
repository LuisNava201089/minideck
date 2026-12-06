// Red por PowerShell simulado: ninguna prueba lanza powershell real.
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GPU_RETRY_MS } from "../src/platform/gpu.ts";
import type { GpuProcess } from "../src/platform/gpu.ts";
import { NET_SCRIPT, NO_NET, createNetRates, createWindowsNet, parseNetLine } from "../src/platform/windows-net.ts";
import type { NetSample } from "../src/platform/windows-net.ts";

afterEach(() => {
  vi.useRealTimers();
});

describe("parseNetLine", () => {
  it("adaptadores con índice, bytes recibidos y enviados", () => {
    expect(parseNetLine("NET 12:100:200 15:300:400")).toEqual(
      new Map([
        [12, { rx: 100, tx: 200 }],
        [15, { rx: 300, tx: 400 }],
      ]),
    );
  });
  it("sin adaptadores activos es válido y vacío", () => {
    expect(parseNetLine("NET")).toEqual(new Map());
    expect(parseNetLine("NET   ")).toEqual(new Map());
  });
  it("tolera \\r y espacios alrededor", () => {
    expect(parseNetLine("  NET 1:2:3\r")).toEqual(new Map([[1, { rx: 2, tx: 3 }]]));
  });
  it("varios espacios entre adaptadores se toleran", () => {
    expect(parseNetLine("NET  1:2:3   4:5:6")).toEqual(new Map([[1, { rx: 2, tx: 3 }], [4, { rx: 5, tx: 6 }]]));
  });
  it("un total mayor que 2^53 (no entero seguro) invalida la línea, en recibidos o en enviados", () => {
    expect(parseNetLine("NET 1:9999999999999999:1")).toBeNull();
    expect(parseNetLine("NET 1:1:9999999999999999")).toBeNull();
  });
  it("basura o vacío: null, sin lanzar", () => {
    for (const line of ["", " ", "hola", "NET x", "NET 1:2", "NET 1:2:3:4", "NET -1:2:3", "NET 1:-2:3", "NET 1:2:3 basura", "NET 1.5:2:3", "NET1:2:3", "net 1:2:3", "NET 1:2:99999999999999999999"]) {
      expect(parseNetLine(line), JSON.stringify(line)).toBeNull();
    }
  });
});

describe("createNetRates", () => {
  it("la primera línea solo fija la base; la segunda da bytes por segundo", () => {
    const rates = createNetRates();
    expect(rates("NET 1:1000:5000", 0)).toEqual(NO_NET);
    expect(rates("NET 1:3000:6000", 2000)).toEqual({ rx: 1000, tx: 500 });
  });
  it("suma todos los adaptadores y redondea", () => {
    const rates = createNetRates();
    rates("NET 1:0:0 2:0:0", 0);
    expect(rates("NET 1:1001:0 2:1000:1", 2000)).toEqual({ rx: 1001, tx: 1 });
  });
  it("un adaptador que aparece no cuenta hasta la vuelta siguiente (su total no es una tasa)", () => {
    const rates = createNetRates();
    rates("NET 1:0:0", 0);
    expect(rates("NET 1:2000:0 7:900000000:900000000", 2000)).toEqual({ rx: 1000, tx: 0 });
    expect(rates("NET 1:4000:0 7:900002000:900000000", 4000)).toEqual({ rx: 2000, tx: 0 });
  });
  it("un adaptador que desaparece no genera tasa negativa", () => {
    const rates = createNetRates();
    rates("NET 1:1000:0 2:5000:0", 0);
    expect(rates("NET 1:3000:0", 2000)).toEqual({ rx: 1000, tx: 0 });
  });
  it("si no queda ningún adaptador en común, null", () => {
    const rates = createNetRates();
    rates("NET 1:1000:0", 0);
    expect(rates("NET 2:3000:0", 2000)).toEqual(NO_NET);
    expect(rates("NET", 4000)).toEqual(NO_NET);
  });
  it("un adaptador sin tráfico (contadores iguales) cuenta como 0 B/s, no como sin datos", () => {
    const rates = createNetRates();
    rates("NET 1:500:500", 0);
    expect(rates("NET 1:500:500", 2000)).toEqual({ rx: 0, tx: 0 });
  });
  it("retroceder solo el contador de recibidos o solo el de enviados también descarta al adaptador", () => {
    const a = createNetRates();
    a("NET 1:5000:0", 0);
    expect(a("NET 1:100:2000", 2000)).toEqual(NO_NET);
    const b = createNetRates();
    b("NET 1:0:5000", 0);
    expect(b("NET 1:2000:100", 2000)).toEqual(NO_NET);
  });
  it("un contador que retrocede (adaptador reiniciado) se ignora, no da negativos", () => {
    const rates = createNetRates();
    rates("NET 1:5000:5000 2:0:0", 0);
    expect(rates("NET 1:100:100 2:2000:0", 2000)).toEqual({ rx: 1000, tx: 0 });
  });
  it("basura devuelve null y obliga a fijar la base de nuevo", () => {
    const rates = createNetRates();
    rates("NET 1:0:0", 0);
    expect(rates("basura", 2000)).toEqual(NO_NET);
    expect(rates("NET 1:9999999:0", 4000)).toEqual(NO_NET);
    expect(rates("NET 1:10001999:0", 6000)).toEqual({ rx: 1000, tx: 0 });
  });
  it("sin tiempo transcurrido no se divide por cero: se ignora la línea", () => {
    const rates = createNetRates();
    rates("NET 1:0:0", 1000);
    expect(rates("NET 1:500:0", 1000)).toBeUndefined();
    expect(rates("NET 1:500:0", 3000)).toEqual({ rx: 250, tx: 0 });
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

describe("script fijo", () => {
  it("usa Get-NetAdapterStatistics y nada traducible ni del usuario", () => {
    expect(NET_SCRIPT).toContain("Get-NetAdapterStatistics");
    expect(NET_SCRIPT).toContain("Start-Sleep -Seconds 2");
    expect(NET_SCRIPT).not.toMatch(/typeperf|Get-Counter|\\Network Interface|\$env:|\$args|Read-Host/i);
    expect(NET_SCRIPT).toContain("SilentlyContinue");
    expect(NET_SCRIPT).toContain("while ($true)");
    expect(NET_SCRIPT.length).toBeGreaterThan(50);
  });
});

describe("createWindowsNet", () => {
  it("lanza un solo powershell con argumentos fijos", () => {
    const f = fakeSpawn();
    createWindowsNet({ powershell: "powershell-falso", spawn: f.spawn }).start(() => {});
    expect(f.calls).toEqual([{ command: "powershell-falso", args: ["-NoProfile", "-NonInteractive", "-Command", NET_SCRIPT] }]);
  });

  it("entrega tasas a partir de las líneas que imprime", async () => {
    vi.useFakeTimers();
    const f = fakeSpawn();
    const got: NetSample[] = [];
    createWindowsNet({ powershell: "p", spawn: f.spawn }).start((s) => got.push(s));
    f.procs[0]!.say("NET 1:0:0\n");
    await vi.advanceTimersByTimeAsync(2000);
    f.procs[0]!.say("NET 1:4000:2000\n");
    expect(got).toEqual([NO_NET, { rx: 2000, tx: 1000 }]);
  });

  it("salida vacía no entrega nada; basura entrega null; sin crash", () => {
    const f = fakeSpawn();
    const got: NetSample[] = [];
    createWindowsNet({ powershell: "p", spawn: f.spawn }).start((s) => got.push(s));
    f.procs[0]!.say("\n\r\n\n");
    expect(got).toEqual([]);
    f.procs[0]!.say("Get-NetAdapterStatistics : no se encuentra el término\n");
    expect(got).toEqual([NO_NET]);
  });

  it("una línea partida en dos trozos se junta", async () => {
    vi.useFakeTimers();
    const f = fakeSpawn();
    const got: NetSample[] = [];
    createWindowsNet({ powershell: "p", spawn: f.spawn }).start((s) => got.push(s));
    f.procs[0]!.say("NET 1:0:0\n");
    await vi.advanceTimersByTimeAsync(2000);
    f.procs[0]!.say("NET 1:20");
    expect(got).toHaveLength(1);
    f.procs[0]!.say("00:0\n");
    expect(got.at(-1)).toEqual({ rx: 1000, tx: 0 });
  });

  it("detener mata el proceso y deja de entregar", async () => {
    const f = fakeSpawn();
    const got: NetSample[] = [];
    const src = createWindowsNet({ powershell: "p", spawn: f.spawn });
    src.start((s) => got.push(s));
    src.stop();
    expect(f.procs[0]!.killed).toBe(true);
    f.procs[0]!.say("NET 1:0:0\n");
    await flush();
    expect(got).toEqual([]);
  });

  it("powershell ausente: null y reintento a los 60 s, no antes", async () => {
    vi.useFakeTimers();
    const f = fakeSpawn({ failWith: Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }) });
    const got: NetSample[] = [];
    createWindowsNet({ powershell: "p", spawn: f.spawn }).start((s) => got.push(s));
    await flush();
    expect(got).toEqual([NO_NET]);
    await vi.advanceTimersByTimeAsync(GPU_RETRY_MS - 1);
    expect(f.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.calls).toHaveLength(2);
  });

  it("al relanzar tras una caída, la base de las tasas empieza de cero", async () => {
    vi.useFakeTimers();
    const f = fakeSpawn();
    const got: NetSample[] = [];
    createWindowsNet({ powershell: "p", spawn: f.spawn }).start((s) => got.push(s));
    f.procs[0]!.say("NET 1:1000000:0\n");
    f.procs[0]!.emit("exit", 1);
    await vi.advanceTimersByTimeAsync(GPU_RETRY_MS);
    expect(f.calls).toHaveLength(2);
    f.procs[1]!.say("NET 1:5:0\n");
    expect(got.at(-1)).toEqual(NO_NET);
  });

  it("nunca dos procesos: parar y arrancar con el viejo aún vivo espera su salida", () => {
    const f = fakeSpawn();
    const original = FakeProc.prototype.kill;
    FakeProc.prototype.kill = function (this: FakeProc): boolean {
      this.killed = true;
      return true;
    };
    try {
      const src = createWindowsNet({ powershell: "p", spawn: f.spawn });
      src.start(() => {});
      src.stop();
      src.start(() => {});
      expect(f.calls).toHaveLength(1);
      f.procs[0]!.emit("exit", null);
      expect(f.calls).toHaveLength(2);
    } finally {
      FakeProc.prototype.kill = original;
    }
  });
});

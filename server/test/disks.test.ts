// Discos con un statfs falso: ninguna prueba lee las unidades reales ni lanza procesos.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUnixMetrics, createFsDisks, windowsDriveRoots } from "../src/platform/metrics.ts";
import type { FsStat } from "../src/platform/metrics.ts";
import { createLinuxPlatform } from "../src/platform/linux.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";

afterEach(() => {
  vi.useRealTimers();
});

const stat = (over: Partial<FsStat> = {}): FsStat => ({ bsize: 4096, blocks: 1_000_000, bfree: 300_000, bavail: 250_000, ...over });

describe("createFsDisks", () => {
  it("nombre, % usado (bloques menos libres) y total en MiB", async () => {
    const disks = createFsDisks({ roots: () => ["C:\\"], statfs: async () => stat() });
    expect(await disks()).toEqual([{ name: "C:", usedPct: 70, total: 3906 }]);
  });
  it("la raíz de un sistema posix se llama /", async () => {
    const disks = createFsDisks({ roots: () => ["/"], statfs: async () => stat() });
    expect((await disks())[0]!.name).toBe("/");
  });
  it("un decimal en el porcentaje", async () => {
    const disks = createFsDisks({ roots: () => ["C:\\"], statfs: async () => stat({ blocks: 3, bfree: 1 }) });
    expect((await disks())[0]!.usedPct).toBe(66.7);
  });
  it("una unidad cuyo statfs falla se omite y las demás salen", async () => {
    const disks = createFsDisks({
      roots: () => ["C:\\", "D:\\", "E:\\"],
      statfs: async (p) => {
        if (p.startsWith("D")) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
        return stat();
      },
    });
    expect((await disks()).map((d) => d.name)).toEqual(["C:", "E:"]);
  });
  it("un statfs que no responde (unidad de red caída) se omite a los 2 s", async () => {
    vi.useFakeTimers();
    const disks = createFsDisks({
      roots: () => ["C:\\", "Z:\\"],
      statfs: (p) => (p.startsWith("Z") ? new Promise<FsStat>(() => {}) : Promise.resolve(stat())),
    });
    const result = disks();
    await vi.advanceTimersByTimeAsync(1999);
    let done = false;
    void result.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await result).map((d) => d.name)).toEqual(["C:"]);
  });
  it("una unidad de red colgada no agota el threadpool: mientras su statfs siga sin volver no se repite y las demás siguen saliendo", async () => {
    vi.useFakeTimers();
    // statfs falso con un "threadpool" de 4 hilos como el de libuv: cada
    // llamada ocupa un hilo hasta que vuelve; sin hilo libre, espera en cola.
    const THREADS = 4;
    let busy = 0;
    const queue: (() => void)[] = [];
    const calls: string[] = [];
    let releaseZ: (() => void) | undefined;
    /** La unidad Z: vuelve a contestar (después de soltar la lectura colgada). */
    let zBack = false;
    const withThread = (work: (done: () => void) => void): Promise<void> =>
      new Promise<void>((resolve) => {
        const run = () => {
          busy++;
          work(() => {
            busy--;
            queue.shift()?.();
            resolve();
          });
        };
        if (busy < THREADS) run();
        else queue.push(run);
      });
    const fakeStatfs = async (p: string): Promise<FsStat> => {
      calls.push(p);
      await withThread((done) => {
        if (p.startsWith("Z") && !zBack) releaseZ = done;
        else queueMicrotask(done);
      });
      return stat();
    };
    const disks = createFsDisks({ roots: () => ["C:\\", "Z:\\"], statfs: fakeStatfs });
    for (let poll = 1; poll <= 6; poll++) {
      const result = disks();
      await vi.advanceTimersByTimeAsync(2000);
      expect((await result).map((d) => d.name), `lectura ${poll}`).toEqual(["C:"]);
    }
    expect(calls.filter((p) => p.startsWith("Z"))).toEqual(["Z:\\"]);
    // Cuando la unidad por fin contesta, se vuelve a mirar.
    zBack = true;
    releaseZ!();
    await vi.advanceTimersByTimeAsync(0);
    const again = disks();
    await vi.advanceTimersByTimeAsync(0);
    expect((await again).map((d) => d.name)).toEqual(["C:", "Z:"]);
    expect(calls.filter((p) => p.startsWith("Z"))).toEqual(["Z:\\", "Z:\\"]);
  });
  it("un statfs que lanza en el acto se omite y no deja la unidad marcada como colgada", async () => {
    let calls = 0;
    const disks = createFsDisks({
      roots: () => ["C:\\"],
      statfs: (): Promise<FsStat> => {
        calls++;
        if (calls === 1) throw new Error("EIO");
        return Promise.resolve(stat());
      },
    });
    expect(await disks()).toEqual([]);
    expect((await disks()).map((d) => d.name)).toEqual(["C:"]);
  });
  it("valores imposibles (0 bloques, NaN, negativos, libres mayores que el total) se omiten", async () => {
    const bad: Partial<FsStat>[] = [{ blocks: 0 }, { blocks: Number.NaN }, { bsize: 0 }, { bsize: -1 }, { bfree: -1 }, { bfree: 2_000_000 }, { bfree: Number.NaN }];
    for (const b of bad) {
      const disks = createFsDisks({ roots: () => ["C:\\"], statfs: async () => stat(b) });
      expect(await disks(), JSON.stringify(b)).toEqual([]);
    }
  });
  it("el nombre pierde solo las barras del final", async () => {
    const disks = createFsDisks({ roots: () => ["/mnt/datos/", "/x//", "D:" + String.fromCharCode(92) + String.fromCharCode(92)], statfs: async () => stat() });
    expect((await disks()).map((d) => d.name)).toEqual(["/mnt/datos", "/x", "D:"]);
  });
  it("disco lleno (0 libres) es 100 %; disco vacío (todo libre) es 0 %", async () => {
    expect((await createFsDisks({ roots: () => ["C:" + String.fromCharCode(92)], statfs: async () => stat({ bfree: 0 }) })())[0]!.usedPct).toBe(100);
    expect((await createFsDisks({ roots: () => ["C:" + String.fromCharCode(92)], statfs: async () => stat({ bfree: 1_000_000 }) })())[0]!.usedPct).toBe(0);
  });
  it("cero bloques con cero libres tampoco es un disco", async () => {
    expect(await createFsDisks({ roots: () => ["C:" + String.fromCharCode(92)], statfs: async () => stat({ blocks: 0, bfree: 0 }) })()).toEqual([]);
  });
  it("en macOS y Linux la única raíz es / (lectura real del sistema de archivos, solo lectura)", async () => {
    const list = await createUnixMetrics().disks!();
    expect(list.map((d) => d.name)).toEqual(["/"]);
  });
  it("sin unidades, lista vacía; no lanza", async () => {
    expect(await createFsDisks({ roots: () => [], statfs: async () => stat() })()).toEqual([]);
  });
  it("las lecturas van en paralelo: una lenta no suma a las otras", async () => {
    vi.useFakeTimers();
    const disks = createFsDisks({ roots: () => ["C:\\", "D:\\"], statfs: () => new Promise<FsStat>(() => {}) });
    const result = disks();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toEqual([]);
  });
});

describe("windowsDriveRoots", () => {
  it("C: a Z: (sin disquetera A: ni B:)", () => {
    const roots = windowsDriveRoots();
    expect(roots[0]).toBe("C:\\");
    expect(roots.at(-1)).toBe("Z:\\");
    expect(roots).toHaveLength(24);
  });
});

describe("createMetrics por plataforma", () => {
  it("Windows: GPU, red y discos", () => {
    const m = createWindowsPlatform({ account: "EQUIPO\\prueba", runSync: () => ({ status: 0 }) }).createMetrics();
    expect(m.gpu).toBeTruthy();
    expect(m.net).toBeTruthy();
    expect(typeof m.disks).toBe("function");
  });
  it("macOS y Linux: solo discos (os/fs); GPU y red null", async () => {
    for (const p of [createMacosPlatform(), createLinuxPlatform()]) {
      const m = p.createMetrics();
      expect(m.gpu).toBeNull();
      expect(m.net).toBeNull();
      expect(typeof m.disks).toBe("function");
    }
    expect(createUnixMetrics().gpu).toBeNull();
  });
  it("crear las métricas no lanza ningún proceso (la guarda lo haría fallar)", () => {
    createWindowsPlatform({ account: "EQUIPO\\prueba", runSync: () => ({ status: 0 }) }).createMetrics();
  });
});

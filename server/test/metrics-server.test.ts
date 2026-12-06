// Métricas por el protocolo real, con un nvidia-smi falso (ningún proceso real).
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MetricsHub } from "../src/metrics.ts";
import { createGpuSource } from "../src/platform/gpu.ts";
import type { GpuProcess } from "../src/platform/gpu.ts";
import { hello, openClient, startServer, until } from "./helpers.ts";
import type { Harness } from "./helpers.ts";

const open: Harness[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const h of open.splice(0)) await h.close();
});

class FakeProc extends EventEmitter {
  stdout = new EventEmitter();
  killed = false;
  kill(): boolean {
    this.killed = true;
    queueMicrotask(() => this.emit("exit", null));
    return true;
  }
}

async function montaje() {
  const procs: FakeProc[] = [];
  const gpu = createGpuSource({
    spawn: () => {
      const p = new FakeProc();
      procs.push(p);
      return p as unknown as GpuProcess;
    },
  });
  const metrics = new MetricsHub({ gpu, intervalMs: 20 });
  const h = await startServer({ metrics });
  open.push(h);
  const live = (): number => procs.filter((p) => !p.killed).length;
  return { h, metrics, procs, live };
}

async function login(h: Harness) {
  const c = await openClient(h.port);
  c.sendJson(hello(h.token));
  await c.next(); // welcome
  return c;
}

describe("métricas por el protocolo", () => {
  it("suscribirse sin autenticar es auth_failed y cierre, sin lanzar nada", async () => {
    const { h, procs } = await montaje();
    const c = await openClient(h.port);
    c.sendJson({ type: "metrics_subscribe" });
    expect(await c.next()).toEqual({ type: "error", error: "auth_failed" });
    await c.closed;
    expect(procs).toHaveLength(0);
  });

  it("autenticado: se suscribe, recibe metrics y el proceso arranca", async () => {
    const { h, procs, live } = await montaje();
    const c = await login(h);
    c.sendJson({ type: "metrics_subscribe" });
    const msg = await c.next();
    expect(msg).toMatchObject({ type: "metrics", cpuTemp: null });
    for (const k of ["host", "cpu", "ramUsed", "ramTotal", "gpu", "gpuTemp", "gpuName", "gpuPower", "vramUsed", "vramTotal", "disks", "netRx", "netTx", "mirror", "ts"]) expect(msg).toHaveProperty(k);
    expect(procs).toHaveLength(1);
    expect(live()).toBe(1);
    c.destroy();
  });

  it("dos suscriptores = un solo proceso; sigue vivo hasta que se va el último", async () => {
    const { h, procs, live, metrics } = await montaje();
    const a = await login(h);
    const b = await login(h);
    a.sendJson({ type: "metrics_subscribe" });
    b.sendJson({ type: "metrics_subscribe" });
    await a.next();
    await b.next();
    expect(procs).toHaveLength(1);
    a.sendJson({ type: "metrics_unsubscribe" });
    await new Promise((r) => setTimeout(r, 80));
    expect(live()).toBe(1);
    b.sendJson({ type: "metrics_unsubscribe" });
    await until(() => live() === 0);
    expect(procs).toHaveLength(1);
    metrics.stop();
    a.destroy();
    b.destroy();
  });

  it("metrics_unsubscribe corta los mensajes de esa conexión", async () => {
    const { h } = await montaje();
    const c = await login(h);
    c.sendJson({ type: "metrics_subscribe" });
    await c.next();
    c.sendJson({ type: "metrics_unsubscribe" });
    c.sendJson({ type: "ping" });
    let msg = await c.next();
    while (msg?.type === "metrics") msg = await c.next();
    expect(msg?.type).toBe("pong");
    await new Promise((r) => setTimeout(r, 100));
    c.sendJson({ type: "ping" });
    const after = await c.next();
    expect(after?.type).toBe("pong");
    c.destroy();
  });

  it("si el iPad suscrito se desconecta, el proceso muere", async () => {
    const { h, procs, live } = await montaje();
    const c = await login(h);
    c.sendJson({ type: "metrics_subscribe" });
    await c.next();
    expect(live()).toBe(1);
    c.destroy();
    await until(() => live() === 0);
    expect(procs[0]!.killed).toBe(true);
  });

  it("un cliente sin suscribir no recibe métricas", async () => {
    const { h } = await montaje();
    const sub = await login(h);
    const mute = await login(h);
    sub.sendJson({ type: "metrics_subscribe" });
    await sub.next();
    mute.sendJson({ type: "ping" });
    expect((await mute.next())?.type).toBe("pong");
    mute.sendJson({ type: "ping" });
    expect((await mute.next())?.type).toBe("pong");
    sub.destroy();
    mute.destroy();
  });

  it("al cerrar el servidor con alguien suscrito, el proceso muere", async () => {
    const { h, live } = await montaje();
    const c = await login(h);
    c.sendJson({ type: "metrics_subscribe" });
    await c.next();
    expect(live()).toBe(1);
    h.server.close();
    expect(live()).toBe(0);
    c.destroy();
  });

  it("sin módulo de métricas: metrics_disabled", async () => {
    const h = await startServer();
    open.push(h);
    const c = await login(h);
    c.sendJson({ type: "metrics_subscribe" });
    expect(await c.next()).toEqual({ type: "error", error: "metrics_disabled" });
    c.destroy();
  });

  it("suscribirse varias veces seguidas no duplica mensajes ni procesos", async () => {
    const { h, procs } = await montaje();
    const c = await login(h);
    for (let i = 0; i < 3; i++) c.sendJson({ type: "metrics_subscribe" });
    await c.next();
    expect(procs).toHaveLength(1);
    c.destroy();
  });
});

// Estado del espejo para las métricas: se lee de las capturas internas, sin procesos nuevos.
import { afterEach, describe, expect, it } from "vitest";
import { ScreenHub } from "../src/screen.ts";
import type { ScreenSink } from "../src/screen.ts";
import { fakeBackend, pidAlive, trackedSpawn } from "./screen-helpers.ts";
import { sleep, until } from "./helpers.ts";

const pids: number[] = [];
const hubs: ScreenHub[] = [];
afterEach(() => {
  for (const hub of hubs.splice(0)) hub.stop();
  for (const pid of pids.splice(0)) if (pidAlive(pid)) process.kill(pid);
});

function rig(backend = fakeBackend()) {
  const hub = new ScreenHub({ backend, spawn: trackedSpawn(pids) });
  hubs.push(hub);
  const frames = { jpeg: 0, video: 0 };
  const sink: ScreenSink = {
    frame: () => void frames.jpeg++,
    video: () => void frames.video++,
    backlog: () => 0,
    state: () => {},
  };
  return { hub, sink, frames };
}

describe("ScreenHub.mirrorState", () => {
  it("sin capturas: detenido, sin fps ni codificador", () => {
    expect(rig().hub.mirrorState()).toEqual({ live: false, fps: null, encoder: null });
  });

  it("con una captura JPEG: en vivo, codificador jpeg y fps reales medidos", async () => {
    const { hub, sink, frames } = rig(fakeBackend({ fps: 20 }));
    hub.subscribe(sink, { monitor: 0, fps: 20 });
    expect(hub.mirrorState()).toMatchObject({ live: true, fps: null, encoder: "jpeg" });
    await until(() => frames.jpeg >= 6);
    await sleep(600);
    const state = hub.mirrorState();
    expect(state.live).toBe(true);
    expect(state.encoder).toBe("jpeg");
    expect(state.fps).toBeGreaterThan(2);
    expect(state.fps).toBeLessThanOrEqual(40);
  });

  it("con H.264 el codificador es h264", async () => {
    const { hub, sink, frames } = rig();
    hub.subscribe(sink, { monitor: 0, codec: "h264", fps: 30 });
    await until(() => frames.video >= 1);
    expect(hub.mirrorState().encoder).toBe("h264");
  });

  it("al irse el último cliente vuelve a detenido", async () => {
    const { hub, sink } = rig();
    hub.subscribe(sink, { monitor: 0 });
    expect(hub.mirrorState().live).toBe(true);
    hub.unsubscribe(sink);
    expect(hub.mirrorState()).toEqual({ live: false, fps: null, encoder: null });
  });

  it("tras stop() está detenido", () => {
    const { hub, sink } = rig();
    hub.subscribe(sink, { monitor: 0 });
    hub.stop();
    expect(hub.mirrorState().live).toBe(false);
  });

  it("dos llamadas seguidas no inventan fps: sin ventana de medida reutiliza la última lectura", async () => {
    const { hub, sink, frames } = rig(fakeBackend({ fps: 20 }));
    hub.subscribe(sink, { monitor: 0, fps: 20 });
    await until(() => frames.jpeg >= 6);
    await sleep(600);
    const first = hub.mirrorState().fps;
    expect(hub.mirrorState().fps).toBe(first);
  });
});

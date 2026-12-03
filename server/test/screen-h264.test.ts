// Espejo H.264 de punta a punta: sockets reales en 127.0.0.1, el hub de verdad y
// el ffmpeg falso (test/fixtures/fake-ffmpeg.ts, que repite sample.h264). No se
// usa el ffmpeg real ni se captura la pantalla.
import { afterEach, describe, expect, it } from "vitest";
import { FRAME_H264, encodeFrame } from "../src/framing.ts";
import { scanNals } from "../src/h264.ts";
import type { ScreenHub, ScreenSink } from "../src/screen.ts";
import type { ScreenFeed } from "../src/server.ts";
import { SAMPLE_IDRS, SAMPLE_UNITS, sampleData } from "./h264-helpers.ts";
import { until } from "./helpers.ts";
import { pidAlive, startRig } from "./screen-helpers.ts";
import type { Rig, ScreenClient, VideoFrame } from "./screen-helpers.ts";

const SAMPLE = sampleData();
const H264 = { codec: "h264" };
const WAIT = 10_000;

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

/** Índice (0..29) de la unidad del sample que trae este frame; -1 si no es ninguna. */
function indexOfUnit(frame: VideoFrame): number {
  return SAMPLE.findIndex((unit) => frame.data.length >= unit.length && frame.data.subarray(0, unit.length).equals(unit));
}

const indexes = (client: ScreenClient): number[] => client.videos.map(indexOfUnit);

async function startWatching(client: ScreenClient, request: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  client.sendJson({ type: "screen", action: "start", ...request });
  const state = await client.nextJsonOfType("screenState");
  if (!state) throw new Error("la conexión se cerró sin screenState");
  return state;
}

const untilVideos = (client: ScreenClient, count: number, ms = WAIT): Promise<void> => until(() => client.videoCount >= count, ms);
const untilJpegs = (client: ScreenClient, count: number, ms = WAIT): Promise<void> => until(() => client.jpegCount >= count, ms);

/** Manda un ping y espera su pong: todo lo que el servidor escribió antes ya llegó. */
async function barrier(client: ScreenClient): Promise<Record<string, unknown>> {
  client.sendJson({ type: "ping" });
  const pong = await client.nextJsonOfType("pong");
  if (!pong) throw new Error("la conexión se cerró sin pong");
  return pong;
}

/** Cada salto en la secuencia de unidades de `client` y si lo que sigue es un keyframe. */
function gaps(client: ScreenClient): { at: number; resumedOnKeyframe: boolean }[] {
  const found: { at: number; resumedOnKeyframe: boolean }[] = [];
  const seen = indexes(client);
  for (let i = 1; i < seen.length; i++) {
    if (seen[i] !== (((seen[i - 1] as number) + 1) % SAMPLE_UNITS)) {
      const frame = client.videos[i] as VideoFrame;
      found.push({ at: i, resumedOnKeyframe: frame.keyframe && SAMPLE_IDRS.includes(seen[i] as number) });
    }
  }
  return found;
}

describe("espejo H.264: arranque", () => {
  it("start con codec h264: screenState con codec, bitrate y caja; el primer 0x03 es keyframe con SPS, PPS e IDR y los siguientes van en orden", async () => {
    rig = await startRig();
    const client = await rig.connect();
    const state = await startWatching(client, H264);
    expect(state).toEqual({
      type: "screenState",
      active: true,
      monitor: 0,
      width: 1440,
      height: 1080,
      fps: 30,
      quality: 80,
      codec: "h264",
      bitrate: 8000,
    });
    await untilVideos(client, 45);

    const first = client.videos[0] as VideoFrame;
    expect(first.keyframe).toBe(true);
    const types = scanNals(first.data).map((nal) => nal.type);
    expect(types).toEqual([9, 7, 8, 5]);
    expect(SAMPLE_IDRS).toContain(indexOfUnit(first));

    const seen = indexes(client).slice(0, 45);
    expect(seen).not.toContain(-1);
    for (let i = 1; i < seen.length; i++) expect(seen[i], `cuadro ${i}`).toBe(((seen[i - 1] as number) + 1) % SAMPLE_UNITS);
    // El flag de keyframe coincide con lo que trae la unidad.
    for (const frame of client.videos.slice(0, 45)) {
      expect(frame.keyframe).toBe(SAMPLE_IDRS.includes(indexOfUnit(frame)));
    }
    expect(client.jpegCount).toBe(0);
  });

  it("el reloj de los frames no retrocede y no pasa del `t` de un pong posterior", async () => {
    rig = await startRig();
    const client = await rig.connect();
    await startWatching(client, H264);
    await untilVideos(client, 20);
    const pong = await barrier(client);
    const stamps = client.videos.map((frame) => frame.timestamp);
    for (let i = 1; i < stamps.length; i++) expect(stamps[i]).toBeGreaterThanOrEqual(stamps[i - 1] as number);
    expect(stamps.at(-1) as number).toBeLessThanOrEqual(pong.t as number);
  });

  it("un segundo cliente que se une a mitad de GOP empieza por un keyframe y sigue en orden", async () => {
    rig = await startRig();
    const first = await rig.connect();
    await startWatching(first, H264);
    await untilVideos(first, 12);
    const second = await rig.connect();
    await startWatching(second, H264);
    await untilVideos(second, 25);
    expect(rig.spawned).toHaveLength(1);
    expect(second.videos[0]?.keyframe).toBe(true);
    expect(SAMPLE_IDRS).toContain(indexOfUnit(second.videos[0] as VideoFrame));
    expect(gaps(second)).toEqual([]);
    expect(gaps(first)).toEqual([]);
  });

  it("start con width, height y fps los acota y devuelve el estado con el bitrate que corresponde", async () => {
    rig = await startRig();
    const client = await rig.connect();
    const state = await startWatching(client, { ...H264, width: 100, height: 99_999, fps: 999 });
    expect(state).toMatchObject({ active: true, codec: "h264", width: 160, height: 4096, fps: 60, bitrate: 12_000 });
  });

  it("un cliente JPEG y uno H.264 a la vez: cada uno recibe solo lo suyo, con dos procesos", async () => {
    rig = await startRig();
    const old = await rig.connect();
    const modern = await rig.connect();
    await startWatching(old);
    await startWatching(modern, H264);
    await untilJpegs(old, 5);
    await untilVideos(modern, 5);
    expect(old.videoCount).toBe(0);
    expect(modern.jpegCount).toBe(0);
    expect(rig.hub.activePids).toHaveLength(2);
  });

  it("cliente viejo (start sin codec): solo 0x02 y un estado sin codec ni bitrate", async () => {
    rig = await startRig();
    const client = await rig.connect();
    const state = await startWatching(client);
    expect(state).toMatchObject({ active: true, fps: 15 });
    expect(state).not.toHaveProperty("codec");
    expect(state).not.toHaveProperty("bitrate");
    expect(state).not.toHaveProperty("fallback");
    await untilJpegs(client, 10);
    expect(client.videoCount).toBe(0);
  });
});

describe("espejo H.264: pedidos inválidos y frames de más", () => {
  it("codec desconocido o width que no es número: bad_request, sin lanzar ningún proceso", async () => {
    rig = await startRig();
    const client = await rig.connect();
    for (const bad of [{ codec: "hevc" }, { codec: "H264" }, { codec: 264 }, { codec: null }, { codec: "h264", width: "1440" }, { codec: "h264", height: null }, { codec: "h264", fps: "30" }]) {
      const state = await startWatching(client, bad);
      expect(state, JSON.stringify(bad)).toMatchObject({ type: "screenState", active: false, error: "bad_request" });
    }
    expect(rig.spawned).toHaveLength(0);
    // La conexión sigue sirviendo.
    expect(await barrier(client)).toMatchObject({ type: "pong" });
  });

  it("un cliente que manda un frame 0x03 al servidor es cortado (bad_frame) y no deja procesos", async () => {
    rig = await startRig();
    const client = await rig.connect();
    await startWatching(client, H264);
    await untilVideos(client, 3);
    const pid = rig.hub.activePids[0] as number;
    client.sendRaw(encodeFrame(FRAME_H264, Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 1, 9, 0x10])));
    expect(await client.nextJsonOfType("error")).toEqual({ type: "error", error: "bad_frame" });
    await client.closed;
    await until(() => !pidAlive(pid), WAIT);
    await until(() => rig!.hub.activePids.length === 0);
  });

  it("pong trae `t`: entero >= 0 de 32 bits, y dos seguidos no retroceden", async () => {
    rig = await startRig();
    const client = await rig.connect();
    const stamps: number[] = [];
    for (let i = 0; i < 5; i++) {
      const pong = await barrier(client);
      expect(Number.isInteger(pong.t), JSON.stringify(pong)).toBe(true);
      expect(pong.t as number).toBeGreaterThanOrEqual(0);
      expect(pong.t as number).toBeLessThan(2 ** 32);
      stamps.push(pong.t as number);
    }
    for (let i = 1; i < stamps.length; i++) expect(stamps[i]).toBeGreaterThanOrEqual(stamps[i - 1] as number);
    expect(Object.keys(await barrier(client)).sort()).toEqual(["t", "type"]);
  });
});

describe("espejo H.264: resync", () => {
  it("el siguiente 0x03 tras el resync es un keyframe y no hay respuesta JSON", async () => {
    rig = await startRig();
    const client = await rig.connect();
    await startWatching(client, H264);
    await untilVideos(client, 5);
    const jsonBefore = client.jsonCount;
    client.sendJson({ type: "screen", action: "resync" });
    const pong = await barrier(client);
    const mark = client.videoCount;
    await untilVideos(client, mark + 15);
    // Después del resync llegó el pong y ningún otro JSON.
    expect(client.jsonCount).toBe(jsonBefore + 1);
    expect(pong).toMatchObject({ type: "pong" });
    const afterResync = client.videos.slice(mark);
    expect(afterResync[0]?.keyframe).toBe(true);
    expect(SAMPLE_IDRS).toContain(indexOfUnit(afterResync[0] as VideoFrame));
    expect(gaps(client).every((gap) => gap.resumedOnKeyframe)).toBe(true);
  });

  it("resync en ráfaga: sigue habiendo un keyframe primero y el proceso es el mismo", async () => {
    rig = await startRig();
    const client = await rig.connect();
    await startWatching(client, H264);
    await untilVideos(client, 5);
    for (let i = 0; i < 50; i++) client.sendJson({ type: "screen", action: "resync" });
    await barrier(client);
    const mark = client.videoCount;
    await untilVideos(client, mark + 12);
    expect(client.videos[mark]?.keyframe).toBe(true);
    expect(gaps(client).every((gap) => gap.resumedOnKeyframe)).toBe(true);
    expect(rig.spawned).toHaveLength(1);
  });

  it("resync sin espejo activo no rompe la conexión ni responde", async () => {
    rig = await startRig();
    const client = await rig.connect();
    client.sendJson({ type: "screen", action: "resync" });
    expect(await barrier(client)).toMatchObject({ type: "pong" });
    expect(client.jsonCount).toBe(2); // welcome + pong
    expect(rig.spawned).toHaveLength(0);
  });

  it("resync con un espejo JPEG activo tampoco hace nada y los JPEG siguen llegando", async () => {
    rig = await startRig();
    const client = await rig.connect();
    await startWatching(client);
    await untilJpegs(client, 3);
    client.sendJson({ type: "screen", action: "resync" });
    await barrier(client);
    const count = client.jpegCount;
    await untilJpegs(client, count + 3);
    expect(client.videoCount).toBe(0);
  });
});

describe("espejo H.264: cliente lento", () => {
  it("descarta hasta el próximo keyframe: tras todo salto de continuidad llega un IDR, el rápido no pierde nada y lo pendiente no crece sin límite", async () => {
    const BLOAT = 150_000;
    const peak = { value: 0 };
    const wrap = (hub: ScreenHub): ScreenFeed => {
      const wrapped = new Map<ScreenSink, ScreenSink>();
      const watch = (sink: ScreenSink): void => {
        const pending = sink.backlog();
        if (Number.isFinite(pending)) peak.value = Math.max(peak.value, pending);
      };
      return {
        list: (refresh) => hub.list(refresh),
        subscribe(sink, request) {
          let view = wrapped.get(sink);
          if (!view) {
            view = {
              frame: (jpeg) => sink.frame(jpeg),
              video: (payload) => {
                sink.video(payload);
                watch(sink);
              },
              backlog: () => {
                watch(sink);
                return sink.backlog();
              },
              state: (state) => sink.state(state),
            };
            wrapped.set(sink, view);
          }
          hub.subscribe(view, request);
        },
        unsubscribe: (sink) => {
          const view = wrapped.get(sink);
          if (view) hub.unsubscribe(view);
        },
        resync: (sink) => {
          const view = wrapped.get(sink);
          if (view) hub.resync(view);
        },
        stop: () => hub.stop(),
      };
    };
    rig = await startRig({ backend: { bloat: BLOAT }, hub: { h264: { bitrateKbps: 1000 } }, wrap });
    const slow = await rig.connect();
    const fast = await rig.connect();
    await startWatching(slow, H264);
    await startWatching(fast, H264);
    await untilVideos(slow, 3);
    slow.pause();

    // Con el cliente lento sin leer, lo pendiente en su socket llega al tope y el hub empieza a descartar.
    await until(() => peak.value > 64 * 1024, 20_000);
    const mark = fast.videoCount;
    await untilVideos(fast, mark + 60, 20_000); // al menos dos GOP con el lento ya cortado

    slow.resume();
    await until(() => gaps(slow).length > 0, 20_000);
    const afterGap = (gaps(slow)[0] as { at: number }).at;
    await untilVideos(slow, afterGap + 40, 20_000);

    // El lento: empieza en keyframe y todo salto va seguido de un keyframe (nunca de un P).
    expect(slow.videos[0]?.keyframe).toBe(true);
    expect(indexes(slow)).not.toContain(-1);
    const slowGaps = gaps(slow);
    expect(slowGaps.length).toBeGreaterThan(0);
    for (const gap of slowGaps) expect(gap.resumedOnKeyframe, `salto en el cuadro ${gap.at}`).toBe(true);
    // El rápido no pierde nada.
    expect(gaps(fast)).toEqual([]);
    expect(fast.videos[0]?.keyframe).toBe(true);
    // Lo pendiente se queda en el tope (64 KB) más, como mucho, el cuadro que lo pasó.
    expect(peak.value).toBeLessThanOrEqual(64 * 1024 + BLOAT + 2000);
  }, 60_000);
});

describe("espejo H.264: respaldo a JPEG", () => {
  it("el codificador muere sin entregar nada: screenState con fallback h264_unavailable y después llegan 0x02, nunca 0x03", async () => {
    rig = await startRig({ backend: { h264Mode: "die" } });
    const client = await rig.connect();
    const first = await startWatching(client, H264);
    expect(first).toMatchObject({ active: true, codec: "h264" });
    const fallback = await client.nextJsonWhere((msg) => msg.type === "screenState" && msg.fallback !== undefined);
    expect(fallback).toMatchObject({ active: true, monitor: 0, codec: "jpeg", fallback: "h264_unavailable" });
    expect(fallback).not.toHaveProperty("bitrate");
    await untilJpegs(client, 5);
    expect(client.videoCount).toBe(0);
    expect(rig.spawned).toHaveLength(2);
    // El estado que se actualiza con el tamaño real del JPEG conserva el aviso.
    const sized = await client.nextJsonWhere((msg) => msg.type === "screenState" && msg.width === 640);
    expect(sized).toMatchObject({ codec: "jpeg", fallback: "h264_unavailable" });
  });

  it("un codificador que nunca entrega keyframe: se relanza una vez y cae a JPEG con h264_stalled, sin ningún 0x03", async () => {
    rig = await startRig({
      backend: { h264Mode: "nokey" },
      hub: { keyframeTimeoutMs: 400, firstKeyframeTimeoutMs: 600 },
    });
    const client = await rig.connect();
    await startWatching(client, H264);
    const fallback = await client.nextJsonWhere((msg) => msg.type === "screenState" && msg.fallback !== undefined);
    expect(fallback).toMatchObject({ active: true, codec: "jpeg", fallback: "h264_stalled" });
    await untilJpegs(client, 3);
    expect(client.videoCount).toBe(0);
    expect(rig.spawned).toHaveLength(3); // el original, el relanzado y el JPEG
  }, 30_000);

  it("un codificador mudo (sin salida): también se relanza y cae a JPEG", async () => {
    rig = await startRig({ backend: { h264Mode: "silent" }, hub: { firstKeyframeTimeoutMs: 400 } });
    const client = await rig.connect();
    await startWatching(client, H264);
    const fallback = await client.nextJsonWhere((msg) => msg.type === "screenState" && msg.fallback !== undefined);
    expect(fallback).toMatchObject({ codec: "jpeg", fallback: "h264_stalled" });
    await untilJpegs(client, 3);
    expect(client.videoCount).toBe(0);
  }, 30_000);

  it("muere después de entregar unidades: capture_failed, sin respaldo ni JPEG", async () => {
    rig = await startRig({ backend: { h264Mode: "crash", extraArgs: ["--die-after", "15"] } });
    const client = await rig.connect();
    await startWatching(client, H264);
    const ended = await client.nextJsonWhere((msg) => msg.type === "screenState" && msg.active === false);
    expect(ended).toMatchObject({ active: false, error: "capture_failed" });
    expect(ended).not.toHaveProperty("fallback");
    expect(client.videoCount).toBeGreaterThan(0);
    expect(client.jpegCount).toBe(0);
    expect(rig.spawned).toHaveLength(1);
  });

  it("ffmpeg que no existe: ffmpeg_missing, sin respaldo", async () => {
    rig = await startRig({ backend: { missing: true } });
    const client = await rig.connect();
    await startWatching(client, H264);
    const ended = await client.nextJsonWhere((msg) => msg.type === "screenState" && msg.active === false);
    expect(ended).toMatchObject({ active: false, error: "ffmpeg_missing" });
    expect(ended).not.toHaveProperty("fallback");
    expect(client.jpegCount + client.videoCount).toBe(0);
  });
});

describe("espejo H.264: salidas (ningún proceso queda vivo)", () => {
  async function watcher(r: Rig, request: Record<string, unknown> = H264): Promise<{ client: ScreenClient; pids: number[] }> {
    const client = await r.connect();
    await startWatching(client, request);
    await untilVideos(client, 2);
    const pids = [...r.hub.activePids];
    expect(pids.length).toBeGreaterThan(0);
    for (const pid of pids) expect(pidAlive(pid)).toBe(true);
    return { client, pids };
  }

  const expectAllDead = async (r: Rig, pids: number[]): Promise<void> => {
    await until(() => pids.every((pid) => !pidAlive(pid)), WAIT);
    await until(() => r.hub.activePids.length === 0, WAIT);
  };

  it("el cliente se desconecta (destroy)", async () => {
    rig = await startRig();
    const { client, pids } = await watcher(rig);
    client.destroy();
    await expectAllDead(rig, pids);
  });

  it("el cliente cierra con FIN limpio", async () => {
    rig = await startRig();
    const { client, pids } = await watcher(rig);
    client.socket.end();
    await expectAllDead(rig, pids);
  });

  it("screen stop", async () => {
    rig = await startRig();
    const { client, pids } = await watcher(rig);
    client.sendJson({ type: "screen", action: "stop" });
    expect(await client.nextJsonWhere((msg) => msg.type === "screenState" && msg.active === false)).toMatchObject({ active: false });
    await expectAllDead(rig, pids);
  });

  it("el servidor se cierra con el cliente conectado", async () => {
    rig = await startRig();
    const { pids } = await watcher(rig);
    rig.harness.server.close();
    await expectAllDead(rig, pids);
  });

  it("dos cajas distintas son dos procesos: al irse uno solo muere el suyo", async () => {
    rig = await startRig();
    const a = await watcher(rig);
    const b = await rig.connect();
    await startWatching(b, { ...H264, width: 800, height: 600 });
    await untilVideos(b, 2);
    expect(rig.hub.activePids).toHaveLength(2);
    const [pidA, pidB] = rig.hub.activePids as [number, number];
    a.client.destroy();
    await until(() => !pidAlive(pidA), WAIT);
    expect(pidAlive(pidB)).toBe(true);
    expect(rig.hub.activePids).toEqual([pidB]);
    b.destroy();
    await until(() => !pidAlive(pidB), WAIT);
  });

  it("tras caer a JPEG, desconectarse también mata el proceso JPEG", async () => {
    rig = await startRig({ backend: { h264Mode: "die" } });
    const client = await rig.connect();
    await startWatching(client, H264);
    await untilJpegs(client, 2);
    const pids = [...rig.hub.activePids];
    expect(pids).toHaveLength(1);
    client.destroy();
    await expectAllDead(rig, pids);
    expect(rig.spawned.every((pid) => !pidAlive(pid))).toBe(true);
  });

  it("al cerrar todo no queda vivo ningún proceso lanzado, ni los relanzados", async () => {
    rig = await startRig({ backend: { h264Mode: "nokey" }, hub: { keyframeTimeoutMs: 300, firstKeyframeTimeoutMs: 300 } });
    const client = await rig.connect();
    await startWatching(client, H264);
    await until(() => rig!.spawned.length >= 2, WAIT); // ya se relanzó
    client.destroy();
    await until(() => rig!.hub.activePids.length === 0, WAIT);
    await until(() => rig!.spawned.every((pid) => !pidAlive(pid)), WAIT);
  });
});

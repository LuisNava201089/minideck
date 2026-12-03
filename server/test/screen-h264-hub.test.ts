// ScreenHub con H.264, sin sockets ni ffmpeg: los procesos son hijos falsos en
// memoria (test/h264-helpers.ts) y los plazos corren con relojes simulados.
// Cada unidad de acceso se entrega cuando llega el AUD de la siguiente: el
// ayudante `feed` escribe la unidad y un AUD suelto detrás para que salga ya.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeUnit, parameterSets, scanNals } from "../src/h264.ts";
import { ScreenError } from "../src/platform/screen.ts";
import { H264_HEADER_SIZE, SCREEN_FIRST_KEYFRAME_TIMEOUT_MS, SCREEN_KEYFRAME_TIMEOUT_MS, SCREEN_MAX_FRAME } from "../src/screen.ts";
import type { ScreenRequest } from "../src/screen.ts";
import {
  AUD,
  SAMPLE_IDRS,
  hubRig,
  isKey,
  jpegFrame,
  makeSink,
  nalTypes,
  padTo,
  sampleData,
  spsOf,
  unitOf,
  withAlteredSps,
  withoutParams,
} from "./h264-helpers.ts";
import type { FakeChild, HubRig } from "./h264-helpers.ts";

const data = sampleData();
const H: ScreenRequest = { monitor: 0, codec: "h264" };
const MAX_BACKLOG_8M = 250_000; // 8000 kbit/s durante 250 ms

let rig: HubRig;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  rig?.hub.stop();
  vi.clearAllTimers();
  vi.useRealTimers();
});

/** Escribe una unidad cualquiera y un AUD detrás para que salga. */
function put(child: FakeChild, unit: Buffer): void {
  child.write(Buffer.concat([unit, AUD]));
}

/** Los índices del sample que contiene cada payload recibido (por sus bytes). */
function indexesOf(videos: Buffer[]): number[] {
  return videos.map((payload) => data.findIndex((unit) => unit.equals(unitOf(payload))));
}

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("hub H.264: keyframe y cuadros sueltos", () => {
  it("1. un cliente que se une recibe primero un keyframe: flag, reloj del servidor en big-endian y la unidad", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    rig.clock.t = 0x01020304;
    rig.feed(rig.children[0] as FakeChild, [0]);
    expect(a.videos).toHaveLength(1);
    const payload = a.videos[0] as Buffer;
    expect(payload[0]).toBe(0x01);
    expect(payload.subarray(1, 5)).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(unitOf(payload).equals(data[0] as Buffer)).toBe(true);
    expect(payload.length).toBe(H264_HEADER_SIZE + (data[0] as Buffer).length);
  });

  it("1b. los cuadros P llevan flags 0 y el reloj del momento en que se entregan", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.clock.t = 100;
    rig.feed(child, [0]);
    rig.clock.t = 133;
    rig.feed(child, [1]);
    expect(a.videos.map((payload) => payload[0])).toEqual([1, 0]);
    expect(a.videos.map((payload) => payload.readUInt32BE(1))).toEqual([100, 133]);
  });

  it("2. quien se une a mitad de GOP no recibe nada hasta el siguiente IDR; el primero recibe todo sin cortes", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, range(0, 4));
    rig.hub.subscribe(b, H);
    expect(rig.children).toHaveLength(1);
    rig.feed(child, range(5, 9));
    expect(b.videos).toHaveLength(0);
    rig.feed(child, range(10, 14));
    expect(indexesOf(b.videos)).toEqual(range(10, 14));
    expect(isKey(b.videos[0] as Buffer)).toBe(true);
    expect(indexesOf(a.videos)).toEqual(range(0, 14));
  });

  it("3. cliente lento: con backlog alto deja de recibir; al bajar sigue sin recibir P y retoma exactamente en el IDR siguiente", () => {
    rig = hubRig();
    const fast = makeSink();
    const slow = makeSink();
    rig.hub.subscribe(fast, H);
    rig.hub.subscribe(slow, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, [0, 1, 2]);
    expect(indexesOf(slow.videos)).toEqual([0, 1, 2]);
    slow.pending = MAX_BACKLOG_8M + 1;
    rig.feed(child, [3, 4]);
    expect(indexesOf(slow.videos)).toEqual([0, 1, 2]);
    slow.pending = 0;
    rig.feed(child, range(5, 9));
    expect(indexesOf(slow.videos)).toEqual([0, 1, 2]);
    rig.feed(child, range(10, 12));
    expect(indexesOf(slow.videos)).toEqual([0, 1, 2, 10, 11, 12]);
    expect(isKey(slow.videos[3] as Buffer)).toBe(true);
    expect(indexesOf(fast.videos)).toEqual(range(0, 12));
  });

  it("3b. el tope es estricto: backlog igual al tope todavía recibe; un byte más, no", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, [0]);
    a.pending = MAX_BACKLOG_8M;
    rig.feed(child, [1]);
    expect(a.videos).toHaveLength(2);
    a.pending = MAX_BACKLOG_8M + 1;
    rig.feed(child, [2]);
    expect(a.videos).toHaveLength(2);
  });

  it("3c. el tope sale del bitrate: con 1000 kbit/s es el mínimo de 64 KB, con 30000 es 937 500 bytes", () => {
    for (const [kbps, limit] of [
      [1000, 64 * 1024],
      [30_000, 937_500],
    ] as const) {
      rig = hubRig({ h264: { bitrateKbps: kbps } });
      const a = makeSink();
      rig.hub.subscribe(a, H);
      const child = rig.children[0] as FakeChild;
      rig.feed(child, [0]);
      a.pending = limit;
      rig.feed(child, [1]);
      expect(a.videos, `${kbps} kbps en el tope`).toHaveLength(2);
      a.pending = limit + 1;
      rig.feed(child, [2]);
      expect(a.videos, `${kbps} kbps pasado el tope`).toHaveLength(2);
      rig.hub.stop();
    }
  });

  it("3d. si el backlog sigue alto en el IDR, no lo recibe y espera al otro", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, [0, 1]);
    b.pending = MAX_BACKLOG_8M + 1;
    rig.feed(child, range(2, 10)); // el IDR 10 llega con el backlog alto
    expect(indexesOf(b.videos)).toEqual([0, 1]);
    b.pending = 0;
    rig.feed(child, range(11, 19));
    expect(indexesOf(b.videos)).toEqual([0, 1]);
    rig.feed(child, range(20, 21));
    expect(indexesOf(b.videos)).toEqual([0, 1, 20, 21]);
    expect(indexesOf(a.videos)).toEqual(range(0, 21));
  });

  it("3e. un cliente lento y permanente no relanza el codificador mientras lleguen keyframes", () => {
    rig = hubRig();
    const a = makeSink();
    const slow = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(slow, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, [0]);
    slow.pending = Number.POSITIVE_INFINITY;
    for (let gop = 0; gop < 6; gop++) {
      rig.feed(child, range(1 + gop * 10, 10 + gop * 10));
      vi.advanceTimersByTime(1000);
    }
    expect(rig.children).toHaveLength(1);
    expect(slow.videos).toHaveLength(1);
    expect(slow.states).toHaveLength(1);
  });

  it("4. resync: no llega ningún P hasta el IDR", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, range(0, 3));
    rig.hub.resync(a);
    rig.feed(child, range(4, 9));
    expect(indexesOf(a.videos)).toEqual(range(0, 3));
    rig.feed(child, range(10, 11));
    expect(indexesOf(a.videos)).toEqual([...range(0, 3), 10, 11]);
    expect(isKey(a.videos[4] as Buffer)).toBe(true);
  });

  it("4b. resync de uno no afecta a los demás", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, [0, 1]);
    rig.hub.resync(b);
    rig.feed(child, [2, 3]);
    expect(indexesOf(a.videos)).toEqual([0, 1, 2, 3]);
    expect(indexesOf(b.videos)).toEqual([0, 1]);
    expect(b.states).toHaveLength(1); // resync no responde
  });

  it("4c. resync sobre una captura JPEG, sin captura o de un sink desconocido no hace nada", () => {
    rig = hubRig();
    const j = makeSink();
    const stranger = makeSink();
    rig.hub.resync(stranger);
    rig.hub.subscribe(j, { monitor: 0 });
    rig.hub.resync(j);
    const child = rig.children[0] as FakeChild;
    child.write(jpegFrame(0));
    child.write(jpegFrame(1));
    expect(j.frames).toHaveLength(2);
    expect(j.states).toHaveLength(2); // el de subscribe y el del primer tamaño
    vi.advanceTimersByTime(60_000);
    expect(rig.children).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("4d. resync en ráfaga: un solo plazo armado, sin relanzar, y se retoma en el IDR", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, [0]);
    for (let i = 0; i < 1000; i++) rig.hub.resync(a);
    expect(vi.getTimerCount()).toBe(1);
    rig.feed(child, range(1, 9));
    vi.advanceTimersByTime(SCREEN_KEYFRAME_TIMEOUT_MS - 1);
    expect(rig.children).toHaveLength(1);
    rig.feed(child, [10]);
    expect(indexesOf(a.videos)).toEqual([0, 10]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("hub H.264: parámetros SPS/PPS", () => {
  const sps0 = analyzeUnit(data[0] as Buffer).sps as Buffer;
  const pps0 = analyzeUnit(data[0] as Buffer).pps as Buffer;

  it("5. un IDR sin SPS/PPS recibe los últimos vistos por delante", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, range(0, 3)); // aprende SPS y PPS
    rig.hub.subscribe(b, H);
    rig.feed(child, range(4, 9));
    put(child, withoutParams(data[10] as Buffer));
    const payload = b.videos[0] as Buffer;
    expect(isKey(payload)).toBe(true);
    // Los parámetros van después del AUD (ver 5b), no delante.
    expect(nalTypes(payload).sort((x, y) => x - y)).toEqual([5, 7, 8, 9]);
    // El que ya miraba lo recibe igual: es un keyframe completo.
    expect(nalTypes(a.videos.at(-1) as Buffer).sort((x, y) => x - y)).toEqual([5, 7, 8, 9]);
  });

  // Duda de diseño (src/screen.ts, deliverUnit): al anteponer SPS+PPS la unidad deja de
  // empezar por el AUD, y el protocolo dice que la unidad de acceso empieza con AUD
  // (H.264 7.4.1.2.3 también exige el AUD primero en la unidad).
  it("5b. un keyframe con parámetros repuestos sigue empezando por el AUD", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, [0]);
    put(child, withoutParams(data[10] as Buffer));
    expect(nalTypes(a.videos.at(-1) as Buffer)[0]).toBe(9);
  });

  it("5c. un IDR sin SPS/PPS y sin ninguno visto antes: nadie lo recibe y todos quedan esperando", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, H);
    const child = rig.children[0] as FakeChild;
    put(child, withoutParams(data[0] as Buffer));
    rig.feed(child, range(1, 9));
    expect(a.videos).toHaveLength(0);
    expect(b.videos).toHaveLength(0);
    // Siguen esperando: el próximo IDR completo les llega a los dos.
    rig.feed(child, [10, 11]);
    expect(indexesOf(a.videos)).toEqual([10, 11]);
    expect(indexesOf(b.videos)).toEqual([10, 11]);
  });

  it("6. un SPS que cambia a mitad: quien se une después recibe el nuevo, y un IDR sin parámetros lleva el nuevo", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, range(0, 9));
    const changed = withAlteredSps(data[10] as Buffer);
    const newSps = spsOf(changed) as Buffer;
    expect(newSps.equals(sps0)).toBe(false);
    put(child, changed);
    // Se une después del cambio, a mitad de GOP.
    const c = makeSink();
    rig.hub.subscribe(c, H);
    rig.feed(child, range(11, 19));
    expect(c.videos).toHaveLength(0);
    put(child, withoutParams(data[20] as Buffer));
    const payload = c.videos[0] as Buffer;
    expect(isKey(payload)).toBe(true);
    const sent = analyzeUnit(unitOf(payload));
    expect(sent.sps?.equals(newSps)).toBe(true);
    expect(unitOf(payload).includes(sps0)).toBe(false);
    // El que miraba desde el principio recibe el mismo keyframe.
    expect(analyzeUnit(unitOf(a.videos.at(-1) as Buffer)).sps?.equals(newSps)).toBe(true);
  });

  it("6b. el IDR que trae su propio SPS no se toca (no se le agrega el guardado)", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, [0]);
    put(child, withAlteredSps(data[10] as Buffer));
    expect(unitOf(a.videos[1] as Buffer).equals(withAlteredSps(data[10] as Buffer))).toBe(true);
  });
});

describe("hub H.264: unidades perdidas", () => {
  it("7. un keyframe perdido (más de 1 MB): nadie recibe los P que le siguen; todos retoman en el IDR siguiente", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, range(0, 9));
    const inflated = padTo(data[10] as Buffer, SCREEN_MAX_FRAME + 1000);
    put(child, inflated);
    rig.feed(child, range(11, 19));
    expect(indexesOf(a.videos)).toEqual(range(0, 9));
    expect(indexesOf(b.videos)).toEqual(range(0, 9));
    rig.feed(child, range(20, 22));
    expect(indexesOf(a.videos)).toEqual([...range(0, 9), 20, 21, 22]);
    expect(indexesOf(b.videos)).toEqual([...range(0, 9), 20, 21, 22]);
    expect(isKey(a.videos[10] as Buffer)).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(rig.children).toHaveLength(1);
  });

  it("7b. lo mismo cuando la unidad enorme llega en trozos (el corte la suelta a medio llegar)", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, range(0, 9));
    const inflated = Buffer.concat([padTo(data[10] as Buffer, 3 * SCREEN_MAX_FRAME), AUD]);
    for (let at = 0; at < inflated.length; at += 65_536) child.write(inflated.subarray(at, at + 65_536));
    rig.feed(child, range(11, 19));
    expect(indexesOf(a.videos)).toEqual(range(0, 9));
    rig.feed(child, [20]);
    expect(indexesOf(a.videos)).toEqual([...range(0, 9), 20]);
  });

  it("7c. una unidad de exactamente el tope (1 MB con su cabecera) sí se manda", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    put(child, padTo(data[0] as Buffer, SCREEN_MAX_FRAME - H264_HEADER_SIZE));
    expect(a.videos).toHaveLength(1);
    expect((a.videos[0] as Buffer).length).toBe(SCREEN_MAX_FRAME);
  });

  it("7d. un IDR sin SPS/PPS al que hay que anteponérselos y así pasa del tope: se pierde y todos esperan", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, range(0, 9)); // aprende los parámetros
    const bare = withoutParams(data[10] as Buffer);
    put(child, padTo(bare, SCREEN_MAX_FRAME - H264_HEADER_SIZE)); // cabe solo, pero con SPS+PPS no
    rig.feed(child, range(11, 12));
    expect(indexesOf(a.videos)).toEqual(range(0, 9));
    rig.feed(child, [20]);
    expect(indexesOf(a.videos).at(-1)).toBe(20);
  });

  it("7e. un 'cuadro' sin imagen (solo AUD, SEI o relleno entre dos AUD) no se manda ni cuenta como unidad", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    child.write(Buffer.concat([AUD, AUD, Buffer.from([0, 0, 1, 0x06, 1, 2]), AUD]));
    expect(a.videos).toHaveLength(0);
    // Sigue esperando el primer keyframe con el plazo del primer cuadro (5000), no el de 2000.
    vi.advanceTimersByTime(SCREEN_KEYFRAME_TIMEOUT_MS);
    expect(rig.children).toHaveLength(1);
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS - SCREEN_KEYFRAME_TIMEOUT_MS);
    expect(rig.children).toHaveLength(2);
  });
});

describe("hub H.264: sin keyframe a tiempo", () => {
  it("8. relanza una vez (spawn dos veces, el viejo recibe kill) y si tampoco llega, cae a JPEG con h264_stalled", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, H);
    const first = rig.children[0] as FakeChild;
    rig.feed(first, range(1, 5)); // solo cuadros P
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS - 1);
    expect(rig.children).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(rig.children).toHaveLength(2);
    expect(first.signals).toEqual(["SIGKILL"]);
    expect(rig.requests[1]).toEqual(rig.requests[0]);
    expect(a.states).toHaveLength(1); // relanzar no avisa a nadie
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS - 1);
    expect(rig.children).toHaveLength(2);
    vi.advanceTimersByTime(1);
    // Cae a JPEG: el segundo proceso muere y se lanza una captura JPEG.
    expect(rig.children).toHaveLength(3);
    expect((rig.children[1] as FakeChild).signals).toEqual(["SIGKILL"]);
    expect(rig.requests[2]).toMatchObject({ monitor: 0, codec: "jpeg" });
    for (const sink of [a, b]) {
      expect(sink.lastState).toMatchObject({ active: true, monitor: 0, codec: "jpeg", fallback: "h264_stalled" });
      expect(sink.lastState).not.toHaveProperty("bitrate");
      expect(sink.videos).toHaveLength(0);
    }
    // Los JPEG llegan a los dos desde el proceso nuevo.
    (rig.children[2] as FakeChild).write(jpegFrame(0));
    expect(a.frames).toHaveLength(1);
    expect(b.frames).toHaveLength(1);
    expect(a.lastState).toMatchObject({ width: 64, height: 48, codec: "jpeg", fallback: "h264_stalled" });
    vi.advanceTimersByTime(60_000);
    expect(rig.children).toHaveLength(3);
  });

  it("8b. con unidades ya entregadas el plazo es keyframeTimeoutMs (2000), no el del primer cuadro", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, [0]);
    const b = makeSink();
    rig.hub.subscribe(b, H); // espera un keyframe con el proceso ya sano
    vi.advanceTimersByTime(SCREEN_KEYFRAME_TIMEOUT_MS - 1);
    expect(rig.children).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(rig.children).toHaveLength(2);
  });

  it("8c. los plazos salen de las opciones", () => {
    rig = hubRig({ keyframeTimeoutMs: 100, firstKeyframeTimeoutMs: 300 });
    const a = makeSink();
    rig.hub.subscribe(a, H);
    vi.advanceTimersByTime(299);
    expect(rig.children).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(rig.children).toHaveLength(2);
    rig.feed(rig.children[1] as FakeChild, [0]);
    const b = makeSink();
    rig.hub.subscribe(b, H);
    vi.advanceTimersByTime(99);
    expect(rig.children).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(rig.children).toHaveLength(3);
  });

  it("8d. si tras el relanzamiento llega un keyframe, no hay fallback y el contador se reinicia", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS);
    expect(rig.children).toHaveLength(2);
    rig.feed(rig.children[1] as FakeChild, [0, 1]);
    expect(indexesOf(a.videos)).toEqual([0, 1]);
    vi.advanceTimersByTime(60_000);
    expect(rig.children).toHaveLength(2);
    expect(a.lastState).toMatchObject({ codec: "h264" });
    expect(a.lastState).not.toHaveProperty("fallback");

    // Un segundo atasco más tarde: vuelve a relanzar una vez antes de caer.
    const b = makeSink();
    rig.hub.subscribe(b, H);
    vi.advanceTimersByTime(SCREEN_KEYFRAME_TIMEOUT_MS - 1);
    expect(rig.children).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(rig.children).toHaveLength(3);
    expect(a.lastState).toMatchObject({ codec: "h264" });
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS);
    expect(rig.children).toHaveLength(4); // la captura JPEG
    expect(rig.requests[3]).toMatchObject({ codec: "jpeg" });
    expect(a.lastState).toMatchObject({ codec: "jpeg", fallback: "h264_stalled" });
    expect(b.lastState).toMatchObject({ codec: "jpeg", fallback: "h264_stalled" });
  });

  it("8e. un IDR sin SPS/PPS y sin parámetros previos tampoco es un keyframe: cuenta como atasco", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    put(rig.children[0] as FakeChild, withoutParams(data[0] as Buffer));
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS);
    expect(rig.children).toHaveLength(2);
    put(rig.children[1] as FakeChild, withoutParams(data[0] as Buffer));
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS);
    expect(a.lastState).toMatchObject({ codec: "jpeg", fallback: "h264_stalled" });
  });

  it("8f. si relanzar falla (no se puede armar el comando), cae a JPEG de una vez", () => {
    rig = hubRig();
    rig.failWith = (request, call) => (request.codec === "h264" && call === 1 ? new Error("no se pudo") : undefined);
    const a = makeSink();
    rig.hub.subscribe(a, H);
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS);
    expect(a.lastState).toMatchObject({ codec: "jpeg", fallback: "h264_stalled" });
    expect(rig.children).toHaveLength(2);
    expect((rig.children[0] as FakeChild).killed).toBe(true);
    expect(rig.requests.map((request) => request.codec)).toEqual(["h264", "jpeg"]);
  });
});

describe("hub H.264: muerte del codificador", () => {
  it("9. muere antes de la primera unidad: fallback h264_unavailable y los JPEG llegan por frame()", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    expect(a.lastState).toMatchObject({ active: true, codec: "h264", bitrate: 8000 });
    (rig.children[0] as FakeChild).die(1);
    expect(rig.children).toHaveLength(2);
    expect(rig.requests[1]).toMatchObject({ codec: "jpeg", monitor: 0, maxWidth: 1024, maxHeight: 768 });
    expect(a.lastState).toMatchObject({ active: true, monitor: 0, codec: "jpeg", fallback: "h264_unavailable" });
    expect(a.lastState).not.toHaveProperty("bitrate");
    (rig.children[1] as FakeChild).write(jpegFrame(0));
    (rig.children[1] as FakeChild).write(jpegFrame(1));
    expect(a.frames).toHaveLength(2);
    expect(a.lastState).toMatchObject({ width: 64, height: 48, fallback: "h264_unavailable" });
    expect(a.videos).toHaveLength(0);
    vi.advanceTimersByTime(60_000);
    expect(rig.children).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("9b. un error que no es ENOENT antes de la primera unidad también es h264_unavailable", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    (rig.children[0] as FakeChild).fail("EACCES");
    expect(a.lastState).toMatchObject({ active: true, codec: "jpeg", fallback: "h264_unavailable" });
  });

  it("9c. ENOENT: estado inactivo ffmpeg_missing, sin fallback ni más procesos", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    (rig.children[0] as FakeChild).fail("ENOENT");
    expect(a.lastState).toEqual({ active: false, monitor: null, width: 0, height: 0, fps: 0, quality: 0, error: "ffmpeg_missing" });
    expect(rig.children).toHaveLength(1);
    expect(rig.hub.activePids).toEqual([]);
    // Un exit que llega después no cambia nada.
    (rig.children[0] as FakeChild).die(1);
    expect(a.states).toHaveLength(2);
  });

  it("9d. si el comando de la captura JPEG de respaldo no se puede armar, el estado queda inactivo con ese código", () => {
    rig = hubRig();
    rig.failWith = (request) => (request.codec === "jpeg" ? new ScreenError("ffmpeg_missing", "no está") : undefined);
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, H);
    (rig.children[0] as FakeChild).die(1);
    for (const sink of [a, b]) {
      expect(sink.lastState).toMatchObject({ active: false, error: "ffmpeg_missing" });
      expect(sink.lastState).not.toHaveProperty("fallback");
    }
    expect(rig.children).toHaveLength(1);
    expect(rig.hub.activePids).toEqual([]);
  });

  it("9e. un error cualquiera al armar el JPEG de respaldo es capture_failed", () => {
    rig = hubRig();
    rig.failWith = (request) => (request.codec === "jpeg" ? new Error("raro") : undefined);
    const a = makeSink();
    rig.hub.subscribe(a, H);
    (rig.children[0] as FakeChild).die(1);
    expect(a.lastState).toMatchObject({ active: false, error: "capture_failed" });
  });

  it("10. muere después de entregar unidades: capture_failed inactivo, sin fallback", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, H);
    rig.feed(rig.children[0] as FakeChild, [0, 1]);
    (rig.children[0] as FakeChild).die(1);
    for (const sink of [a, b]) {
      expect(sink.lastState).toMatchObject({ active: false, monitor: null, error: "capture_failed" });
    }
    expect(rig.children).toHaveLength(1);
    expect(rig.hub.activePids).toEqual([]);
    vi.advanceTimersByTime(60_000);
    expect(rig.children).toHaveLength(1);
    // Pedirlo otra vez lanza un proceso nuevo (el hub no relanza solo).
    rig.hub.subscribe(a, H);
    expect(rig.children).toHaveLength(2);
  });

  it("10b. muere mientras alguien esperaba keyframe: igual capture_failed y no queda plazo vivo", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    rig.feed(rig.children[0] as FakeChild, [0]);
    const b = makeSink();
    rig.hub.subscribe(b, H);
    expect(vi.getTimerCount()).toBe(1);
    (rig.children[0] as FakeChild).die(1);
    expect(b.lastState).toMatchObject({ active: false, error: "capture_failed" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("11. datos, exit y error tardíos del proceso viejo (ya relanzado) se ignoran", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const [old] = rig.children as [FakeChild];
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS);
    expect(rig.children).toHaveLength(2);
    const fresh = rig.children[1] as FakeChild;
    rig.feed(old, range(0, 3));
    expect(a.videos).toHaveLength(0);
    old.die(1);
    old.fail("ENOENT");
    expect(rig.children).toHaveLength(2);
    expect(a.states).toHaveLength(1);
    // El nuevo sigue siendo el vigente.
    rig.feed(fresh, [0]);
    expect(indexesOf(a.videos)).toEqual([0]);
    expect(rig.hub.activePids).toEqual([fresh.pid]);
  });

  it("11b. datos y exit de un proceso que ya se mató por irse el último cliente se ignoran", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    rig.hub.unsubscribe(a);
    expect(child.signals.length).toBeGreaterThan(0);
    rig.feed(child, [0, 1]);
    child.die(1);
    expect(a.videos).toHaveLength(0);
    expect(a.states).toHaveLength(1);
    expect(rig.children).toHaveLength(1);
  });
});

describe("hub H.264: un proceso por captura", () => {
  it("12. dos sinks con la misma caja comparten un proceso", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, { ...H });
    expect(rig.children).toHaveLength(1);
    expect(rig.hub.activeMonitors).toEqual([0]);
  });

  it("12b. cajas distintas o fps distintos son procesos distintos; también otro monitor", () => {
    rig = hubRig();
    const sinks = [makeSink(), makeSink(), makeSink(), makeSink()];
    rig.hub.subscribe(sinks[0] as ReturnType<typeof makeSink>, H);
    rig.hub.subscribe(sinks[1] as ReturnType<typeof makeSink>, { ...H, width: 800, height: 600 });
    rig.hub.subscribe(sinks[2] as ReturnType<typeof makeSink>, { ...H, fps: 60 });
    rig.hub.subscribe(sinks[3] as ReturnType<typeof makeSink>, { ...H, monitor: 1 });
    expect(rig.children).toHaveLength(4);
    expect(rig.requests.map((request) => [request.monitor, request.maxWidth, request.maxHeight, request.fps])).toEqual([
      [0, 1440, 1080, 30],
      [0, 800, 600, 30],
      [0, 1440, 1080, 60],
      [1, 1440, 1080, 30],
    ]);
    expect(rig.hub.activeMonitors).toEqual([0, 0, 0, 1]);
  });

  it("12c. jpeg y h264 del mismo monitor son dos procesos; al irse el último de cada una se mata solo esa", () => {
    rig = hubRig();
    const j1 = makeSink();
    const j2 = makeSink();
    const h1 = makeSink();
    const h2 = makeSink();
    rig.hub.subscribe(j1, { monitor: 0 });
    rig.hub.subscribe(j2, { monitor: 0 });
    rig.hub.subscribe(h1, H);
    rig.hub.subscribe(h2, H);
    expect(rig.children).toHaveLength(2);
    const [jpegChild, h264Child] = rig.children as [FakeChild, FakeChild];
    expect(rig.requests.map((request) => request.codec)).toEqual(["jpeg", "h264"]);

    rig.hub.unsubscribe(h1);
    expect(h264Child.signals).toEqual([]);
    rig.hub.unsubscribe(h2);
    expect(h264Child.signals.length).toBeGreaterThan(0);
    expect(jpegChild.signals).toEqual([]);
    rig.hub.unsubscribe(j1);
    expect(jpegChild.signals).toEqual([]);
    rig.hub.unsubscribe(j2);
    expect(jpegChild.signals.length).toBeGreaterThan(0);
    expect(rig.hub.activePids).toEqual([]);
    expect(vi.getTimerCount()).toBeLessThanOrEqual(2); // solo los SIGKILL de gracia (ya no hacen nada)
  });

  it("12d. cambio en caliente h264 -> jpeg: se mata el H.264 y el sink recibe un estado JPEG sin codec", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(a, { monitor: 0 });
    expect((rig.children[0] as FakeChild).signals.length).toBeGreaterThan(0);
    expect(rig.children).toHaveLength(2);
    expect(a.lastState).toMatchObject({ active: true, monitor: 0, fps: 15, quality: 80 });
    expect(a.lastState).not.toHaveProperty("codec");
    expect(a.lastState).not.toHaveProperty("bitrate");
    // Lo que siga escribiendo el H.264 viejo ya no llega.
    rig.feed(rig.children[0] as FakeChild, [0]);
    expect(a.videos).toHaveLength(0);
    (rig.children[1] as FakeChild).write(jpegFrame(0));
    expect(a.frames).toHaveLength(1);
  });

  it("12e. cambio en caliente jpeg -> h264 y de caja: cada cambio mata el proceso anterior y arranca otro", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, { monitor: 0 });
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(a, { ...H, width: 800, height: 600 });
    expect(rig.children).toHaveLength(3);
    expect((rig.children[0] as FakeChild).signals.length).toBeGreaterThan(0);
    expect((rig.children[1] as FakeChild).signals.length).toBeGreaterThan(0);
    expect((rig.children[2] as FakeChild).signals).toEqual([]);
    expect(a.lastState).toMatchObject({ codec: "h264", width: 800, height: 600 });
    expect(rig.hub.activePids).toHaveLength(1);
  });

  it("12f. pedir otra vez lo mismo no relanza nada: solo repite el estado (y sigue esperando su keyframe)", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    rig.feed(rig.children[0] as FakeChild, [0, 1]);
    rig.hub.subscribe(a, H);
    expect(rig.children).toHaveLength(1);
    expect(a.states).toHaveLength(2);
    expect(a.states[1]).toEqual(a.states[0]);
    rig.feed(rig.children[0] as FakeChild, [2]);
    expect(indexesOf(a.videos)).toEqual([0, 1, 2]);
  });

  it("12g. las cajas del hub (options.h264) son las de un pedido que no trae width/height/fps", () => {
    rig = hubRig({ h264: { width: 1280, height: 720, fps: 24 } });
    const a = makeSink();
    rig.hub.subscribe(a, H);
    expect(rig.requests[0]).toMatchObject({ maxWidth: 1280, maxHeight: 720, fps: 24 });
    expect(a.lastState).toMatchObject({ width: 1280, height: 720, fps: 24 });
  });
});

describe("hub H.264: sin timers sueltos", () => {
  it("13. tras stop() no queda ningún timer que relance, y un subscribe responde capture_stopped", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, { monitor: 1 });
    rig.hub.stop();
    expect((rig.children[0] as FakeChild).signals).toEqual(["SIGKILL"]);
    expect((rig.children[1] as FakeChild).signals).toEqual(["SIGKILL"]);
    expect(a.lastState).toMatchObject({ active: false, error: "capture_stopped" });
    vi.advanceTimersByTime(120_000);
    expect(rig.children).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
    const c = makeSink();
    rig.hub.subscribe(c, H);
    expect(c.lastState).toMatchObject({ active: false, error: "capture_stopped" });
    expect(rig.children).toHaveLength(2);
    rig.hub.stop(); // idempotente
  });

  it("13b. tras irse el último no queda un timer que relance, aunque estuviera esperando un keyframe", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    expect(vi.getTimerCount()).toBe(1);
    rig.hub.unsubscribe(a);
    vi.advanceTimersByTime(120_000);
    expect(rig.children).toHaveLength(1);
    expect(a.states).toHaveLength(1);
  });

  it("13c. el timer también se cancela cuando se va el único que esperaba, aunque haya otros sanos", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.feed(rig.children[0] as FakeChild, [0]);
    rig.hub.subscribe(b, H);
    rig.hub.unsubscribe(b);
    vi.advanceTimersByTime(120_000);
    expect(rig.children).toHaveLength(1); // el plazo se armó, pero nadie esperaba: no relanza
    expect(indexesOf(a.videos)).toEqual([0]);
  });

  it("13d. stop() tras relanzar mata solo el proceso vigente (el viejo ya estaba muerto) y no queda nada", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS);
    rig.hub.stop();
    expect((rig.children[1] as FakeChild).signals).toEqual(["SIGKILL"]);
    vi.advanceTimersByTime(120_000);
    expect(rig.children).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("hub H.264: state", () => {
  it("14. codec y bitrate: 8000 hasta 30 fps y 12000 por encima", () => {
    rig = hubRig();
    const cases: [number, number][] = [
      [1, 8000],
      [30, 8000],
      [31, 12_000],
      [60, 12_000],
    ];
    for (const [fps, kbps] of cases) {
      const sink = makeSink();
      rig.hub.subscribe(sink, { ...H, fps });
      expect(sink.lastState, `${fps} fps`).toEqual({
        active: true,
        monitor: 0,
        width: 1440,
        height: 1080,
        fps,
        quality: 80,
        codec: "h264",
        bitrate: kbps,
      });
      expect(rig.requests.at(-1)?.bitrateKbps).toBe(kbps);
    }
  });

  it("14b. options.h264.bitrateKbps manda sobre el bitrate por defecto, a cualquier fps", () => {
    rig = hubRig({ h264: { bitrateKbps: 5000 } });
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, { ...H, fps: 60 });
    expect(a.lastState).toMatchObject({ codec: "h264", bitrate: 5000 });
    expect(b.lastState).toMatchObject({ codec: "h264", bitrate: 5000 });
    expect(rig.requests.map((request) => request.bitrateKbps)).toEqual([5000, 5000]);
  });

  it("14c. width y height del estado son la caja pedida, no el tamaño del monitor", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, { ...H, width: 640, height: 360 });
    expect(a.lastState).toMatchObject({ width: 640, height: 360 });
    expect(rig.requests[0]).toMatchObject({ maxWidth: 640, maxHeight: 360 });
  });

  it("14d. los estados JPEG no traen codec ni bitrate ni fallback", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, { monitor: 0, fps: 20, quality: 50 });
    expect(a.lastState).toEqual({ active: true, monitor: 0, width: 0, height: 0, fps: 20, quality: 50 });
    (rig.children[0] as FakeChild).write(jpegFrame(0, 320, 200));
    expect(a.lastState).toEqual({ active: true, monitor: 0, width: 320, height: 200, fps: 20, quality: 50 });
    expect(rig.requests[0]).toMatchObject({ codec: "jpeg" });
    expect(rig.requests[0]).not.toHaveProperty("bitrateKbps");
  });

  it("14e. un pedido con codec jpeg explícito es JPEG: comparte captura con el que no lo dice", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, { monitor: 0 });
    rig.hub.subscribe(b, { monitor: 0, codec: "jpeg" });
    expect(rig.children).toHaveLength(1);
    expect(b.lastState).not.toHaveProperty("codec");
  });

  it("14f. el reloj de los frames se corta a 32 bits", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    rig.clock.t = 2 ** 32 + 7;
    rig.feed(rig.children[0] as FakeChild, [0]);
    expect((a.videos[0] as Buffer).readUInt32BE(1)).toBe(7);
  });
});

describe("hub H.264: revisión adversarial", () => {
  it("E1. un sink que se va dentro de su propio video(): los demás siguen recibiendo ese mismo cuadro", () => {
    rig = hubRig();
    const leaver = makeSink();
    const stayer = makeSink();
    rig.hub.subscribe(leaver, H);
    rig.hub.subscribe(stayer, H);
    leaver.onVideo = () => rig.hub.unsubscribe(leaver);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, [0, 1, 2]);
    expect(leaver.videos).toHaveLength(1);
    expect(indexesOf(stayer.videos)).toEqual([0, 1, 2]);
    expect(child.signals).toEqual([]); // el otro sigue mirando
  });

  it("E1b. el único sink se va dentro de su video(): el proceso se mata y no queda ningún plazo", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    a.onVideo = () => rig.hub.unsubscribe(a);
    const child = rig.children[0] as FakeChild;
    rig.feed(child, [0]);
    expect(child.signals.length).toBeGreaterThan(0);
    expect(rig.hub.activePids).toEqual([]);
    vi.advanceTimersByTime(120_000);
    expect(rig.children).toHaveLength(1);
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1); // solo el SIGKILL de gracia
  });

  it("E2. un sink que se va dentro de su propio state() inicial no deja ningún proceso", () => {
    rig = hubRig();
    const a = makeSink();
    a.onState = () => rig.hub.unsubscribe(a);
    rig.hub.subscribe(a, H);
    expect((rig.children[0] as FakeChild).signals.length).toBeGreaterThan(0);
    expect(rig.hub.activePids).toEqual([]);
    vi.advanceTimersByTime(120_000);
    expect(rig.children).toHaveLength(1);
  });

  it("E3. un sink que cambia a JPEG dentro de su video(): el otro no se entera y el H.264 sigue", () => {
    rig = hubRig();
    const switcher = makeSink();
    const stayer = makeSink();
    rig.hub.subscribe(switcher, H);
    rig.hub.subscribe(stayer, H);
    let once = true;
    switcher.onVideo = () => {
      if (!once) return;
      once = false;
      rig.hub.subscribe(switcher, { monitor: 0 });
    };
    const child = rig.children[0] as FakeChild;
    rig.feed(child, [0, 1, 2]);
    expect(switcher.videos).toHaveLength(1);
    expect(switcher.lastState).toMatchObject({ active: true, fps: 15 });
    expect(switcher.lastState).not.toHaveProperty("codec");
    expect(indexesOf(stayer.videos)).toEqual([0, 1, 2]);
    expect(rig.children).toHaveLength(2);
    expect(child.signals).toEqual([]);
  });

  it("E4. relanzamiento y unsubscribe: el último se va justo después de relanzar; el proceso nuevo muere y nada más corre", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS);
    expect(rig.children).toHaveLength(2);
    rig.hub.unsubscribe(a);
    expect((rig.children[1] as FakeChild).signals.length).toBeGreaterThan(0);
    rig.feed(rig.children[1] as FakeChild, [0]);
    expect(a.videos).toHaveLength(0);
    vi.advanceTimersByTime(120_000);
    expect(rig.children).toHaveLength(2);
    expect(a.states).toHaveLength(1);
  });

  it("E4b. un sink nuevo se suma justo después de relanzar: queda esperando en el proceso nuevo y cae a JPEG en el segundo plazo", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS);
    const b = makeSink();
    rig.hub.subscribe(b, H);
    expect(rig.children).toHaveLength(2);
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS);
    expect(a.lastState).toMatchObject({ codec: "jpeg", fallback: "h264_stalled" });
    expect(b.lastState).toMatchObject({ codec: "jpeg", fallback: "h264_stalled" });
  });

  it("E4c. cambio de caja mientras esperaba el keyframe: el plazo del proceso viejo no toca al nuevo", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS - 1000);
    rig.hub.subscribe(a, { ...H, width: 800, height: 600 });
    expect(rig.children).toHaveLength(2);
    vi.advanceTimersByTime(1000); // vence el plazo del viejo
    expect(rig.children).toHaveLength(2);
    vi.advanceTimersByTime(SCREEN_FIRST_KEYFRAME_TIMEOUT_MS - 1000);
    expect(rig.children).toHaveLength(3); // el relanzamiento es del nuevo
    expect(rig.requests[2]).toMatchObject({ maxWidth: 800, maxHeight: 600 });
  });

  it("E5. fallback cuando ya existía la captura JPEG de otro cliente: se suma a ella, sin proceso nuevo", () => {
    rig = hubRig();
    const j = makeSink();
    const h = makeSink();
    rig.hub.subscribe(j, { monitor: 0 });
    const jpegChild = rig.children[0] as FakeChild;
    jpegChild.write(jpegFrame(0, 320, 200));
    rig.hub.subscribe(h, H);
    (rig.children[1] as FakeChild).die(1);
    expect(rig.children).toHaveLength(2);
    expect(h.lastState).toMatchObject({ active: true, codec: "jpeg", fallback: "h264_unavailable", width: 320, height: 200 });
    for (const state of j.states) expect(state).not.toHaveProperty("fallback");
    jpegChild.write(jpegFrame(1, 320, 200));
    expect(j.frames).toHaveLength(2);
    expect(h.frames).toHaveLength(1);
    // Cada uno se va por separado: el proceso JPEG vive hasta que se va el último.
    rig.hub.unsubscribe(j);
    expect(jpegChild.signals).toEqual([]);
    rig.hub.unsubscribe(h);
    expect(jpegChild.signals.length).toBeGreaterThan(0);
  });

  it("E5b. con el JPEG de otro cliente, un cambio de tamaño avisa a los dos y el del fallback conserva su aviso", () => {
    rig = hubRig();
    const j = makeSink();
    const h = makeSink();
    rig.hub.subscribe(j, { monitor: 0 });
    rig.hub.subscribe(h, H);
    (rig.children[1] as FakeChild).die(1);
    (rig.children[0] as FakeChild).write(jpegFrame(0, 640, 360));
    expect(j.lastState).toMatchObject({ width: 640, height: 360 });
    expect(j.lastState).not.toHaveProperty("fallback");
    expect(h.lastState).toMatchObject({ width: 640, height: 360, fallback: "h264_unavailable" });
  });

  // BUG en src/screen.ts: fallBack() (l. 636-641) llama a attach() para cada cliente y attach()
  // (l. 493-510) no mira this.stopped. Si un state() llama a stop() en medio del reparto, los
  // clientes que faltan lanzan una captura JPEG nueva después de stop() y ese proceso queda vivo.
  it("E6. stop() durante el fallback (desde el state() del primero): no queda ningún proceso vivo", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, H);
    a.onState = (state) => {
      if (state.fallback) rig.hub.stop();
    };
    (rig.children[0] as FakeChild).die(1);
    // Los que ya habían terminado solos no reciben señal; los demás, sí.
    for (const child of rig.children) expect(child.exitCode !== null || child.signals.length > 0, `proceso ${child.pid}`).toBe(true);
    expect(rig.hub.activePids).toEqual([]);
    vi.advanceTimersByTime(120_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("E6b. stop() cuando ya cayó a JPEG: el proceso JPEG muere y los dos reciben capture_stopped", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, H);
    (rig.children[0] as FakeChild).die(1);
    rig.hub.stop();
    expect((rig.children[1] as FakeChild).signals).toEqual(["SIGKILL"]);
    for (const sink of [a, b]) expect(sink.lastState).toMatchObject({ active: false, error: "capture_stopped" });
    expect(rig.hub.activePids).toEqual([]);
  });

  it("E6c. el JPEG de respaldo muere solo: capture_failed y el respaldo no es pegajoso (pedir H.264 otra vez lo intenta de nuevo)", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    (rig.children[0] as FakeChild).die(1);
    (rig.children[1] as FakeChild).die(1);
    expect(a.lastState).toMatchObject({ active: false, error: "capture_failed" });
    expect(a.lastState).not.toHaveProperty("fallback");
    rig.hub.subscribe(a, H);
    expect(rig.requests.at(-1)).toMatchObject({ codec: "h264" });
    expect(a.lastState).toMatchObject({ active: true, codec: "h264" });
  });

  it("E6d. un sink en respaldo que vuelve a pedir H.264 deja el JPEG y reintenta el H.264", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    (rig.children[0] as FakeChild).die(1);
    expect(a.lastState).toMatchObject({ fallback: "h264_unavailable" });
    rig.hub.subscribe(a, H);
    expect(rig.children).toHaveLength(3);
    expect((rig.children[1] as FakeChild).signals.length).toBeGreaterThan(0);
    expect(a.lastState).toMatchObject({ active: true, codec: "h264" });
    expect(a.lastState).not.toHaveProperty("fallback");
  });

  it("E6e. un sink en respaldo que pide JPEG normal pierde el aviso de fallback", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    (rig.children[0] as FakeChild).die(1);
    rig.hub.subscribe(a, { monitor: 0 }); // misma captura JPEG: solo repite el estado
    expect(rig.children).toHaveLength(2);
    // Sigue marcado como respaldo: así es como el cliente sabe por qué recibe JPEG.
    expect(a.lastState).toMatchObject({ codec: "jpeg", fallback: "h264_unavailable" });
  });

  it("E7. dos cajas H.264 independientes: la muerte de una no toca a la otra", () => {
    rig = hubRig();
    const big = makeSink();
    const small = makeSink();
    rig.hub.subscribe(big, H);
    rig.hub.subscribe(small, { ...H, width: 800, height: 600 });
    (rig.children[0] as FakeChild).die(1);
    expect(big.lastState).toMatchObject({ codec: "jpeg", fallback: "h264_unavailable" });
    expect(small.lastState).toMatchObject({ codec: "h264", width: 800 });
    rig.feed(rig.children[1] as FakeChild, [0, 1]);
    expect(indexesOf(small.videos)).toEqual([0, 1]);
    expect(big.videos).toHaveLength(0);
  });

  it("E8. una unidad sin AUD detrás no sale hasta que llega el AUD de la siguiente (un cuadro de retraso)", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    child.write(data[0] as Buffer);
    expect(a.videos).toHaveLength(0);
    child.write(data[1] as Buffer);
    expect(indexesOf(a.videos)).toEqual([0]);
    child.write(data[2] as Buffer);
    expect(indexesOf(a.videos)).toEqual([0, 1]);
  });

  it("E8b. un proceso que muere con una unidad a medias en el splitter: esa unidad no se manda", () => {
    rig = hubRig();
    const a = makeSink();
    rig.hub.subscribe(a, H);
    const child = rig.children[0] as FakeChild;
    child.write(data[0] as Buffer);
    child.write(data[1] as Buffer);
    child.write((data[2] as Buffer).subarray(0, 30));
    child.die(1);
    // El AUD de la unidad 2 entregó la 1; los 30 bytes de la 2 se quedan sin salir.
    expect(indexesOf(a.videos)).toEqual([0, 1]);
    expect(a.lastState).toMatchObject({ active: false, error: "capture_failed" });
  });

  it("E9. el stream byte a byte por el hub entrega los mismos payloads que de una vez", () => {
    const stream = Buffer.concat([...data, AUD]);
    rig = hubRig();
    const whole = makeSink();
    rig.hub.subscribe(whole, H);
    (rig.children[0] as FakeChild).write(stream);
    rig.hub.stop();

    rig = hubRig();
    const slow = makeSink();
    rig.hub.subscribe(slow, H);
    for (let at = 0; at < stream.length; at++) (rig.children[0] as FakeChild).write(stream.subarray(at, at + 1));
    expect(slow.videos).toHaveLength(30);
    expect(slow.videos.map((payload) => payload.toString("hex"))).toEqual(whole.videos.map((payload) => payload.toString("hex")));
    expect(indexesOf(slow.videos)).toEqual(range(0, 29));
    expect(slow.videos.flatMap((payload, i) => (isKey(payload) ? [i] : []))).toEqual(SAMPLE_IDRS);
  });

  it("E10. un sink con backlog infinito (socket muerto) nunca recibe vídeo y no frena a los demás", () => {
    rig = hubRig();
    const dead = makeSink();
    const live = makeSink();
    dead.pending = Number.POSITIVE_INFINITY;
    rig.hub.subscribe(dead, H);
    rig.hub.subscribe(live, H);
    rig.feed(rig.children[0] as FakeChild, range(0, 12));
    expect(dead.videos).toHaveLength(0);
    expect(indexesOf(live.videos)).toEqual(range(0, 12));
    rig.hub.unsubscribe(dead);
    expect(rig.children).toHaveLength(1);
  });

  it("E11. el cuadro lo reciben en el orden en que se suscribieron, y cada uno lo recibe una sola vez", () => {
    rig = hubRig();
    const order: string[] = [];
    const sinks = ["a", "b", "c"].map((name) => {
      const sink = makeSink();
      sink.onVideo = () => order.push(name);
      return sink;
    });
    for (const sink of sinks) rig.hub.subscribe(sink, H);
    rig.feed(rig.children[0] as FakeChild, [0]);
    expect(order).toEqual(["a", "b", "c"]);
  });

  it("E12. el payload es el mismo Buffer para todos (no se copia por cliente) y nadie lo recibe cambiado", () => {
    rig = hubRig();
    const a = makeSink();
    const b = makeSink();
    rig.hub.subscribe(a, H);
    rig.hub.subscribe(b, H);
    rig.feed(rig.children[0] as FakeChild, [0]);
    expect((a.videos[0] as Buffer).equals(b.videos[0] as Buffer)).toBe(true);
    expect(scanNals(unitOf(a.videos[0] as Buffer)).map((nal) => nal.type)).toEqual([9, 7, 8, 5]);
  });
});

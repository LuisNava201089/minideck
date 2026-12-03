// Piezas comunes de las pruebas de H.264: el stream de muestra cortado en
// unidades de acceso, constructores de unidades alteradas y un montaje del
// ScreenHub con procesos hijos falsos en memoria (sin ffmpeg ni sockets).
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { AnnexBSplitter, analyzeUnit, scanNals } from "../src/h264.ts";
import type { AccessUnit } from "../src/h264.ts";
import { ScreenError } from "../src/platform/screen.ts";
import type { CaptureRequest, Monitor, ScreenBackend } from "../src/platform/screen.ts";
import { H264_HEADER_SIZE, ScreenHub } from "../src/screen.ts";
import type { ScreenHubOptions, ScreenSink, ScreenState } from "../src/screen.ts";
import { fakeJpeg } from "./fixtures/fake-jpeg.ts";

export const SAMPLE_PATH = join(import.meta.dirname, "fixtures", "sample.h264");
export const SAMPLE_UNITS = 30;
/** Unidades del sample que traen un IDR (con AUD+SPS+PPS+IDR). */
export const SAMPLE_IDRS = [0, 10, 20];

export function readSample(): Buffer {
  return readFileSync(SAMPLE_PATH);
}

/** AUD de 4 bytes de código de inicio: cierra la unidad anterior sin ser una imagen. */
export const AUD = Buffer.from([0, 0, 0, 1, 0x09, 0x10]);
const START4 = Buffer.from([0, 0, 0, 1]);

/** Corta un stream Annex-B en unidades (la última se completa con un AUD suelto). */
export function splitUnits(stream: Buffer): AccessUnit[] {
  const units: AccessUnit[] = [];
  const splitter = new AnnexBSplitter(Number.MAX_SAFE_INTEGER, (unit) => units.push(unit));
  splitter.push(stream);
  splitter.push(AUD);
  return units;
}

/** Las 30 unidades del sample, cada una con su AUD al principio. */
export function sampleUnits(): AccessUnit[] {
  return splitUnits(readSample());
}

/** Bytes crudos de cada unidad del sample. */
export function sampleData(): Buffer[] {
  return sampleUnits().map((unit) => unit.data);
}

/** Una unidad con solo los NALs que cumplan `keep`, con códigos de inicio de 4 bytes. */
export function rebuild(unit: Buffer, keep: (type: number, index: number) => boolean): Buffer {
  const parts: Buffer[] = [];
  scanNals(unit).forEach((nal, index) => {
    if (keep(nal.type, index)) parts.push(START4, unit.subarray(nal.start, nal.end));
  });
  return Buffer.concat(parts);
}

/** Sin SPS ni PPS (queda AUD+IDR). */
export function withoutParams(unit: Buffer): Buffer {
  return rebuild(unit, (type) => type !== 7 && type !== 8);
}

/** Cambia un byte del SPS (que no es el de cabecera): otro SPS, mismo largo. */
export function withAlteredSps(unit: Buffer, offset = 5): Buffer {
  const copy = Buffer.from(unit);
  const sps = scanNals(copy).find((nal) => nal.type === 7);
  if (!sps) throw new Error("la unidad no tiene SPS");
  copy[sps.start + offset] = (copy[sps.start + offset] as number) ^ 0x55;
  return copy;
}

/** Agrega un NAL de relleno (tipo 12) para que la unidad mida exactamente `total` bytes. */
export function padTo(unit: Buffer, total: number): Buffer {
  const fill = total - unit.length - START4.length - 1;
  if (fill < 0) throw new Error("la unidad ya pasa de ese tamaño");
  return Buffer.concat([unit, START4, Buffer.from([0x0c]), Buffer.alloc(fill, 0x55)]);
}

/** El SPS de una unidad, o null. */
export function spsOf(unit: Buffer): Buffer | null {
  return analyzeUnit(unit).sps;
}

/** Tipos de NAL de un payload 0x03 (sin la cabecera de 5 bytes). */
export function nalTypes(payload: Buffer): number[] {
  return scanNals(payload.subarray(H264_HEADER_SIZE)).map((nal) => nal.type);
}

export const isKey = (payload: Buffer): boolean => ((payload[0] as number) & 1) === 1;
export const unitOf = (payload: Buffer): Buffer => payload.subarray(H264_HEADER_SIZE);

// ---------------------------------------------------------------- proceso falso

export class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid: number;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  /** Señales recibidas por kill(), en orden. */
  readonly signals: string[] = [];

  constructor(pid: number) {
    super();
    this.pid = pid;
  }

  kill(signal: NodeJS.Signals | number = "SIGTERM"): boolean {
    this.signals.push(String(signal));
    // Como un proceso real: tras la señal ya no hay exitCode null.
    this.signalCode = typeof signal === "string" ? signal : "SIGTERM";
    return true;
  }

  /** Escribe en su stdout, de forma síncrona (sirve también para un proceso ya matado). */
  write(data: Buffer): void {
    this.stdout.emit("data", data);
  }

  /** Termina solo, como un ffmpeg que falla. */
  die(code = 1): void {
    this.exitCode = code;
    this.emit("exit", code, null);
  }

  fail(code: string): void {
    this.emit("error", Object.assign(new Error("fallo de prueba"), { code }));
  }

  /** Se mató con SIGKILL. */
  get killed(): boolean {
    return this.signals.includes("SIGKILL");
  }
}

// ---------------------------------------------------------------- sink falso

export interface TestSink extends ScreenSink {
  videos: Buffer[];
  frames: Buffer[];
  states: ScreenState[];
  /** Lo que devuelve backlog(). */
  pending: number;
  /** Se llama dentro de video() / state(), antes de anotar (para probar reentradas). */
  onVideo?: (payload: Buffer) => void;
  onState?: (state: ScreenState) => void;
  readonly lastState: ScreenState;
}

export function makeSink(): TestSink {
  const sink: TestSink = {
    videos: [],
    frames: [],
    states: [],
    pending: 0,
    frame(jpeg) {
      sink.frames.push(jpeg);
    },
    video(payload) {
      sink.videos.push(payload);
      sink.onVideo?.(payload);
    },
    backlog: () => sink.pending,
    state(state) {
      sink.states.push(state);
      sink.onState?.(state);
    },
    get lastState() {
      return sink.states[sink.states.length - 1] as ScreenState;
    },
  };
  return sink;
}

// ---------------------------------------------------------------- hub falso

export interface HubRig {
  hub: ScreenHub;
  /** Todos los procesos lanzados, en orden. */
  children: FakeChild[];
  /** Lo que se le pidió al backend, en orden. */
  requests: CaptureRequest[];
  /** El reloj que se estampa en los frames. */
  clock: { t: number };
  /** Si devuelve algo, captureCommand lanza eso para ese pedido. */
  failWith: (request: CaptureRequest, call: number) => unknown;
  /** Procesos por codec. */
  spawned(codec: "h264" | "jpeg"): FakeChild[];
  /** Escribe unidades (con un AUD detrás para que salgan ya) en el proceso. */
  feed(child: FakeChild, indexes: number[]): void;
}

const MONITORS: Monitor[] = [
  { index: 0, name: "Pantalla 1", width: 1920, height: 1080 },
  { index: 1, name: "Pantalla 2", width: 2560, height: 1440 },
];

export function hubRig(options: Partial<ScreenHubOptions> = {}): HubRig {
  const children: FakeChild[] = [];
  const requests: CaptureRequest[] = [];
  const clock = { t: 1000 };
  const data = sampleData();
  const rig: HubRig = {
    hub: undefined as unknown as ScreenHub,
    children,
    requests,
    clock,
    failWith: () => undefined,
    spawned: (codec) => children.filter((_, i) => requests[i]?.codec === codec || (codec === "jpeg" && requests[i]?.codec === undefined)),
    feed(child, indexes) {
      for (const i of indexes) child.write(Buffer.concat([data[i % SAMPLE_UNITS] as Buffer, AUD]));
    },
  };
  let calls = 0;
  const backend: ScreenBackend = {
    listMonitors: () => Promise.resolve(MONITORS),
    captureCommand(request) {
      const failure = rig.failWith(request, calls++);
      if (failure !== undefined) throw failure;
      requests.push(request);
      return { command: "ffmpeg-falso", args: [`#${requests.length}`] };
    },
  };
  rig.hub = new ScreenHub({
    backend,
    spawn: () => {
      const child = new FakeChild(1000 + children.length);
      children.push(child);
      return child as unknown as ChildProcess;
    },
    now: () => clock.t,
    keyframeTimeoutMs: 2000,
    firstKeyframeTimeoutMs: 5000,
    ...options,
  });
  return rig;
}

/** Un JPEG falso con cabecera válida para alimentar una captura JPEG. */
export function jpegFrame(seq: number, width = 64, height = 48): Buffer {
  return fakeJpeg({ monitor: 0, seq, width, height }, 300);
}

export { ScreenError };

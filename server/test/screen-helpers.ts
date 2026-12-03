// Piezas comunes de las pruebas del espejo de pantalla: un backend que lanza el
// ffmpeg falso, un cliente que entiende JPEG y un montaje servidor + hub.
import { spawn as nodeSpawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { FRAME_H264, FRAME_JPEG, FRAME_JSON, FrameParser, MAX_PAYLOAD, encodeJson } from "../src/framing.ts";
import { ScreenError } from "../src/platform/screen.ts";
import type { CaptureRequest, Monitor, ScreenBackend } from "../src/platform/screen.ts";
import { ScreenHub } from "../src/screen.ts";
import type { ScreenHubOptions, SpawnCapture } from "../src/screen.ts";
import { H264_FLAG_KEYFRAME, H264_HEADER_SIZE } from "../src/screen.ts";
import type { DeckServerOptions, ScreenFeed } from "../src/server.ts";
import { hello, startServer } from "./helpers.ts";
import type { Harness } from "./helpers.ts";
import { readFakeJpeg } from "./fixtures/fake-jpeg.ts";

export const FAKE_FFMPEG = join(import.meta.dirname, "fixtures", "fake-ffmpeg.ts");
/** Un ejecutable que no existe en ningún equipo. */
export const MISSING_EXECUTABLE = "ffmpeg-que-no-existe-minideck";

export const TWO_MONITORS: Monitor[] = [
  { index: 0, name: "Pantalla 1", width: 1920, height: 1080 },
  { index: 1, name: "Pantalla 2", width: 2560, height: 1440 },
];

export interface FakeBackendOptions {
  /** Modo del ffmpeg falso con JPEG (default frames); puede variar por monitor. */
  mode?: string | ((monitor: number) => string);
  /** Modo del ffmpeg falso cuando el pedido es H.264 (default play): ver fake-ffmpeg.ts. */
  h264Mode?: string;
  /** Bytes de relleno que el falso agrega a cada unidad H.264. */
  bloat?: number;
  /** Tamaño en bytes de cada JPEG falso. */
  size?: number;
  /** Fuerza los fps del falso (default: los del pedido). */
  fps?: number;
  /** Lista que devuelve listMonitors. */
  monitors?: Monitor[];
  /** listMonitors rechaza con esto. */
  listError?: unknown;
  /** El comando apunta a un ejecutable que no existe. */
  missing?: boolean;
  /** Si se da, cada captura escribe su pid en <pidDir>/ffmpeg-<n>.pid. */
  pidDir?: string;
  /** Argumentos extra para el falso (por ejemplo --die-after). */
  extraArgs?: string[];
}

export interface FakeBackend extends ScreenBackend {
  /** Cuántas veces se sondeó la lista. */
  listCalls: number;
  /** Cuántos comandos de captura se pidieron. */
  captureCalls: number;
}

export function fakeBackend(options: FakeBackendOptions = {}): FakeBackend {
  const monitors = options.monitors ?? TWO_MONITORS;
  const backend: FakeBackend = {
    listCalls: 0,
    captureCalls: 0,
    listMonitors() {
      backend.listCalls++;
      if (options.listError !== undefined) return Promise.reject(options.listError);
      return Promise.resolve(monitors);
    },
    captureCommand(request: CaptureRequest) {
      const n = backend.captureCalls++;
      if (options.missing) return { command: MISSING_EXECUTABLE, args: [] };
      const h264 = request.codec === "h264";
      const mode = h264
        ? (options.h264Mode ?? "play")
        : typeof options.mode === "function"
          ? options.mode(request.monitor)
          : (options.mode ?? "frames");
      const args = [
        FAKE_FFMPEG,
        "--codec",
        h264 ? "h264" : "jpeg",
        "--mode",
        mode,
        "--monitor",
        String(request.monitor),
        "--fps",
        String(options.fps ?? request.fps),
        "--size",
        String(options.size ?? 2048),
      ];
      if (h264 && options.bloat) args.push("--bloat", String(options.bloat));
      if (options.pidDir) args.push("--pidfile", join(options.pidDir, `ffmpeg-${n}.pid`));
      args.push(...(options.extraArgs ?? []));
      return { command: process.execPath, args };
    },
  };
  return backend;
}

/**
 * Lo que devuelve node cuando el ejecutable no existe: sin pid y con un
 * "error" ENOENT en el siguiente turno. Es falso porque la guarda de
 * test/setup/proceso-real.ts no deja lanzar nada que no sea node + fixtures.
 */
function missingChild(command: string): ChildProcess {
  const child = Object.assign(new EventEmitter(), {
    pid: undefined,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null,
    kill: () => false,
  });
  process.nextTick(() => {
    child.exitCode = -2;
    child.emit("error", Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT", syscall: `spawn ${command}`, path: command }));
  });
  return child as unknown as ChildProcess;
}

/** Igual que el spawn del hub, pero anota el pid de cada proceso lanzado. */
export function trackedSpawn(pids: number[]): SpawnCapture {
  return (command, args) => {
    if (command === MISSING_EXECUTABLE) return missingChild(command);
    const child = nodeSpawn(command, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    if (child.pid !== undefined) pids.push(child.pid);
    return child;
  };
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export interface JpegInfo {
  monitor: number;
  seq: number;
  size: number;
}

/** Un frame 0x03 ya abierto. */
export interface VideoFrame {
  keyframe: boolean;
  /** Reloj del servidor, en ms. */
  timestamp: number;
  /** La unidad de acceso Annex-B, sin la cabecera de 5 bytes. */
  data: Buffer;
}

export type ScreenEvent =
  | { kind: "json"; msg: Record<string, unknown> }
  | { kind: "jpeg"; info: JpegInfo | null }
  | { kind: "video"; frame: VideoFrame };

export interface ScreenClient {
  socket: Socket;
  sendJson(message: unknown): void;
  sendRaw(data: Buffer): void;
  /** Siguiente mensaje JSON, o null si la conexión se cerró antes. */
  nextJson(): Promise<Record<string, unknown> | null>;
  /** Siguiente JSON de ese tipo (los demás se quedan en la cola), o null si se cerró. */
  nextJsonOfType(type: string): Promise<Record<string, unknown> | null>;
  /** Siguiente JSON que cumpla la condición (los demás se quedan), o null si se cerró. */
  nextJsonWhere(pred: (msg: Record<string, unknown>) => boolean): Promise<Record<string, unknown> | null>;
  /** Siguiente JPEG completo, o null si se cerró. */
  nextJpeg(): Promise<Buffer | null>;
  /** Siguiente frame de vídeo H.264, o null si se cerró. */
  nextVideo(): Promise<VideoFrame | null>;
  /** Cada frame 0x03 recibido, en orden. */
  videos: VideoFrame[];
  readonly videoCount: number;
  /** Todo lo recibido, en el orden en que llegó (JSON, JPEG y vídeo mezclados). */
  events: ScreenEvent[];
  /** Metadatos de cada JPEG recibido. */
  jpegs: JpegInfo[];
  readonly jpegCount: number;
  readonly jsonCount: number;
  /** El JPEG más grande que llegó. */
  readonly maxJpegSize: number;
  /** No lee del socket hasta resume(). */
  pause(): void;
  resume(): void;
  /** Lee como mucho `bytesPerSecond` (null = sin límite). */
  setReadRate(bytesPerSecond: number | null): void;
  closed: Promise<void>;
  destroy(): void;
}

const READ_TICK_MS = 50;
/** Cuántos JPEG sin consumir se guardan como mucho (los metadatos no tienen tope). */
const JPEG_QUEUE_CAP = 500;

/** Un cliente que acepta frames JPEG además de JSON. No manda el hello: ver loginScreen. */
export function openScreenClient(port: number): Promise<ScreenClient> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    const parser = new FrameParser(MAX_PAYLOAD, [FRAME_JSON, FRAME_JPEG, FRAME_H264]);
    const jsonQueue: Record<string, unknown>[] = [];
    const jpegQueue: Buffer[] = [];
    const jsonWaiters: { pred: (msg: Record<string, unknown>) => boolean; done: (m: Record<string, unknown> | null) => void }[] = [];
    const jpegWaiters: ((jpeg: Buffer | null) => void)[] = [];
    const videoQueue: VideoFrame[] = [];
    const videoWaiters: ((frame: VideoFrame | null) => void)[] = [];
    const videos: VideoFrame[] = [];
    const events: ScreenEvent[] = [];
    const jpegs: JpegInfo[] = [];
    let jsonCount = 0;
    let maxJpegSize = 0;
    let ended = false;
    let paused = false;
    let rate: number | null = null;
    let timer: NodeJS.Timeout | undefined;

    const closed = new Promise<void>((done) => {
      socket.on("close", () => {
        ended = true;
        clearInterval(timer);
        for (const waiter of jsonWaiters.splice(0)) waiter.done(null);
        for (const waiter of jpegWaiters.splice(0)) waiter(null);
        for (const waiter of videoWaiters.splice(0)) waiter(null);
        done();
      });
    });

    const feed = (chunk: Buffer): void => {
      parser.push(chunk);
      for (let frame = parser.next(); frame !== null; frame = parser.next()) {
        if (frame.type === FRAME_JPEG) {
          const fake = readFakeJpeg(frame.payload);
          const info: JpegInfo = { monitor: fake?.monitor ?? -1, seq: fake?.seq ?? -1, size: frame.payload.length };
          maxJpegSize = Math.max(maxJpegSize, info.size);
          jpegs.push(info);
          events.push({ kind: "jpeg", info: fake ? info : null });
          const waiter = jpegWaiters.shift();
          if (waiter) waiter(frame.payload);
          else {
            jpegQueue.push(frame.payload);
            if (jpegQueue.length > JPEG_QUEUE_CAP) jpegQueue.shift();
          }
        } else if (frame.type === FRAME_H264) {
          const video: VideoFrame = {
            keyframe: ((frame.payload[0] as number) & H264_FLAG_KEYFRAME) !== 0,
            timestamp: frame.payload.readUInt32BE(1),
            data: frame.payload.subarray(H264_HEADER_SIZE),
          };
          videos.push(video);
          events.push({ kind: "video", frame: video });
          const waiter = videoWaiters.shift();
          if (waiter) waiter(video);
          else videoQueue.push(video);
        } else {
          const msg = JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>;
          jsonCount++;
          events.push({ kind: "json", msg });
          const at = jsonWaiters.findIndex((waiter) => waiter.pred(msg));
          if (at >= 0) jsonWaiters.splice(at, 1)[0]!.done(msg);
          else jsonQueue.push(msg);
        }
      }
    };

    // Lectura por "readable": permite pausar del todo o dosificar los bytes.
    socket.on("readable", () => {
      if (paused || rate !== null) return;
      for (let chunk = socket.read() as Buffer | null; chunk !== null; chunk = socket.read() as Buffer | null) feed(chunk);
    });
    const tick = (): void => {
      if (paused || rate === null) return;
      const chunk = socket.read(Math.max(1, Math.round((rate * READ_TICK_MS) / 1000))) as Buffer | null;
      if (chunk !== null) feed(chunk);
    };

    const nextJsonWhere = (pred: (msg: Record<string, unknown>) => boolean): Promise<Record<string, unknown> | null> => {
      const at = jsonQueue.findIndex(pred);
      if (at >= 0) return Promise.resolve(jsonQueue.splice(at, 1)[0] as Record<string, unknown>);
      if (ended) return Promise.resolve(null);
      return new Promise((done) => jsonWaiters.push({ pred, done }));
    };

    socket.on("error", () => {});
    socket.once("error", reject);
    socket.once("connect", () => {
      resolve({
        socket,
        sendJson: (message) => socket.write(encodeJson(message)),
        sendRaw: (data) => socket.write(data),
        nextJson: () => nextJsonWhere(() => true),
        nextJsonOfType: (type) => nextJsonWhere((msg) => msg.type === type),
        nextJsonWhere,
        nextJpeg: () => {
          const queued = jpegQueue.shift();
          if (queued) return Promise.resolve(queued);
          if (ended) return Promise.resolve(null);
          return new Promise((done) => jpegWaiters.push(done));
        },
        nextVideo: () => {
          const queued = videoQueue.shift();
          if (queued) return Promise.resolve(queued);
          if (ended) return Promise.resolve(null);
          return new Promise((done) => videoWaiters.push(done));
        },
        videos,
        get videoCount() {
          return videos.length;
        },
        events,
        jpegs,
        get jpegCount() {
          return jpegs.length;
        },
        get jsonCount() {
          return jsonCount;
        },
        get maxJpegSize() {
          return maxJpegSize;
        },
        pause() {
          paused = true;
        },
        resume() {
          paused = false;
          // Lo que ya estaba guardado en el stream no vuelve a avisar.
          socket.emit("readable");
        },
        setReadRate(bytesPerSecond) {
          rate = bytesPerSecond;
          clearInterval(timer);
          if (rate !== null) {
            timer = setInterval(tick, READ_TICK_MS);
            timer.unref();
          } else socket.emit("readable");
        },
        closed,
        destroy: () => socket.destroy(),
      });
    });
  });
}

/** Abre, manda el hello y espera el welcome. */
export async function loginScreen(port: number, token: string): Promise<ScreenClient> {
  const client = await openScreenClient(port);
  client.sendJson(hello(token));
  const welcome = await client.nextJson();
  if (welcome?.type !== "welcome") throw new Error(`se esperaba welcome y llegó ${JSON.stringify(welcome)}`);
  return client;
}

export interface Rig {
  harness: Harness;
  hub: ScreenHub;
  backend: FakeBackend;
  /** Pid de cada proceso de captura que se lanzó, vivo o no. */
  spawned: number[];
  /** Conexión autenticada (se cierra sola en close()). */
  connect(): Promise<ScreenClient>;
  /** Cierra clientes, hub y servidor; mata cualquier proceso que haya sobrado. */
  close(): Promise<void>;
}

export interface RigOptions {
  backend?: FakeBackendOptions;
  hub?: Partial<ScreenHubOptions>;
  server?: Partial<DeckServerOptions>;
  /** Lo que el servidor ve como espejo en lugar del hub (para observar a los sinks). */
  wrap?: (hub: ScreenHub) => ScreenFeed;
}

export async function startRig(options: RigOptions = {}): Promise<Rig> {
  const backend = fakeBackend(options.backend);
  const spawned: number[] = [];
  const hub = new ScreenHub({ backend, spawn: trackedSpawn(spawned), ...options.hub });
  const harness = await startServer({ screen: options.wrap ? options.wrap(hub) : hub, ...options.server });
  const clients: ScreenClient[] = [];
  return {
    harness,
    hub,
    backend,
    spawned,
    async connect() {
      const client = await loginScreen(harness.port, harness.token);
      clients.push(client);
      return client;
    },
    async close() {
      for (const client of clients) client.destroy();
      hub.stop();
      await harness.close();
      for (const pid of spawned) {
        if (pidAlive(pid)) {
          try {
            process.kill(pid);
          } catch {
            // ya murió
          }
        }
      }
    },
  };
}

export { ScreenError };

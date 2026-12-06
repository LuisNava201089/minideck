// Espejo de pantalla: un proceso de captura por monitor (y por formato de
// vídeo), repartido entre los clientes que lo pidieron. Nada de aquí depende
// del sistema operativo: el comando lo arma el ScreenBackend de src/platform/.
import { spawn as nodeSpawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { MAX_PAYLOAD } from "./framing.ts";
import { AnnexBSplitter, parameterSets, withParameterSets } from "./h264.ts";
import type { AccessUnit } from "./h264.ts";
import { ScreenError } from "./platform/screen.ts";
import type { CaptureRequest, Monitor, ScreenBackend, ScreenCodec, ScreenErrorCode } from "./platform/screen.ts";

export const SCREEN_MAX_WIDTH = 1024;
export const SCREEN_MAX_HEIGHT = 768;
export const SCREEN_DEFAULT_FPS = 15;
export const SCREEN_MAX_FPS = 30;
export const SCREEN_DEFAULT_QUALITY = 80;
/** Índice de monitor más alto que se acepta en un pedido. */
export const SCREEN_MAX_MONITOR = 15;
/** Un JPEG más grande que un frame del protocolo no se manda. */
export const SCREEN_MAX_FRAME = MAX_PAYLOAD;
/** Si la captura no terminó en este plazo tras pedírselo, se la mata a la fuerza. */
export const SCREEN_KILL_GRACE_MS = 2000;

/** H.264: caja por defecto (4:3, cerca del techo de 1080p del decodificador del A7). */
export const SCREEN_H264_WIDTH = 1440;
export const SCREEN_H264_HEIGHT = 1080;
export const SCREEN_H264_FPS = 30;
export const SCREEN_H264_MAX_FPS = 60;
export const SCREEN_H264_MIN_SIDE = 160;
export const SCREEN_H264_MAX_SIDE = 4096;
export const SCREEN_H264_MIN_KBPS = 1000;
export const SCREEN_H264_MAX_KBPS = 30_000;
/** Cabecera de un frame 0x03: [flags][reloj del servidor, 4 bytes]. */
export const H264_HEADER_SIZE = 5;
export const H264_FLAG_KEYFRAME = 0x01;
/** Con alguien esperando un keyframe, plazo para que el codificador entregue uno (2 GOP). */
export const SCREEN_KEYFRAME_TIMEOUT_MS = 2000;
/** El mismo plazo para un codificador recién lanzado, que además tiene que abrir la pantalla. */
export const SCREEN_FIRST_KEYFRAME_TIMEOUT_MS = 5000;
/** Vídeo sin salir que se le tolera a un cliente antes de descartarle hasta el próximo keyframe. */
export const SCREEN_BACKLOG_MS = 250;
export const SCREEN_MIN_BACKLOG = 64 * 1024;

/** Bitrate por defecto para WiFi: 8 Mbit/s hasta 30 fps, 12 por encima. */
export function defaultH264Kbps(fps: number): number {
  return fps > 30 ? 12_000 : 8000;
}

/** Reloj del servidor que viaja en cada frame 0x03 y en cada `pong`: ms, 32 bits. */
export function screenClock(): number {
  return Math.floor(performance.now()) >>> 0;
}

/** Lo que viaja en `screenState`. */
export interface ScreenState {
  active: boolean;
  monitor: number | null;
  /**
   * JPEG: tamaño de la imagen que se manda; 0 hasta que llega el primer frame.
   * H.264: la caja pedida; el tamaño real (que respeta el aspecto del monitor)
   * va en el SPS.
   */
  width: number;
  height: number;
  fps: number;
  quality: number;
  /** Solo si no es JPEG, o si es JPEG por un respaldo. Sin él, JPEG. */
  codec?: ScreenCodec;
  /** kbit/s del H.264. */
  bitrate?: number;
  /** Se pidió H.264 y se está mandando JPEG: por qué. */
  fallback?: ScreenFallback;
  error?: string;
}

/**
 * `h264_unavailable`: el codificador murió sin entregar nada (sin NVENC, o
 * ocupado). `h264_stalled`: dejó de entregar keyframes y relanzarlo no alcanzó.
 */
export type ScreenFallback = "h264_unavailable" | "h264_stalled";

export function inactiveScreen(error?: string): ScreenState {
  const state: ScreenState = { active: false, monitor: null, width: 0, height: 0, fps: 0, quality: 0 };
  if (error !== undefined) state.error = error;
  return state;
}

/** Quien recibe una captura (una conexión). */
export interface ScreenSink {
  /** Un JPEG completo. Quien lo recibe decide si lo manda o lo descarta. */
  frame(jpeg: Buffer): void;
  /**
   * El payload de un frame 0x03 (cabecera + unidad de acceso). Hay que
   * mandarlo: descartar uno suelto rompe todos los que siguen. El que decide
   * a quién se le corta es el hub, mirando backlog().
   */
  video(payload: Buffer): void;
  /** Bytes que este cliente todavía no terminó de recibir. */
  backlog(): number;
  state(state: ScreenState): void;
}

export interface ScreenRequest {
  monitor: number;
  /** Por defecto JPEG. */
  codec?: ScreenCodec;
  fps?: number;
  quality?: number;
  /** Caja del H.264: la imagen se achica hasta caber, sin deformarse. */
  width?: number;
  height?: number;
}

/** Código para el cliente: el de un ScreenError, o `capture_failed`. */
export function screenErrorCode(err: unknown): ScreenErrorCode {
  return err instanceof ScreenError ? err.code : "capture_failed";
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Lado de la caja de H.264: acotado y par. */
function clampSide(value: number): number {
  return clampInt(value, SCREEN_H264_MIN_SIDE, SCREEN_H264_MAX_SIDE) & ~1;
}

/**
 * Valida un `screen {action:"start"}`. `monitor` debe ser un índice entero;
 * `codec`, "jpeg" o "h264"; `fps`, `quality`, `width` y `height`, números
 * finitos, que se acotan a su rango. null si algo viene con otro tipo.
 */
export function parseScreenRequest(msg: Record<string, unknown>): ScreenRequest | null {
  const { monitor = 0, codec = "jpeg", fps, quality, width, height } = msg;
  if (typeof monitor !== "number" || !Number.isInteger(monitor) || monitor < 0 || monitor > SCREEN_MAX_MONITOR) {
    return null;
  }
  if (codec !== "jpeg" && codec !== "h264") return null;
  const request: ScreenRequest = { monitor };
  if (codec === "h264") request.codec = codec;
  if (fps !== undefined) {
    if (typeof fps !== "number" || !Number.isFinite(fps)) return null;
    request.fps = clampInt(fps, 1, codec === "h264" ? SCREEN_H264_MAX_FPS : SCREEN_MAX_FPS);
  }
  if (quality !== undefined) {
    if (typeof quality !== "number" || !Number.isFinite(quality)) return null;
    request.quality = clampInt(quality, 1, 100);
  }
  for (const [name, side] of [["width", width], ["height", height]] as const) {
    if (side === undefined) continue;
    if (typeof side !== "number" || !Number.isFinite(side)) return null;
    // La caja solo vale para H.264: el JPEG siempre va a 1024x768.
    if (codec === "h264") request[name] = clampSide(side);
  }
  return request;
}

const SOI = Buffer.from([0xff, 0xd8, 0xff]);
const EOI = Buffer.from([0xff, 0xd9]);

/**
 * Ancho y alto de un JPEG, leídos de su cabecera (segmento SOF). null si los
 * bytes no tienen forma de JPEG: sirve también para descartar basura.
 */
export function jpegSize(jpeg: Buffer): { width: number; height: number } | null {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null;
  let at = 2;
  while (at + 4 <= jpeg.length) {
    if (jpeg[at] !== 0xff) return null;
    const marker = jpeg[at + 1] as number;
    const length = jpeg.readUInt16BE(at + 2);
    if (length < 2) return null;
    // SOF0–SOF15, salvo DHT (C4), JPG (C8) y DAC (CC), que comparten el rango.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > jpeg.length) return null;
      const height = jpeg.readUInt16BE(at + 5);
      const width = jpeg.readUInt16BE(at + 7);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    // Empieza la imagen comprimida sin haber visto un SOF.
    if (marker === 0xda) return null;
    at += 2 + length;
  }
  return null;
}

/**
 * Corta un stream de JPEGs pegados (lo que escribe ffmpeg con image2pipe) en
 * imágenes sueltas, por sus marcadores de inicio (FFD8) y fin (FFD9). Dentro
 * de la imagen comprimida un FF siempre va seguido de 00, así que FFD9 solo
 * aparece al final.
 *
 * Lo que llega antes de un inicio se descarta. Una imagen que pasa de
 * `maxFrame` se descarta entera y se busca el inicio siguiente: nunca se
 * guardan más de `maxFrame` bytes.
 */
export class JpegSplitter {
  private pending: Buffer = Buffer.alloc(0);
  private inFrame = false;
  /** Desde dónde seguir buscando el fin: lo anterior ya se revisó. */
  private scanFrom = 0;
  private readonly maxFrame: number;
  private readonly onFrame: (jpeg: Buffer) => void;

  constructor(maxFrame: number, onFrame: (jpeg: Buffer) => void) {
    this.maxFrame = maxFrame;
    this.onFrame = onFrame;
  }

  /** Bytes guardados a la espera de más datos. */
  get buffered(): number {
    return this.pending.length;
  }

  push(chunk: Buffer): void {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    for (;;) {
      if (!this.inFrame) {
        const start = this.pending.indexOf(SOI);
        if (start < 0) {
          // Los 2 últimos bytes pueden ser el principio de un inicio partido.
          this.pending = Buffer.from(this.pending.subarray(Math.max(0, this.pending.length - 2)));
          return;
        }
        this.pending = this.pending.subarray(start);
        this.inFrame = true;
        this.scanFrom = 2;
      }
      const end = this.pending.indexOf(EOI, this.scanFrom);
      if (end < 0) {
        if (this.pending.length > this.maxFrame) {
          this.skipFrame(this.pending.length - 1);
          continue;
        }
        // El último byte puede ser el FF de un fin partido.
        this.scanFrom = Math.max(2, this.pending.length - 1);
        return;
      }
      const size = end + 2;
      if (size > this.maxFrame) {
        this.skipFrame(size);
        continue;
      }
      const jpeg = Buffer.from(this.pending.subarray(0, size));
      this.pending = this.pending.subarray(size);
      this.inFrame = false;
      this.onFrame(jpeg);
    }
  }

  /** Suelta los primeros `count` bytes y vuelve a buscar un inicio. */
  private skipFrame(count: number): void {
    this.pending = this.pending.subarray(count);
    this.inFrame = false;
  }
}

/** Lanza un proceso. Las pruebas lo cambian por un ffmpeg falso. */
export type SpawnCapture = (command: string, args: string[]) => ChildProcess;

const defaultSpawn: SpawnCapture = (command, args) =>
  // Sin shell. stdin cerrado: ffmpeg no espera teclas.
  nodeSpawn(command, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });

/** Ajustes del H.264 (`screen.h264` en la configuración). */
export interface H264Settings {
  width: number;
  height: number;
  fps: number;
  /** Sin él, defaultH264Kbps(fps). */
  bitrateKbps?: number;
}

export interface ScreenHubOptions {
  backend: ScreenBackend;
  fps?: number;
  quality?: number;
  h264?: Partial<H264Settings>;
  spawn?: SpawnCapture;
  /** Reloj que se estampa en cada frame de vídeo. */
  now?: () => number;
  keyframeTimeoutMs?: number;
  firstKeyframeTimeoutMs?: number;
  /** Nunca recibe rutas, argumentos ni salida de ffmpeg. */
  log?: (line: string) => void;
}

interface Capture {
  /** Clave en `captures`: monitor y, con H.264, también caja y fps. */
  key: string;
  monitor: number;
  codec: ScreenCodec;
  fps: number;
  quality: number;
  child: ChildProcess;
  subs: Set<ScreenSink>;
  width: number;
  height: number;
  /** Lo que se le pidió al backend (para relanzar). */
  request: CaptureRequest;
  // Solo H.264:
  bitrate: number;
  /** Clientes que no reciben nada hasta el próximo keyframe. */
  awaiting: Set<ScreenSink>;
  /** Último SPS+PPS visto, por si un IDR llega sin ellos. */
  params: Buffer | null;
  /** Unidades de acceso que entregó el proceso actual. */
  units: number;
  /** Veces seguidas que se relanzó el codificador sin que llegara un keyframe. */
  relaunches: number;
  keyTimer: NodeJS.Timeout | undefined;
  maxBacklog: number;
  /** Cuadros entregados (JPEG o unidades H.264) y la última marca de medida de fps. */
  frames: number;
  mark: { at: number; frames: number };
  measured: number | null;
}

/**
 * Reparte las capturas. Reglas:
 * - Un proceso por monitor y formato, sin importar cuántos clientes lo miren.
 * - Arranca con el primer cliente y se mata cuando se va el último.
 * - Si el proceso muere o no existe, sus clientes reciben un estado con el
 *   error y el servidor sigue. No se relanza solo.
 * - Tras stop() no vuelve a lanzar nada.
 *
 * H.264 además:
 * - Un cliente nuevo, uno que pidió resync y uno que se atrasó no reciben nada
 *   hasta el próximo keyframe (IDR con SPS y PPS): nunca un cuadro P suelto.
 * - Si hay alguien esperando y el codificador no entrega un keyframe a tiempo,
 *   se lo relanza una vez; si tampoco, esos clientes pasan a JPEG.
 * - Si el codificador muere sin haber entregado nada (no hay NVENC, o está
 *   ocupado), sus clientes pasan a JPEG.
 *
 * Todo es síncrono salvo list(): no hay ventana entre "se fue el último" y
 * "se mató el proceso".
 */
export class ScreenHub {
  private readonly backend: ScreenBackend;
  private readonly fps: number;
  private readonly quality: number;
  private readonly h264: H264Settings;
  private readonly spawn: SpawnCapture;
  private readonly now: () => number;
  private readonly keyframeTimeoutMs: number;
  private readonly firstKeyframeTimeoutMs: number;
  private readonly log: (line: string) => void;
  private readonly captures = new Map<string, Capture>();
  private readonly bySink = new Map<ScreenSink, Capture>();
  /** Clientes que pidieron H.264 y están recibiendo JPEG. */
  private readonly fallbacks = new Map<ScreenSink, ScreenFallback>();
  private monitors: Monitor[] | null = null;
  private probing: Promise<Monitor[]> | null = null;
  private stopped = false;

  constructor(options: ScreenHubOptions) {
    this.backend = options.backend;
    this.fps = options.fps ?? SCREEN_DEFAULT_FPS;
    this.quality = options.quality ?? SCREEN_DEFAULT_QUALITY;
    this.h264 = {
      width: options.h264?.width ?? SCREEN_H264_WIDTH,
      height: options.h264?.height ?? SCREEN_H264_HEIGHT,
      fps: options.h264?.fps ?? SCREEN_H264_FPS,
      bitrateKbps: options.h264?.bitrateKbps,
    };
    this.spawn = options.spawn ?? defaultSpawn;
    this.now = options.now ?? screenClock;
    this.keyframeTimeoutMs = options.keyframeTimeoutMs ?? SCREEN_KEYFRAME_TIMEOUT_MS;
    this.firstKeyframeTimeoutMs = options.firstKeyframeTimeoutMs ?? SCREEN_FIRST_KEYFRAME_TIMEOUT_MS;
    this.log = options.log ?? (() => {});
  }

  /** Procesos de captura vivos (para diagnóstico y pruebas). */
  get activePids(): number[] {
    return [...this.captures.values()].flatMap((capture) => (capture.child.pid === undefined ? [] : [capture.child.pid]));
  }

  /**
   * Estado del espejo para las métricas, leído de las capturas internas (sin
   * procesos nuevos). Con varias capturas vale la más vieja. `fps` son los
   * cuadros que de verdad salieron desde la lectura anterior; null hasta que
   * hay una ventana de medio segundo.
   */
  mirrorState(now: number = Date.now()): { live: boolean; fps: number | null; encoder: string | null } {
    const capture = this.captures.values().next().value;
    if (this.stopped || !capture) return { live: false, fps: null, encoder: null };
    const elapsed = now - capture.mark.at;
    if (elapsed >= 500) {
      capture.measured = Math.round(((capture.frames - capture.mark.frames) / elapsed) * 10_000) / 10;
      capture.mark = { at: now, frames: capture.frames };
    }
    return { live: true, fps: capture.measured, encoder: capture.codec };
  }

  /** Monitores con captura en curso (uno por captura: puede repetirse si hay dos formatos). */
  get activeMonitors(): number[] {
    return [...this.captures.values()].map((capture) => capture.monitor);
  }

  /**
   * Los monitores disponibles. Se sondea una vez y se recuerda; `refresh`
   * vuelve a sondear. Nunca hay dos sondeos a la vez: los pedidos que llegan
   * durante uno comparten su resultado.
   */
  list(refresh = false): Promise<Monitor[]> {
    if (this.stopped) return Promise.reject(new ScreenError("capture_stopped", "el servidor se está cerrando"));
    if (this.probing) return this.probing;
    if (this.monitors && !refresh) return Promise.resolve(this.monitors);
    const probing = Promise.resolve()
      .then(() => this.backend.listMonitors())
      .then((monitors) => {
        this.monitors = monitors;
        return monitors;
      })
      .finally(() => {
        this.probing = null;
      });
    this.probing = probing;
    return probing;
  }

  /**
   * `sink` empieza a recibir lo pedido y deja lo que estuviera mirando.
   * Siempre responde con un state(). Pedir otra vez lo mismo no relanza nada.
   * `fps` y `quality` del JPEG los fija quien arrancó la captura; los que se
   * suman después reciben los vigentes. Con H.264, caja y fps distintos son
   * otra captura.
   */
  subscribe(sink: ScreenSink, request: ScreenRequest): void {
    if (this.stopped) {
      sink.state(inactiveScreen("capture_stopped"));
      return;
    }
    const spec = this.resolve(request);
    const current = this.bySink.get(sink);
    if (current && current.key === spec.key) {
      sink.state(this.stateOf(current, sink));
      return;
    }
    // Cambio en caliente: baja del anterior antes de subir al nuevo.
    this.unsubscribe(sink);
    if (this.monitors && !this.monitors.some((monitor) => monitor.index === request.monitor)) {
      sink.state(inactiveScreen("no_monitor"));
      return;
    }
    this.attach(sink, spec);
  }

  /** `sink` deja de recibir. Si era el último de esa captura, se la mata. No avisa a `sink`. */
  unsubscribe(sink: ScreenSink): void {
    this.fallbacks.delete(sink);
    const capture = this.bySink.get(sink);
    if (!capture) return;
    this.bySink.delete(sink);
    capture.subs.delete(sink);
    capture.awaiting.delete(sink);
    if (capture.subs.size > 0) return;
    this.remove(capture, false);
    this.log(`pantalla ${capture.monitor}: captura detenida (nadie la mira)`);
  }

  /**
   * `sink` perdió el hilo del vídeo (su decodificador falló): no recibe nada
   * más hasta el próximo keyframe. Sin H.264 en curso no hace nada.
   */
  resync(sink: ScreenSink): void {
    const capture = this.bySink.get(sink);
    if (!capture || capture.codec !== "h264") return;
    this.await(capture, sink);
  }

  /** Mata todas las capturas ya y no lanza ninguna más. Idempotente. */
  stop(): void {
    this.stopped = true;
    for (const capture of [...this.captures.values()]) {
      this.remove(capture, true);
      this.dismiss(capture, "capture_stopped");
    }
  }

  /** Qué captura corresponde a un pedido, con los valores por defecto ya puestos. */
  private resolve(request: ScreenRequest): { key: string; request: CaptureRequest } {
    if (request.codec === "h264") {
      const fps = request.fps ?? this.h264.fps;
      const maxWidth = request.width ?? this.h264.width;
      const maxHeight = request.height ?? this.h264.height;
      return {
        key: `h264:${request.monitor}:${maxWidth}x${maxHeight}@${fps}`,
        request: {
          monitor: request.monitor,
          codec: "h264",
          fps,
          quality: this.quality,
          maxWidth,
          maxHeight,
          bitrateKbps: this.h264.bitrateKbps ?? defaultH264Kbps(fps),
        },
      };
    }
    return {
      key: `jpeg:${request.monitor}`,
      request: {
        monitor: request.monitor,
        codec: "jpeg",
        fps: request.fps ?? this.fps,
        quality: request.quality ?? this.quality,
        maxWidth: SCREEN_MAX_WIDTH,
        maxHeight: SCREEN_MAX_HEIGHT,
      },
    };
  }

  /** Suma `sink` a la captura de `spec`, lanzándola si no existe, y le manda su estado. */
  private attach(sink: ScreenSink, spec: { key: string; request: CaptureRequest }, fallback?: ScreenFallback): void {
    // stop() pudo llegar en medio de un respaldo a JPEG: ya no se lanza nada.
    if (this.stopped) {
      sink.state(inactiveScreen("capture_stopped"));
      return;
    }
    let capture = this.captures.get(spec.key);
    if (!capture) {
      try {
        capture = this.launch(spec.key, spec.request);
      } catch (err) {
        const code = screenErrorCode(err);
        this.log(`pantalla ${spec.request.monitor}: no se pudo iniciar la captura (${code})`);
        sink.state(inactiveScreen(code));
        return;
      }
    }
    capture.subs.add(sink);
    this.bySink.set(sink, capture);
    if (fallback) this.fallbacks.set(sink, fallback);
    if (capture.codec === "h264") this.await(capture, sink);
    sink.state(this.stateOf(capture, sink));
  }

  private stateOf(capture: Capture, sink: ScreenSink): ScreenState {
    const state: ScreenState = {
      active: true,
      monitor: capture.monitor,
      width: capture.width,
      height: capture.height,
      fps: capture.fps,
      quality: capture.quality,
    };
    if (capture.codec === "h264") {
      state.codec = "h264";
      state.bitrate = capture.bitrate;
    } else {
      const fallback = this.fallbacks.get(sink);
      if (fallback) {
        state.codec = "jpeg";
        state.fallback = fallback;
      }
    }
    return state;
  }

  private launch(key: string, request: CaptureRequest): Capture {
    const { command, args } = this.backend.captureCommand(request);
    const h264 = request.codec === "h264";
    const bitrate = h264 ? (request.bitrateKbps ?? defaultH264Kbps(request.fps)) : 0;
    const capture: Capture = {
      key,
      monitor: request.monitor,
      codec: h264 ? "h264" : "jpeg",
      fps: request.fps,
      quality: request.quality,
      child: this.spawn(command, args),
      subs: new Set(),
      // Del H.264 se informa la caja; del JPEG, el tamaño del primer cuadro.
      width: h264 ? request.maxWidth : 0,
      height: h264 ? request.maxHeight : 0,
      request,
      bitrate,
      awaiting: new Set(),
      params: null,
      units: 0,
      relaunches: 0,
      keyTimer: undefined,
      maxBacklog: Math.max(SCREEN_MIN_BACKLOG, Math.round((bitrate * 1000 * SCREEN_BACKLOG_MS) / 8000)),
      frames: 0,
      mark: { at: Date.now(), frames: 0 },
      measured: null,
    };
    this.captures.set(key, capture);
    this.wire(capture);
    this.log(`pantalla ${request.monitor}: captura iniciada (${capture.codec}, ${request.fps} fps)`);
    return capture;
  }

  /** Conecta la salida del proceso actual de `capture`. Lo de un proceso ya reemplazado se ignora. */
  private wire(capture: Capture): void {
    const child = capture.child;
    const current = (): boolean => capture.child === child && this.captures.get(capture.key) === capture;
    const splitter =
      capture.codec === "h264"
        ? new AnnexBSplitter(
            SCREEN_MAX_FRAME - H264_HEADER_SIZE,
            (unit) => {
              if (current()) this.deliverUnit(capture, unit);
            },
            () => {
              if (current()) this.unitLost(capture);
            },
          )
        : new JpegSplitter(SCREEN_MAX_FRAME, (jpeg) => {
            if (current()) this.deliver(capture, jpeg);
          });
    child.stdout?.on("data", (chunk: Buffer) => splitter.push(chunk));
    child.stdout?.on("error", () => {});
    // Hay que leer stderr para que el proceso no se trabe; su contenido puede
    // traer rutas, así que no se guarda ni se loguea.
    child.stderr?.on("error", () => {});
    child.stderr?.resume();
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (current()) this.ended(capture, err.code === "ENOENT" ? "ffmpeg_missing" : "capture_failed");
    });
    child.on("exit", () => {
      if (current()) this.ended(capture, "capture_failed");
    });
  }

  /** El proceso de la captura murió solo (o nunca arrancó). */
  private ended(capture: Capture, code: ScreenErrorCode): void {
    // Un codificador que muere sin haber entregado nada es que no pudo abrir
    // (sin NVENC, sesiones ocupadas): el JPEG no lo necesita.
    if (capture.codec === "h264" && capture.units === 0 && code !== "ffmpeg_missing") {
      this.fallBack(capture, "h264_unavailable");
      return;
    }
    this.remove(capture, true);
    this.log(`pantalla ${capture.monitor}: la captura terminó (${code})`);
    this.dismiss(capture, code);
  }

  /** Saca la captura del mapa y mata su proceso. Sus clientes quedan como estén. */
  private remove(capture: Capture, force: boolean): void {
    if (this.captures.get(capture.key) === capture) this.captures.delete(capture.key);
    clearTimeout(capture.keyTimer);
    capture.keyTimer = undefined;
    this.kill(capture.child, force);
  }

  /** Suelta a todos los clientes de una captura ya quitada y les avisa. */
  private dismiss(capture: Capture, code: ScreenErrorCode): void {
    const subs = this.release(capture);
    for (const sink of subs) sink.state(inactiveScreen(code));
  }

  /** Desvincula a los clientes de una captura ya quitada, sin avisarles. */
  private release(capture: Capture): ScreenSink[] {
    const subs = [...capture.subs];
    capture.subs.clear();
    capture.awaiting.clear();
    for (const sink of subs) {
      this.bySink.delete(sink);
      this.fallbacks.delete(sink);
    }
    return subs;
  }

  /** El H.264 no sirve: sus clientes pasan al JPEG del mismo monitor. */
  private fallBack(capture: Capture, reason: ScreenFallback): void {
    this.remove(capture, true);
    this.log(`pantalla ${capture.monitor}: H.264 no disponible (${reason}), se pasa a JPEG`);
    const spec = this.resolve({ monitor: capture.monitor });
    for (const sink of this.release(capture)) this.attach(sink, spec, reason);
  }

  private deliver(capture: Capture, jpeg: Buffer): void {
    const size = jpegSize(jpeg);
    // Sin cabecera de JPEG es basura: no se manda.
    if (!size) return;
    if (size.width !== capture.width || size.height !== capture.height) {
      capture.width = size.width;
      capture.height = size.height;
      for (const sink of [...capture.subs]) sink.state(this.stateOf(capture, sink));
    }
    capture.frames++;
    for (const sink of [...capture.subs]) sink.frame(jpeg);
  }

  private deliverUnit(capture: Capture, unit: AccessUnit): void {
    // Sin imagen (solo cabeceras o basura entre dos AUD) no hay nada que mandar.
    if (!unit.vcl) return;
    capture.units++;
    capture.frames++;
    if (unit.sps && unit.pps) capture.params = parameterSets(unit.sps, unit.pps);
    let data = unit.data;
    if (unit.idr && !(unit.sps && unit.pps)) {
      if (!capture.params) {
        // Un IDR que nadie puede abrir: tampoco sirven los cuadros que dependen de él.
        this.unitLost(capture);
        return;
      }
      data = withParameterSets(data, capture.params);
    }
    if (H264_HEADER_SIZE + data.length > SCREEN_MAX_FRAME) {
      this.unitLost(capture);
      return;
    }
    const header = Buffer.alloc(H264_HEADER_SIZE);
    header.writeUInt8(unit.idr ? H264_FLAG_KEYFRAME : 0, 0);
    header.writeUInt32BE(this.now() >>> 0, 1);
    const payload = Buffer.concat([header, data]);

    for (const sink of [...capture.subs]) {
      if (capture.awaiting.has(sink) && !unit.idr) continue;
      // Cliente lento: no se le junta vídeo. Se le corta aquí y retoma en un
      // keyframe, cuando ya haya recibido lo que tiene pendiente.
      if (sink.backlog() > capture.maxBacklog) {
        capture.awaiting.add(sink);
        continue;
      }
      capture.awaiting.delete(sink);
      sink.video(payload);
    }
    if (unit.idr) {
      // El codificador está sano. Quien siga esperando es por su propio atraso.
      capture.relaunches = 0;
      clearTimeout(capture.keyTimer);
      capture.keyTimer = undefined;
    }
    if (capture.awaiting.size > 0) this.armKeyTimer(capture);
  }

  /** Se perdió una unidad (pasaba del tope): los cuadros que siguen dependen de ella. */
  private unitLost(capture: Capture): void {
    for (const sink of capture.subs) capture.awaiting.add(sink);
    if (capture.awaiting.size > 0) this.armKeyTimer(capture);
  }

  private await(capture: Capture, sink: ScreenSink): void {
    capture.awaiting.add(sink);
    this.armKeyTimer(capture);
  }

  private armKeyTimer(capture: Capture): void {
    if (capture.keyTimer) return;
    const ms = capture.units === 0 ? this.firstKeyframeTimeoutMs : this.keyframeTimeoutMs;
    capture.keyTimer = setTimeout(() => {
      capture.keyTimer = undefined;
      this.keyframeOverdue(capture);
    }, ms);
    capture.keyTimer.unref();
  }

  /** Hay clientes esperando un keyframe y el codificador no lo entregó a tiempo. */
  private keyframeOverdue(capture: Capture): void {
    if (this.captures.get(capture.key) !== capture || capture.awaiting.size === 0) return;
    if (capture.relaunches >= 1) {
      this.fallBack(capture, "h264_stalled");
      return;
    }
    capture.relaunches++;
    this.log(`pantalla ${capture.monitor}: el codificador no entrega keyframes, se relanza`);
    this.kill(capture.child, true);
    try {
      const { command, args } = this.backend.captureCommand(capture.request);
      capture.child = this.spawn(command, args);
    } catch {
      this.fallBack(capture, "h264_stalled");
      return;
    }
    capture.units = 0;
    this.wire(capture);
    this.unitLost(capture);
  }

  private kill(child: ChildProcess, force: boolean): void {
    child.stdout?.destroy();
    child.stderr?.destroy();
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (force) {
      child.kill("SIGKILL");
      return;
    }
    // En Windows kill() ya es terminante. En los demás es SIGTERM: si el
    // proceso lo ignora, se insiste.
    child.kill();
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, SCREEN_KILL_GRACE_MS).unref();
  }
}

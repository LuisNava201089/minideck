// Espejo de pantalla: un proceso de captura por monitor, repartido entre los
// clientes que lo pidieron. Nada de aquí depende del sistema operativo: el
// comando lo arma el ScreenBackend de src/platform/.
import { spawn as nodeSpawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { MAX_PAYLOAD } from "./framing.ts";
import { ScreenError } from "./platform/screen.ts";
import type { Monitor, ScreenBackend, ScreenErrorCode } from "./platform/screen.ts";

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

/** Lo que viaja en `screenState`. */
export interface ScreenState {
  active: boolean;
  monitor: number | null;
  /** Tamaño de la imagen que se manda; 0 hasta que llega el primer frame. */
  width: number;
  height: number;
  fps: number;
  quality: number;
  error?: string;
}

export function inactiveScreen(error?: string): ScreenState {
  const state: ScreenState = { active: false, monitor: null, width: 0, height: 0, fps: 0, quality: 0 };
  if (error !== undefined) state.error = error;
  return state;
}

/** Quien recibe una captura (una conexión). */
export interface ScreenSink {
  /** Un JPEG completo. Quien lo recibe decide si lo manda o lo descarta. */
  frame(jpeg: Buffer): void;
  state(state: ScreenState): void;
}

export interface ScreenRequest {
  monitor: number;
  fps?: number;
  quality?: number;
}

/** Código para el cliente: el de un ScreenError, o `capture_failed`. */
export function screenErrorCode(err: unknown): ScreenErrorCode {
  return err instanceof ScreenError ? err.code : "capture_failed";
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Valida un `screen {action:"start"}`. `monitor` debe ser un índice entero;
 * `fps` y `quality`, números finitos, que se acotan a su rango. null si algo
 * viene con otro tipo.
 */
export function parseScreenRequest(msg: Record<string, unknown>): ScreenRequest | null {
  const { monitor = 0, fps, quality } = msg;
  if (typeof monitor !== "number" || !Number.isInteger(monitor) || monitor < 0 || monitor > SCREEN_MAX_MONITOR) {
    return null;
  }
  const request: ScreenRequest = { monitor };
  if (fps !== undefined) {
    if (typeof fps !== "number" || !Number.isFinite(fps)) return null;
    request.fps = clampInt(fps, 1, SCREEN_MAX_FPS);
  }
  if (quality !== undefined) {
    if (typeof quality !== "number" || !Number.isFinite(quality)) return null;
    request.quality = clampInt(quality, 1, 100);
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

export interface ScreenHubOptions {
  backend: ScreenBackend;
  fps?: number;
  quality?: number;
  spawn?: SpawnCapture;
  /** Nunca recibe rutas, argumentos ni salida de ffmpeg. */
  log?: (line: string) => void;
}

interface Capture {
  monitor: number;
  fps: number;
  quality: number;
  child: ChildProcess;
  subs: Set<ScreenSink>;
  width: number;
  height: number;
}

/**
 * Reparte las capturas. Reglas:
 * - Un proceso por monitor, sin importar cuántos clientes lo miren.
 * - Arranca con el primer cliente y se mata cuando se va el último.
 * - Si el proceso muere o no existe, sus clientes reciben un estado con el
 *   error y el servidor sigue. No se relanza solo.
 * - Tras stop() no vuelve a lanzar nada.
 *
 * Todo es síncrono salvo list(): no hay ventana entre "se fue el último" y
 * "se mató el proceso".
 */
export class ScreenHub {
  private readonly backend: ScreenBackend;
  private readonly fps: number;
  private readonly quality: number;
  private readonly spawn: SpawnCapture;
  private readonly log: (line: string) => void;
  private readonly captures = new Map<number, Capture>();
  private readonly bySink = new Map<ScreenSink, Capture>();
  private monitors: Monitor[] | null = null;
  private probing: Promise<Monitor[]> | null = null;
  private stopped = false;

  constructor(options: ScreenHubOptions) {
    this.backend = options.backend;
    this.fps = options.fps ?? SCREEN_DEFAULT_FPS;
    this.quality = options.quality ?? SCREEN_DEFAULT_QUALITY;
    this.spawn = options.spawn ?? defaultSpawn;
    this.log = options.log ?? (() => {});
  }

  /** Procesos de captura vivos (para diagnóstico y pruebas). */
  get activePids(): number[] {
    return [...this.captures.values()].flatMap((capture) => (capture.child.pid === undefined ? [] : [capture.child.pid]));
  }

  /** Monitores con captura en curso. */
  get activeMonitors(): number[] {
    return [...this.captures.keys()];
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
   * `sink` empieza a recibir el monitor pedido y deja el que estuviera
   * mirando. Siempre responde con un state(). Pedir otra vez el mismo monitor
   * no relanza nada. `fps` y `quality` los fija quien arrancó la captura; los
   * que se suman después reciben los vigentes.
   */
  subscribe(sink: ScreenSink, request: ScreenRequest): void {
    if (this.stopped) {
      sink.state(inactiveScreen("capture_stopped"));
      return;
    }
    const current = this.bySink.get(sink);
    if (current && current.monitor === request.monitor) {
      sink.state(this.stateOf(current));
      return;
    }
    // Cambio en caliente: baja del anterior antes de subir al nuevo.
    this.unsubscribe(sink);
    if (this.monitors && !this.monitors.some((monitor) => monitor.index === request.monitor)) {
      sink.state(inactiveScreen("no_monitor"));
      return;
    }
    let capture = this.captures.get(request.monitor);
    if (!capture) {
      try {
        capture = this.launch(request);
      } catch (err) {
        const code = screenErrorCode(err);
        this.log(`pantalla ${request.monitor}: no se pudo iniciar la captura (${code})`);
        sink.state(inactiveScreen(code));
        return;
      }
    }
    capture.subs.add(sink);
    this.bySink.set(sink, capture);
    sink.state(this.stateOf(capture));
  }

  /** `sink` deja de recibir. Si era el último de ese monitor, se mata la captura. No avisa a `sink`. */
  unsubscribe(sink: ScreenSink): void {
    const capture = this.bySink.get(sink);
    if (!capture) return;
    this.bySink.delete(sink);
    capture.subs.delete(sink);
    if (capture.subs.size > 0) return;
    this.captures.delete(capture.monitor);
    this.kill(capture.child, false);
    this.log(`pantalla ${capture.monitor}: captura detenida (nadie la mira)`);
  }

  /** Mata todas las capturas ya y no lanza ninguna más. Idempotente. */
  stop(): void {
    this.stopped = true;
    for (const capture of [...this.captures.values()]) {
      this.captures.delete(capture.monitor);
      this.kill(capture.child, true);
      this.dismiss(capture, "capture_stopped");
    }
  }

  private stateOf(capture: Capture): ScreenState {
    return {
      active: true,
      monitor: capture.monitor,
      width: capture.width,
      height: capture.height,
      fps: capture.fps,
      quality: capture.quality,
    };
  }

  private launch(request: ScreenRequest): Capture {
    const fps = request.fps ?? this.fps;
    const quality = request.quality ?? this.quality;
    const { command, args } = this.backend.captureCommand({
      monitor: request.monitor,
      fps,
      quality,
      maxWidth: SCREEN_MAX_WIDTH,
      maxHeight: SCREEN_MAX_HEIGHT,
    });
    const child = this.spawn(command, args);
    const capture: Capture = { monitor: request.monitor, fps, quality, child, subs: new Set(), width: 0, height: 0 };
    this.captures.set(request.monitor, capture);

    const splitter = new JpegSplitter(SCREEN_MAX_FRAME, (jpeg) => this.deliver(capture, jpeg));
    child.stdout?.on("data", (chunk: Buffer) => splitter.push(chunk));
    child.stdout?.on("error", () => {});
    // Hay que leer stderr para que el proceso no se trabe; su contenido puede
    // traer rutas, así que no se guarda ni se loguea.
    child.stderr?.on("error", () => {});
    child.stderr?.resume();
    child.on("error", (err: NodeJS.ErrnoException) => {
      this.fail(capture, err.code === "ENOENT" ? "ffmpeg_missing" : "capture_failed");
    });
    child.on("exit", () => this.fail(capture, "capture_failed"));
    this.log(`pantalla ${request.monitor}: captura iniciada (${fps} fps)`);
    return capture;
  }

  /** La captura murió sola (o nunca arrancó): avisa a quienes la miraban. */
  private fail(capture: Capture, code: ScreenErrorCode): void {
    // Una captura que ya se quitó (stop, último cliente) muere en silencio.
    if (this.captures.get(capture.monitor) !== capture) return;
    this.captures.delete(capture.monitor);
    this.kill(capture.child, true);
    this.log(`pantalla ${capture.monitor}: la captura terminó (${code})`);
    this.dismiss(capture, code);
  }

  /** Suelta a todos los clientes de una captura ya quitada y les avisa. */
  private dismiss(capture: Capture, code: ScreenErrorCode): void {
    const subs = [...capture.subs];
    capture.subs.clear();
    for (const sink of subs) this.bySink.delete(sink);
    for (const sink of subs) sink.state(inactiveScreen(code));
  }

  private deliver(capture: Capture, jpeg: Buffer): void {
    // Datos que ya estaban leídos cuando se quitó la captura.
    if (this.captures.get(capture.monitor) !== capture) return;
    const size = jpegSize(jpeg);
    // Sin cabecera de JPEG es basura: no se manda.
    if (!size) return;
    if (size.width !== capture.width || size.height !== capture.height) {
      capture.width = size.width;
      capture.height = size.height;
      for (const sink of [...capture.subs]) sink.state(this.stateOf(capture));
    }
    for (const sink of [...capture.subs]) sink.frame(jpeg);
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

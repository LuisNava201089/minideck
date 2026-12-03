// Puente con OBS Studio por obs-websocket v5. Lee obs.local.json (ignorado por
// git), se conecta en segundo plano con reintentos y mantiene un estado que el
// servidor reenvía a los clientes. La contraseña solo sale de este archivo
// hacia OBSWebSocket#connect: nunca a un log, a un error ni a un cliente.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileStep } from "./errors.ts";
import { EventSubscription, OBSWebSocket } from "obs-websocket-js/json";
import { ActionError } from "./actions.ts";
import { isObsName } from "./buttons.ts";
import type { ObsAction } from "./buttons.ts";

import { OBS_FILE } from "./data-files.ts";

export { OBS_FILE };
export const OBS_DEFAULT_HOST = "127.0.0.1";
export const OBS_DEFAULT_PORT = 4455;
/** Tope de escenas que se mandan al cliente. */
export const MAX_OBS_SCENES = 100;
/** Plazo de cada pedido a OBS. obs-websocket-js no tiene uno propio. */
export const OBS_CALL_TIMEOUT_MS = 5000;
/** Plazo para abrir el socket, recibir el Hello e identificarse. */
export const OBS_CONNECT_TIMEOUT_MS = 5000;
export const OBS_RETRY_MIN_MS = 1000;
export const OBS_RETRY_MAX_MS = 30_000;
/**
 * Lo más que se espera el evento final (iniciado/detenido) de una salida tras
 * pedir el cambio. Mientras tanto otro start/stop/toggle de esa salida es busy.
 */
export const OBS_TRANSITION_MS = 15_000;
/** Código de cierre de obs-websocket para contraseña incorrecta. */
export const OBS_AUTH_FAILED = 4009;

/** Alias de los inputs de audio por defecto de OBS (Ajustes → Audio). */
export const OBS_SPECIAL_INPUTS = ["mic1", "mic2", "mic3", "mic4", "desktop1", "desktop2"] as const;

const MAX_PASSWORD = 1024;
const HOST_RE = /^[A-Za-z0-9.-]{1,253}$/;

export interface ObsConfig {
  host: string;
  port: number;
  /** Vacía si OBS no pide autenticación. */
  password: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Lee obs.local.json. null si no existe (módulo apagado). Lanza Error si es
 * inválido; el mensaje nombra el campo pero nunca incluye valores: JSON.parse
 * de Node copia un trozo del texto en su mensaje y podría traer la contraseña.
 */
export function loadObsConfig(dir: string): ObsConfig | null {
  const file = join(dir, OBS_FILE);
  if (!existsSync(file)) return null;
  const text = fileStep("leer", OBS_FILE, () => readFileSync(file, "utf8"));
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new Error(`${OBS_FILE} no es JSON válido`);
  }
  if (!isRecord(raw)) throw new Error(`${OBS_FILE} debe ser un objeto`);
  const host = raw.host ?? OBS_DEFAULT_HOST;
  if (typeof host !== "string" || !HOST_RE.test(host)) {
    throw new Error(`${OBS_FILE}: "host" debe ser una IP o un nombre de equipo`);
  }
  const port = raw.port ?? OBS_DEFAULT_PORT;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${OBS_FILE}: "port" debe ser un entero entre 1 y 65535`);
  }
  const password = raw.password ?? "";
  if (typeof password !== "string" || password.length > MAX_PASSWORD) {
    throw new Error(`${OBS_FILE}: "password" debe ser texto`);
  }
  return { host, port, password };
}

/** Lo que recibe el cliente en cada obsState. */
export interface ObsState {
  connected: boolean;
  streaming: boolean;
  recording: boolean;
  paused: boolean;
  /** Escena de programa actual. */
  scene: string | null;
  /** En el orden de OBS (la de arriba primero), como mucho MAX_OBS_SCENES. */
  scenes: string[];
  /** Clave: el "input" de los botones mute-toggle ("@mic1" o un nombre). */
  muted: Record<string, boolean>;
}

/** Lo mínimo de OBSWebSocket que se usa. Las pruebas usan el real contra un OBS falso. */
export interface ObsSocket {
  connect(url: string, password?: string, params?: { rpcVersion: number; eventSubscriptions: number }): Promise<unknown>;
  disconnect(): Promise<void>;
  call(requestType: string, requestData?: Record<string, unknown>): Promise<unknown>;
  on(event: string, listener: (data: unknown) => void): unknown;
  removeAllListeners(): unknown;
}

export interface ObsBridgeOptions {
  config: ObsConfig;
  /** Inputs que siguen los botones mute-toggle ("@mic1" o nombres literales). */
  inputs?: string[];
  /** Nunca recibe la contraseña ni mensajes de error de OBS. */
  log?: (line: string) => void;
  createSocket?: () => ObsSocket;
  random?: () => number;
  retryMinMs?: number;
  retryMaxMs?: number;
  callTimeoutMs?: number;
  connectTimeoutMs?: number;
  transitionMs?: number;
}

type Phase = "idle" | "connecting" | "connected" | "waiting" | "stopped";
type Output = "stream" | "record";

/** Error de un pedido que OBS contestó con un código (requestStatus.code). */
class ObsRequestError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("obs rechazó el pedido");
    this.status = status;
  }
}

// Códigos de requestStatus de obs-websocket v5.
const OUTPUT_RUNNING = 500;
const OUTPUT_NOT_RUNNING = 501;
const OUTPUT_PAUSED = 502;
const OUTPUT_NOT_PAUSED = 503;
const RESOURCE_NOT_FOUND = 600;

const SUBSCRIPTIONS =
  EventSubscription.General | EventSubscription.Scenes | EventSubscription.Inputs | EventSubscription.Outputs;

function emptyState(): ObsState {
  return { connected: false, streaming: false, recording: false, paused: false, scene: null, scenes: [], muted: {} };
}

function field(data: unknown, name: string): unknown {
  return isRecord(data) ? data[name] : undefined;
}

/** Lista de escenas de GetSceneList / SceneListChanged, en el orden visible de OBS. */
function sceneNames(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const scenes = list
    .filter(isRecord)
    .map((item) => ({ name: item.sceneName, index: typeof item.sceneIndex === "number" ? item.sceneIndex : 0 }))
    .filter((item): item is { name: string; index: number } => isObsName(item.name));
  // OBS numera desde abajo: la escena de arriba en su lista tiene el índice mayor.
  scenes.sort((a, b) => b.index - a.index);
  return scenes.map((item) => item.name);
}

export class ObsBridge {
  private readonly config: ObsConfig;
  /** Cambia con setInputs (al guardar desde el panel). */
  private inputs: string[];
  private readonly log: (line: string) => void;
  private readonly createSocket: () => ObsSocket;
  private readonly random: () => number;
  private readonly retryMinMs: number;
  private readonly retryMaxMs: number;
  private readonly callTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly transitionMs: number;

  private phase: Phase = "idle";
  /** Cambia en cada conexión: los eventos y respuestas de una vieja se ignoran. */
  private epoch = 0;
  private socket: ObsSocket | null = null;
  private retryTimer: NodeJS.Timeout | undefined;
  private failures = 0;
  private warnedDown = false;
  private warnedAuth = false;

  private streaming = false;
  private recording = false;
  private paused = false;
  private scene: string | null = null;
  /** Todas las escenas (sin el tope de MAX_OBS_SCENES), para validar. */
  private scenes: string[] = [];
  /** "@mic1" → nombre real del input. */
  private specials = new Map<string, string>();
  /** Nombre real del input → muteado. Solo los que siguen los botones. */
  private mutes = new Map<string, boolean>();

  private readonly transitions = new Map<Output, NodeJS.Timeout>();
  /** Pedidos en vuelo: se rechazan todos si la conexión se cae. */
  private readonly inflight = new Set<(err: Error) => void>();
  /** Las acciones van de a una, en el orden en que llegaron. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<(state: ObsState) => void>();
  private lastEmitted = "";

  constructor(options: ObsBridgeOptions) {
    this.config = options.config;
    this.inputs = [...new Set(options.inputs ?? [])];
    this.log = options.log ?? (() => {});
    this.createSocket = options.createSocket ?? (() => new OBSWebSocket() as unknown as ObsSocket);
    this.random = options.random ?? Math.random;
    this.retryMinMs = options.retryMinMs ?? OBS_RETRY_MIN_MS;
    this.retryMaxMs = options.retryMaxMs ?? OBS_RETRY_MAX_MS;
    this.callTimeoutMs = options.callTimeoutMs ?? OBS_CALL_TIMEOUT_MS;
    this.connectTimeoutMs = options.connectTimeoutMs ?? OBS_CONNECT_TIMEOUT_MS;
    this.transitionMs = options.transitionMs ?? OBS_TRANSITION_MS;
  }

  /** Empieza a conectar en segundo plano. No lanza aunque OBS no esté. */
  start(): void {
    if (this.phase !== "idle") return;
    this.connect();
  }

  /** Corta la conexión y los reintentos. Definitivo. */
  async stop(): Promise<void> {
    if (this.phase === "stopped") return;
    this.phase = "stopped";
    this.epoch++;
    clearTimeout(this.retryTimer);
    this.clearTransitions();
    this.failInflight();
    const socket = this.socket;
    this.socket = null;
    if (socket) await this.close(socket);
  }

  get connected(): boolean {
    return this.phase === "connected";
  }

  current(): ObsState {
    const muted: Record<string, boolean> = {};
    for (const ref of this.inputs) {
      const name = this.resolveInput(ref);
      const value = name === undefined ? undefined : this.mutes.get(name);
      if (value !== undefined) muted[ref] = value;
    }
    return {
      connected: this.phase === "connected",
      streaming: this.streaming,
      recording: this.recording,
      paused: this.paused,
      scene: this.scene,
      scenes: this.scenes.slice(0, MAX_OBS_SCENES),
      muted,
    };
  }

  /** Avisa cada cambio real de estado. Devuelve cómo desuscribirse. */
  subscribe(listener: (state: ObsState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Cambia los inputs que se siguen (botones mute-toggle nuevos o borrados)
   * sin reconectar. Los nuevos se consultan a OBS y llegan en un obsState.
   */
  setInputs(inputs: string[]): void {
    const before = new Set(this.inputs.map((ref) => this.resolveInput(ref)));
    this.inputs = [...new Set(inputs)];
    for (const name of [...this.mutes.keys()]) if (!this.tracks(name)) this.mutes.delete(name);
    if (this.phase === "connected") {
      const epoch = this.epoch;
      for (const ref of this.inputs) {
        const name = this.resolveInput(ref);
        if (name !== undefined && !before.has(name)) void this.refreshOneMute(epoch, name);
      }
    }
    this.emit();
  }

  /** Ejecuta una acción de OBS. Lanza ActionError con un código seguro para el cliente. */
  run(action: ObsAction): Promise<void> {
    if (this.phase === "stopped") return Promise.reject(new ActionError("obs_off", "el módulo OBS está apagado"));
    if (this.phase !== "connected") return Promise.reject(disconnected());
    // El chequeo de busy es síncrono: dos toggles seguidos no pueden pasar los dos.
    const output = outputOf(action);
    if (output !== null && !isPauseOp(action)) {
      if (this.transitions.has(output)) return Promise.reject(new ActionError("busy", "OBS está cambiando esa salida"));
      if (this.alreadyThere(action)) return Promise.resolve();
      this.beginTransition(output);
    }
    const task = this.queue.then(() => this.perform(action));
    this.queue = task.catch(() => {});
    return task.catch((err: unknown) => {
      if (output !== null) this.endTransitionOnFailure(output, action);
      // Pedir lo que ya está (iniciar algo iniciado, pausar algo pausado) es ok.
      if (alreadyDone(err, action)) return;
      throw toActionError(err, action);
    });
  }

  // --- acciones ------------------------------------------------------------

  private alreadyThere(action: ObsAction): boolean {
    switch (action.op) {
      case "stream-start":
        return this.streaming;
      case "stream-stop":
        return !this.streaming;
      case "record-start":
        return this.recording;
      case "record-stop":
        return !this.recording;
      default:
        return false;
    }
  }

  private async perform(action: ObsAction): Promise<void> {
    if (this.phase !== "connected") throw disconnected();
    switch (action.op) {
      case "stream-start":
        return this.request("StartStream");
      case "stream-stop":
        return this.request("StopStream");
      case "stream-toggle":
        return this.request("ToggleStream");
      case "record-start":
        return this.request("StartRecord");
      case "record-stop":
        return this.request("StopRecord");
      case "record-toggle":
        return this.request("ToggleRecord");
      case "record-pause":
        return this.request("PauseRecord");
      case "record-resume":
        return this.request("ResumeRecord");
      case "record-pause-toggle":
        return this.request("ToggleRecordPause");
      case "scene": {
        // Contra la lista vigente: una escena renombrada o borrada no se pide.
        if (!this.scenes.includes(action.name)) throw new ActionError("scene_not_found", "la escena no existe");
        await this.request("SetCurrentProgramScene", { sceneName: action.name });
        return;
      }
      case "mute-toggle": {
        const name = this.resolveInput(action.input);
        if (name === undefined) throw new ActionError("input_not_found", "el input no existe");
        await this.request("ToggleInputMute", { inputName: name });
        return;
      }
    }
  }

  private beginTransition(output: Output): void {
    clearTimeout(this.transitions.get(output));
    // Si el evento final nunca llega, se libera solo.
    const timer = setTimeout(() => this.transitions.delete(output), this.transitionMs);
    timer.unref();
    this.transitions.set(output, timer);
  }

  private endTransition(output: Output): void {
    clearTimeout(this.transitions.get(output));
    this.transitions.delete(output);
  }

  /** El pedido falló: OBS no va a cambiar de estado, salvo que ya estuviera ahí. */
  private endTransitionOnFailure(output: Output, action: ObsAction): void {
    if (isPauseOp(action)) return;
    this.endTransition(output);
  }

  private clearTransitions(): void {
    for (const timer of this.transitions.values()) clearTimeout(timer);
    this.transitions.clear();
  }

  private resolveInput(ref: string): string | undefined {
    if (ref.startsWith("@")) return this.specials.get(ref);
    return ref;
  }

  // --- conexión ------------------------------------------------------------

  private connect(): void {
    if (this.phase === "stopped") return;
    this.phase = "connecting";
    const epoch = ++this.epoch;
    const socket = this.createSocket();
    this.socket = socket;
    socket.on("ConnectionClosed", (err) => this.onClosed(epoch, codeOf(err)));
    this.wireEvents(socket, epoch);

    const url = `ws://${this.config.host}:${this.config.port}`;
    const password = this.config.password === "" ? undefined : this.config.password;
    // Un OBS que acepta el TCP y nunca manda el Hello no puede colgar esto.
    const timer = setTimeout(() => this.onClosed(epoch, undefined), this.connectTimeoutMs);
    timer.unref();
    socket.connect(url, password, { rpcVersion: 1, eventSubscriptions: SUBSCRIPTIONS }).then(
      async () => {
        clearTimeout(timer);
        if (epoch !== this.epoch) return;
        try {
          await this.refresh(epoch);
        } catch {
          this.onClosed(epoch, undefined);
          return;
        }
        if (epoch !== this.epoch) return;
        this.phase = "connected";
        this.failures = 0;
        this.warnedDown = false;
        this.warnedAuth = false;
        this.log("OBS conectado");
        this.emit();
      },
      (err: unknown) => {
        clearTimeout(timer);
        this.onClosed(epoch, codeOf(err));
      },
    );
  }

  /** Única salida de una conexión: cierre, error, plazo vencido o refresh fallido. */
  private onClosed(epoch: number, code: number | undefined): void {
    if (epoch !== this.epoch || this.phase === "stopped") return;
    this.epoch++;
    const wasConnected = this.phase === "connected";
    const socket = this.socket;
    this.socket = null;
    this.phase = "waiting";
    if (socket) void this.close(socket);
    this.failInflight();
    this.clearTransitions();
    this.resetState();

    let delay: number;
    if (code === OBS_AUTH_FAILED) {
      if (!this.warnedAuth) this.log(`OBS rechazó la contraseña de ${OBS_FILE}; se reintenta cada ${Math.round(this.retryMaxMs / 1000)} s`);
      this.warnedAuth = true;
      this.warnedDown = true;
      delay = this.retryMaxMs;
    } else {
      if (wasConnected) {
        this.log("OBS se desconectó; se reintenta en segundo plano");
      } else if (!this.warnedDown) {
        this.log("OBS no responde (¿está abierto, con el servidor WebSocket activado?); se reintenta en segundo plano");
      }
      this.warnedDown = true;
      delay = this.backoff(this.failures++);
    }
    this.emit();
    this.retryTimer = setTimeout(() => this.connect(), delay);
    this.retryTimer.unref();
  }

  /** Espera exponencial con jitter: entre la mitad y el total del escalón. */
  private backoff(attempt: number): number {
    const step = Math.min(this.retryMaxMs, this.retryMinMs * 2 ** Math.min(attempt, 20));
    return Math.round(step / 2 + this.random() * (step / 2));
  }

  private async close(socket: ObsSocket): Promise<void> {
    try {
      await socket.disconnect();
    } catch {
      // Ya estaba cerrado.
    }
    socket.removeAllListeners();
  }

  private failInflight(): void {
    for (const fail of [...this.inflight]) fail(disconnected());
    this.inflight.clear();
  }

  private resetState(): void {
    this.streaming = false;
    this.recording = false;
    this.paused = false;
    this.scene = null;
    this.scenes = [];
    this.specials.clear();
    this.mutes.clear();
  }

  /**
   * Un pedido con plazo propio. Se rechaza con obs_disconnected si la conexión
   * se cae mientras espera (la librería dejaría la promesa colgada para siempre).
   */
  private request<T = unknown>(type: string, data?: Record<string, unknown>): Promise<T> {
    const socket = this.socket;
    if (!socket) return Promise.reject(disconnected());
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const finish = (): void => {
        done = true;
        clearTimeout(timer);
        this.inflight.delete(fail);
      };
      const fail = (err: Error): void => {
        if (done) return;
        finish();
        reject(err);
      };
      const timer = setTimeout(() => fail(new ActionError("obs_timeout", "OBS no respondió a tiempo")), this.callTimeoutMs);
      timer.unref();
      this.inflight.add(fail);
      socket.call(type, data).then(
        (value) => {
          if (done) return;
          finish();
          resolve(value as T);
        },
        (err: unknown) => {
          const status = codeOf(err);
          // Códigos de requestStatus (100+); los negativos son de transporte.
          fail(status !== undefined && status >= 100 && status < 1000 ? new ObsRequestError(status) : disconnected());
        },
      );
    });
  }

  /** Estado completo al conectar: nada se arrastra de una conexión anterior. */
  private async refresh(epoch: number): Promise<void> {
    const [stream, record, list, specials] = await Promise.all([
      this.request("GetStreamStatus"),
      this.request("GetRecordStatus"),
      this.request("GetSceneList"),
      this.request("GetSpecialInputs"),
    ]);
    if (epoch !== this.epoch) return;
    this.streaming = field(stream, "outputActive") === true;
    this.recording = field(record, "outputActive") === true;
    this.paused = this.recording && field(record, "outputPaused") === true;
    this.applySceneList(field(list, "scenes"), field(list, "currentProgramSceneName"));
    this.specials.clear();
    for (const alias of OBS_SPECIAL_INPUTS) {
      const name = field(specials, alias);
      if (isObsName(name)) this.specials.set(`@${alias}`, name);
    }
    await this.refreshMutes(epoch);
  }

  private async refreshMutes(epoch: number): Promise<void> {
    const names = new Set(this.inputs.map((ref) => this.resolveInput(ref)).filter((n): n is string => n !== undefined));
    for (const name of names) {
      try {
        const answer = await this.request("GetInputMute", { inputName: name });
        if (epoch !== this.epoch) return;
        const muted = field(answer, "inputMuted");
        if (typeof muted === "boolean") this.mutes.set(name, muted);
      } catch (err) {
        // Un input que no existe no corta la conexión; cualquier otro error sí.
        if (!(err instanceof ObsRequestError)) throw err;
      }
    }
  }

  private applySceneList(list: unknown, current?: unknown): void {
    this.scenes = sceneNames(list);
    if (current !== undefined) this.scene = isObsName(current) ? current : null;
  }

  private async refetchScenes(epoch: number): Promise<void> {
    try {
      const list = await this.request("GetSceneList");
      if (epoch !== this.epoch) return;
      this.applySceneList(field(list, "scenes"), field(list, "currentProgramSceneName"));
      this.emit();
    } catch {
      // Si la conexión se cayó, onClosed ya lo maneja.
    }
  }

  // --- eventos -------------------------------------------------------------

  private wireEvents(socket: ObsSocket, epoch: number): void {
    const on = (event: string, handler: (data: unknown) => void): void => {
      socket.on(event, (data) => {
        if (epoch !== this.epoch || this.phase === "stopped") return;
        handler(data);
        if (this.phase === "connected") this.emit();
      });
    };

    on("StreamStateChanged", (data) => {
      this.streaming = field(data, "outputActive") === true;
      this.trackTransition("stream", field(data, "outputState"));
    });
    on("RecordStateChanged", (data) => {
      const state = field(data, "outputState");
      this.recording = field(data, "outputActive") === true;
      if (state === "OBS_WEBSOCKET_OUTPUT_PAUSED") this.paused = true;
      else if (state === "OBS_WEBSOCKET_OUTPUT_RESUMED" || !this.recording) this.paused = false;
      this.trackTransition("record", state);
    });
    on("CurrentProgramSceneChanged", (data) => {
      const name = field(data, "sceneName");
      this.scene = isObsName(name) ? name : null;
    });
    on("SceneListChanged", (data) => this.applySceneList(field(data, "scenes")));
    on("SceneNameChanged", (data) => {
      const before = field(data, "oldSceneName");
      const after = field(data, "sceneName");
      if (typeof before !== "string") return;
      if (!isObsName(after)) {
        this.scenes = this.scenes.filter((name) => name !== before);
        if (this.scene === before) this.scene = null;
        return;
      }
      this.scenes = this.scenes.map((name) => (name === before ? after : name));
      if (this.scene === before) this.scene = after;
    });
    on("SceneCreated", () => void this.refetchScenes(epoch));
    on("SceneRemoved", (data) => {
      const name = field(data, "sceneName");
      this.scenes = this.scenes.filter((scene) => scene !== name);
      if (this.scene === name) this.scene = null;
      void this.refetchScenes(epoch);
    });
    on("InputMuteStateChanged", (data) => {
      const name = field(data, "inputName");
      const muted = field(data, "inputMuted");
      if (typeof name === "string" && typeof muted === "boolean" && this.tracks(name)) this.mutes.set(name, muted);
    });
    on("InputNameChanged", (data) => {
      const before = field(data, "oldInputName");
      const after = field(data, "inputName");
      if (typeof before !== "string" || !isObsName(after)) return;
      for (const [alias, name] of this.specials) if (name === before) this.specials.set(alias, after);
      const muted = this.mutes.get(before);
      this.mutes.delete(before);
      if (muted !== undefined && this.tracks(after)) this.mutes.set(after, muted);
    });
    on("InputRemoved", (data) => {
      const name = field(data, "inputName");
      if (typeof name !== "string") return;
      this.mutes.delete(name);
      for (const [alias, value] of this.specials) if (value === name) this.specials.delete(alias);
    });
    on("InputCreated", (data) => {
      const name = field(data, "inputName");
      if (typeof name === "string" && this.inputs.includes(name)) void this.refreshOneMute(epoch, name);
    });
  }

  /** true si algún botón mute-toggle apunta (hoy) a este input. */
  private tracks(name: string): boolean {
    return this.inputs.some((ref) => this.resolveInput(ref) === name);
  }

  private async refreshOneMute(epoch: number, name: string): Promise<void> {
    try {
      const answer = await this.request("GetInputMute", { inputName: name });
      const muted = field(answer, "inputMuted");
      if (epoch === this.epoch && typeof muted === "boolean") {
        this.mutes.set(name, muted);
        this.emit();
      }
    } catch {
      // Se reintenta en la próxima conexión.
    }
  }

  private trackTransition(output: Output, state: unknown): void {
    if (state === "OBS_WEBSOCKET_OUTPUT_STARTING" || state === "OBS_WEBSOCKET_OUTPUT_STOPPING") {
      this.beginTransition(output);
    } else if (state === "OBS_WEBSOCKET_OUTPUT_STARTED" || state === "OBS_WEBSOCKET_OUTPUT_STOPPED") {
      this.endTransition(output);
    }
  }

  private emit(): void {
    const state = this.current();
    const json = JSON.stringify(state);
    if (json === this.lastEmitted) return;
    this.lastEmitted = json;
    for (const listener of [...this.listeners]) {
      try {
        listener(state);
      } catch {
        // Un cliente roto no corta a los demás.
      }
    }
  }
}

function disconnected(): ActionError {
  return new ActionError("obs_disconnected", "OBS no está conectado");
}

function alreadyDone(err: unknown, action: ObsAction): boolean {
  if (!(err instanceof ObsRequestError)) return false;
  switch (action.op) {
    case "stream-start":
    case "record-start":
      return err.status === OUTPUT_RUNNING;
    case "stream-stop":
    case "record-stop":
      return err.status === OUTPUT_NOT_RUNNING;
    case "record-pause":
      return err.status === OUTPUT_PAUSED;
    case "record-resume":
      return err.status === OUTPUT_NOT_PAUSED;
    default:
      return false;
  }
}

/** Pausar o reanudar: no inician ni detienen la salida, así que no esperan transición. */
function isPauseOp(action: ObsAction): boolean {
  return action.op === "record-pause" || action.op === "record-resume" || action.op === "record-pause-toggle";
}

function outputOf(action: ObsAction): Output | null {
  if (action.op.startsWith("stream-")) return "stream";
  if (action.op.startsWith("record-")) return "record";
  return null;
}

function codeOf(err: unknown): number | undefined {
  const code = isRecord(err) || err instanceof Error ? (err as { code?: unknown }).code : undefined;
  return typeof code === "number" ? code : undefined;
}

/** Traduce a un código para el cliente. Nunca copia el texto que manda OBS. */
function toActionError(err: unknown, action: ObsAction): ActionError {
  if (err instanceof ActionError) return err;
  if (err instanceof ObsRequestError) {
    if (err.status === RESOURCE_NOT_FOUND) {
      if (action.op === "scene") return new ActionError("scene_not_found", "la escena no existe");
      if (action.op === "mute-toggle") return new ActionError("input_not_found", "el input no existe");
    }
    if (isPauseOp(action)) {
      if (err.status === OUTPUT_NOT_RUNNING) return new ActionError("not_recording", "no se está grabando");
    }
    return new ActionError("obs_failed", `OBS rechazó el pedido (${err.status})`);
  }
  return disconnected();
}


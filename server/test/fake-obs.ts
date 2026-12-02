// OBS falso: un servidor obs-websocket v5 mínimo (subprotocolo JSON) en
// 127.0.0.1 con puerto efímero. Implementa el saludo con autenticación
// SHA-256, los pedidos que usa ObsBridge y los eventos que escucha.
import { createHash, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

export interface FakeObsOptions {
  /** Vacía: sin autenticación. */
  password?: string;
  scenes?: string[];
  current?: string;
  inputs?: Record<string, boolean>;
  specials?: Partial<Record<"mic1" | "mic2" | "mic3" | "mic4" | "desktop1" | "desktop2", string | null>>;
  /** Cuánto tarda una salida en pasar de STARTING a STARTED (o STOPPING a STOPPED). */
  outputDelayMs?: number;
}

/** Qué hacer con un pedido: contestarlo normal, tragárselo o cortar la conexión. */
export type RequestHook = (type: string, data: Record<string, unknown>) => "answer" | "ignore" | "close" | void;

const OP = { Hello: 0, Identify: 1, Identified: 2, Event: 5, Request: 6, RequestResponse: 7 } as const;

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("base64");
}

export class FakeObs {
  readonly wss: WebSocketServer;
  port = 0;
  password: string;
  scenes: string[];
  current: string;
  inputs: Map<string, boolean>;
  specials: Record<string, string | null>;
  streaming = false;
  recording = false;
  paused = false;
  outputDelayMs: number;
  /** Pedidos recibidos, en orden (tipo y datos). */
  readonly requests: { type: string; data: Record<string, unknown> }[] = [];
  /** Cada Identify recibido (para comprobar que no viaja la contraseña en claro). */
  readonly identifies: Record<string, unknown>[] = [];
  /** Todo lo que llegó por el socket, en crudo. */
  readonly rawIn: string[] = [];
  hook: RequestHook = () => {};
  private readonly clients = new Set<WebSocket>();
  private readonly identified = new WeakSet<WebSocket>();
  private readonly timers = new Set<NodeJS.Timeout>();

  private constructor(wss: WebSocketServer, options: FakeObsOptions) {
    this.wss = wss;
    this.password = options.password ?? "";
    this.scenes = [...(options.scenes ?? ["Escena", "Juego", "Pausa"])];
    this.current = options.current ?? this.scenes[0] ?? "";
    this.inputs = new Map(Object.entries(options.inputs ?? { "Mic/Aux": false, "Audio del escritorio": false }));
    this.specials = {
      mic1: "Mic/Aux",
      mic2: null,
      mic3: null,
      mic4: null,
      desktop1: "Audio del escritorio",
      desktop2: null,
      ...options.specials,
    };
    this.outputDelayMs = options.outputDelayMs ?? 30;
  }

  static async start(options: FakeObsOptions = {}, port = 0): Promise<FakeObs> {
    const wss = new WebSocketServer({
      host: "127.0.0.1",
      port,
      handleProtocols: (protocols) => (protocols.has("obswebsocket.json") ? "obswebsocket.json" : false),
    });
    await new Promise<void>((resolve, reject) => {
      wss.once("listening", resolve);
      wss.once("error", reject);
    });
    const fake = new FakeObs(wss, options);
    fake.port = (wss.address() as AddressInfo).port;
    wss.on("connection", (socket) => fake.accept(socket));
    return fake;
  }

  /** Conexiones abiertas ahora mismo. */
  get connections(): number {
    return this.clients.size;
  }

  get identifiedCount(): number {
    let n = 0;
    for (const c of this.clients) if (this.identified.has(c)) n++;
    return n;
  }

  /** Simula que OBS se cierra: corta todas las conexiones. */
  dropAll(code = 1001): void {
    for (const client of this.clients) client.close(code, "OBS cerrado");
  }

  /** Corta todas las conexiones de golpe, sin cierre limpio (proceso que muere). */
  killAll(): void {
    for (const client of this.clients) client.terminate();
  }

  async stop(): Promise<void> {
    for (const timer of this.timers) clearTimeout(timer);
    this.killAll();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }

  emit(eventType: string, eventData: Record<string, unknown>): void {
    for (const client of this.clients) {
      if (this.identified.has(client)) client.send(JSON.stringify({ op: OP.Event, d: { eventType, eventIntent: 1, eventData } }));
    }
  }

  // --- cambios hechos "en OBS" (por la persona) ------------------------------

  renameScene(before: string, after: string): void {
    this.scenes = this.scenes.map((name) => (name === before ? after : name));
    if (this.current === before) this.current = after;
    this.emit("SceneNameChanged", { oldSceneName: before, sceneName: after, sceneUuid: "x" });
  }

  removeScene(name: string): void {
    this.scenes = this.scenes.filter((scene) => scene !== name);
    this.emit("SceneRemoved", { sceneName: name, sceneUuid: "x", isGroup: false });
    this.emit("SceneListChanged", { scenes: this.sceneList() });
    if (this.current === name) {
      this.current = this.scenes[0] ?? "";
      this.emit("CurrentProgramSceneChanged", { sceneName: this.current, sceneUuid: "x" });
    }
  }

  setMute(input: string, muted: boolean): void {
    this.inputs.set(input, muted);
    this.emit("InputMuteStateChanged", { inputName: input, inputUuid: "x", inputMuted: muted });
  }

  renameInput(before: string, after: string): void {
    const value = this.inputs.get(before) ?? false;
    this.inputs.delete(before);
    this.inputs.set(after, value);
    for (const key of Object.keys(this.specials)) if (this.specials[key] === before) this.specials[key] = after;
    this.emit("InputNameChanged", { oldInputName: before, inputName: after, inputUuid: "x" });
  }

  // --- protocolo -------------------------------------------------------------

  private sceneList(): { sceneName: string; sceneIndex: number; sceneUuid: string }[] {
    // Como OBS: índice 0 = la de abajo.
    const n = this.scenes.length;
    return this.scenes.map((sceneName, i) => ({ sceneName, sceneIndex: n - 1 - i, sceneUuid: `u${i}` }));
  }

  private accept(socket: WebSocket): void {
    this.clients.add(socket);
    socket.on("close", () => this.clients.delete(socket));
    socket.on("error", () => {});
    const challenge = randomBytes(16).toString("base64");
    const salt = randomBytes(16).toString("base64");
    const hello: Record<string, unknown> = { obsWebSocketVersion: "5.5.0", rpcVersion: 1 };
    if (this.password !== "") hello.authentication = { challenge, salt };
    socket.send(JSON.stringify({ op: OP.Hello, d: hello }));

    socket.on("message", (raw) => {
      const text = raw.toString();
      this.rawIn.push(text);
      let msg: { op: number; d: Record<string, unknown> };
      try {
        msg = JSON.parse(text);
      } catch {
        socket.close(4002, "DecodeError");
        return;
      }
      if (msg.op === OP.Identify) {
        this.identifies.push(msg.d);
        if (this.password !== "") {
          const expected = sha256(sha256(this.password + salt) + challenge);
          if (msg.d.authentication !== expected) {
            socket.close(4009, "Authentication failed.");
            return;
          }
        }
        this.identified.add(socket);
        socket.send(JSON.stringify({ op: OP.Identified, d: { negotiatedRpcVersion: 1 } }));
        return;
      }
      if (msg.op === OP.Request && this.identified.has(socket)) {
        const { requestId, requestType } = msg.d as { requestId: string; requestType: string };
        const data = (msg.d.requestData ?? {}) as Record<string, unknown>;
        this.requests.push({ type: requestType, data });
        const decision = this.hook(requestType, data);
        if (decision === "ignore") return;
        if (decision === "close") {
          socket.close(1001, "OBS cerrado");
          return;
        }
        const [code, responseData] = this.answer(requestType, data);
        const requestStatus = code === 100 ? { result: true, code } : { result: false, code, comment: "fallo simulado" };
        socket.send(
          JSON.stringify({ op: OP.RequestResponse, d: { requestId, requestType, requestStatus, responseData } }),
        );
      }
    });
  }

  private later(fn: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, this.outputDelayMs);
    this.timers.add(timer);
  }

  private setStream(on: boolean): void {
    this.emit("StreamStateChanged", {
      outputActive: false,
      outputState: on ? "OBS_WEBSOCKET_OUTPUT_STARTING" : "OBS_WEBSOCKET_OUTPUT_STOPPING",
    });
    this.later(() => {
      this.streaming = on;
      this.emit("StreamStateChanged", {
        outputActive: on,
        outputState: on ? "OBS_WEBSOCKET_OUTPUT_STARTED" : "OBS_WEBSOCKET_OUTPUT_STOPPED",
      });
    });
  }

  private setRecord(on: boolean): void {
    this.emit("RecordStateChanged", {
      outputActive: false,
      outputState: on ? "OBS_WEBSOCKET_OUTPUT_STARTING" : "OBS_WEBSOCKET_OUTPUT_STOPPING",
      outputPath: null,
    });
    this.later(() => {
      this.recording = on;
      if (!on) this.paused = false;
      this.emit("RecordStateChanged", {
        outputActive: on,
        outputState: on ? "OBS_WEBSOCKET_OUTPUT_STARTED" : "OBS_WEBSOCKET_OUTPUT_STOPPED",
        outputPath: null,
      });
    });
  }

  private answer(type: string, data: Record<string, unknown>): [number, Record<string, unknown> | undefined] {
    switch (type) {
      case "GetStreamStatus":
        return [100, { outputActive: this.streaming, outputReconnecting: false }];
      case "GetRecordStatus":
        return [100, { outputActive: this.recording, outputPaused: this.paused }];
      case "GetSceneList":
        return [100, { currentProgramSceneName: this.current, currentPreviewSceneName: null, scenes: this.sceneList() }];
      case "GetSpecialInputs":
        return [100, { ...this.specials }];
      case "GetInputMute": {
        const name = data.inputName as string;
        if (!this.inputs.has(name)) return [600, undefined];
        return [100, { inputMuted: this.inputs.get(name) }];
      }
      case "ToggleInputMute": {
        const name = data.inputName as string;
        if (!this.inputs.has(name)) return [600, undefined];
        const muted = !this.inputs.get(name);
        this.setMute(name, muted);
        return [100, { inputMuted: muted }];
      }
      case "SetCurrentProgramScene": {
        const name = data.sceneName as string;
        if (!this.scenes.includes(name)) return [600, undefined];
        this.current = name;
        this.emit("CurrentProgramSceneChanged", { sceneName: name, sceneUuid: "x" });
        return [100, undefined];
      }
      case "StartStream":
        if (this.streaming) return [500, undefined];
        this.setStream(true);
        return [100, undefined];
      case "StopStream":
        if (!this.streaming) return [501, undefined];
        this.setStream(false);
        return [100, undefined];
      case "ToggleStream":
        this.setStream(!this.streaming);
        return [100, { outputActive: !this.streaming }];
      case "StartRecord":
        if (this.recording) return [500, undefined];
        this.setRecord(true);
        return [100, undefined];
      case "StopRecord":
        if (!this.recording) return [501, undefined];
        this.setRecord(false);
        return [100, { outputPath: "grabacion.mkv" }];
      case "ToggleRecord":
        this.setRecord(!this.recording);
        return [100, undefined];
      case "PauseRecord":
        if (!this.recording) return [501, undefined];
        if (this.paused) return [502, undefined];
        this.paused = true;
        this.emit("RecordStateChanged", { outputActive: true, outputState: "OBS_WEBSOCKET_OUTPUT_PAUSED", outputPath: null });
        return [100, undefined];
      case "ResumeRecord":
        if (!this.recording) return [501, undefined];
        if (!this.paused) return [503, undefined];
        this.paused = false;
        this.emit("RecordStateChanged", { outputActive: true, outputState: "OBS_WEBSOCKET_OUTPUT_RESUMED", outputPath: null });
        return [100, undefined];
      case "ToggleRecordPause":
        if (!this.recording) return [501, undefined];
        this.paused = !this.paused;
        this.emit("RecordStateChanged", {
          outputActive: true,
          outputState: this.paused ? "OBS_WEBSOCKET_OUTPUT_PAUSED" : "OBS_WEBSOCKET_OUTPUT_RESUMED",
          outputPath: null,
        });
        return [100, undefined];
      default:
        return [204, undefined];
    }
  }
}

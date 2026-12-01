import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { FailureTracker, tokensEqual } from "./auth.ts";
import { ActionError } from "./actions.ts";
import { toPublic } from "./buttons.ts";
import type { Action, Button } from "./buttons.ts";
import { FRAME_JSON, FrameParser, MAX_PAYLOAD, encodeJson } from "./framing.ts";
import { isPrivateIPv4, toIPv4 } from "./net.ts";

export const HELLO_TIMEOUT_MS = 3000;
/** Antes de autenticar no hay motivo para aceptar frames grandes. */
export const PRE_AUTH_MAX_PAYLOAD = 4096;
export const MAX_CONNECTIONS = 16;

export interface DeckServerOptions {
  token: string;
  host: string;
  buttons: Button[];
  runAction: (action: Action) => Promise<void>;
  helloTimeoutMs?: number;
  tracker?: FailureTracker;
  /** Nunca recibe el token ni el contenido de los mensajes. */
  log?: (line: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidHello(msg: Record<string, unknown>): msg is { token: string } {
  const { token, client, version } = msg;
  return (
    msg.type === "hello" &&
    typeof token === "string" &&
    typeof client === "string" &&
    client.length <= 64 &&
    (typeof version === "string" || typeof version === "number")
  );
}

export function createDeckServer(options: DeckServerOptions): Server {
  const tracker = options.tracker ?? new FailureTracker();
  const helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const buttons = new Map(options.buttons.map((button) => [button.id, button]));
  const publicButtons = options.buttons.map(toPublic);

  const server = createServer((socket) => handleConnection(socket));
  server.maxConnections = MAX_CONNECTIONS;
  return server;

  function handleConnection(socket: Socket): void {
    // Sin esto, un reset del cliente tumbaría el proceso.
    socket.on("error", () => {});

    const remote = toIPv4(socket.remoteAddress);
    if (remote === null || !isPrivateIPv4(remote)) {
      log("conexión rechazada: IP no privada");
      socket.destroy();
      return;
    }
    const ip: string = remote;
    if (tracker.isBlocked(ip)) {
      log(`conexión rechazada: ${ip} está bloqueada temporalmente`);
      socket.destroy();
      return;
    }

    socket.setNoDelay(true);
    const parser = new FrameParser(PRE_AUTH_MAX_PAYLOAD);
    let authed = false;
    let closed = false;
    // Las pulsaciones se atienden en orden, una a la vez por conexión.
    let queue: Promise<void> = Promise.resolve();

    const send = (message: unknown): void => {
      if (!closed && !socket.destroyed) socket.write(encodeJson(message));
    };

    /** Manda un error y corta. */
    const reject = (error: string, countsAsFailure: boolean): void => {
      if (closed) return;
      if (countsAsFailure) tracker.recordFailure(ip);
      clearTimeout(helloTimer);
      socket.end(encodeJson({ type: "error", error }));
      closed = true;
      // Por si el cliente no cierra su lado.
      setTimeout(() => socket.destroy(), 1000).unref();
    };

    const helloTimer = setTimeout(() => {
      if (!authed) {
        log(`${ip}: sin hello a tiempo, se corta`);
        reject("hello_timeout", true);
      }
    }, helloTimeoutMs);

    socket.on("close", () => {
      closed = true;
      clearTimeout(helloTimer);
    });

    socket.on("data", (chunk: Buffer) => {
      if (closed) return;
      let frames;
      try {
        frames = parser.push(chunk);
      } catch {
        log(`${ip}: frame inválido, se corta`);
        reject("bad_frame", !authed);
        return;
      }
      for (const frame of frames) {
        if (closed) return;
        handleFrame(frame.type, frame.payload);
      }
    });

    function handleFrame(type: number, payload: Buffer): void {
      let msg: unknown = null;
      if (type === FRAME_JSON) {
        try {
          msg = JSON.parse(payload.toString("utf8"));
        } catch {
          msg = null;
        }
      }

      if (!authed) {
        // Mismo error para hello mal formado y token malo: no se da pistas.
        if (!isRecord(msg) || !isValidHello(msg) || !tokensEqual(msg.token, options.token)) {
          log(`${ip}: autenticación fallida`);
          reject("auth_failed", true);
          return;
        }
        authed = true;
        clearTimeout(helloTimer);
        tracker.recordSuccess(ip);
        parser.setMaxPayload(MAX_PAYLOAD);
        log(`${ip}: cliente autenticado`);
        send({ type: "welcome", host: options.host, buttons: publicButtons });
        return;
      }

      if (!isRecord(msg) || typeof msg.type !== "string") {
        send({ type: "error", error: "bad_message" });
        return;
      }

      switch (msg.type) {
        case "ping":
          send({ type: "pong" });
          return;
        case "press":
          handlePress(msg.id);
          return;
        default:
          send({ type: "error", error: "unknown_type" });
      }
    }

    function handlePress(rawId: unknown): void {
      // El id solo se usa como clave del mapa: nunca llega a un comando.
      if (typeof rawId !== "string" || rawId.length > 64) {
        send({ type: "result", id: null, ok: false, error: "bad_request" });
        return;
      }
      const id = rawId;
      const button = buttons.get(id);
      if (!button) {
        send({ type: "result", id, ok: false, error: "unknown_button" });
        return;
      }
      queue = queue.then(async () => {
        try {
          await options.runAction(button.action);
          send({ type: "result", id, ok: true });
        } catch (err) {
          const code = err instanceof ActionError ? err.code : "action_failed";
          log(`botón "${id}" falló: ${code}`);
          send({ type: "result", id, ok: false, error: code });
        }
      });
    }
  }
}

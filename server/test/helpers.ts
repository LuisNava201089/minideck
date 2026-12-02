import { randomBytes } from "node:crypto";
import { connect } from "node:net";
import type { AddressInfo, Server, Socket } from "node:net";
import { FailureTracker } from "../src/auth.ts";
import type { Action, Button } from "../src/buttons.ts";
import { FrameParser, encodeJson } from "../src/framing.ts";
import { createDeckServer } from "../src/server.ts";
import type { DeckServerOptions } from "../src/server.ts";

/** Token aleatorio por corrida: en el repo no hay ningún token escrito. */
export function newToken(): string {
  return randomBytes(32).toString("hex");
}

export const TEST_BUTTONS: Button[] = [
  { id: "copiar", label: "Copiar", color: "#112233", action: { type: "hotkey", keys: ["ctrl", "c"] } },
  { id: "consola", label: "Consola", color: "#445566", action: { type: "shell", cmd: "echo hola" } },
];

export interface Harness {
  server: Server;
  port: number;
  token: string;
  tracker: FailureTracker;
  ran: Action[];
  close(): Promise<void>;
}

export async function startServer(overrides: Partial<DeckServerOptions> = {}): Promise<Harness> {
  const token = newToken();
  const tracker = overrides.tracker ?? new FailureTracker();
  const ran: Action[] = [];
  const server = createDeckServer({
    token,
    host: "equipo-de-prueba",
    buttons: TEST_BUTTONS,
    runAction: async (action) => {
      ran.push(action);
    },
    ...overrides,
    tracker,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    port,
    token,
    tracker,
    ran,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

export interface Client {
  socket: Socket;
  sendJson(message: unknown): void;
  sendRaw(data: Buffer): void;
  /** Siguiente mensaje JSON, o null si la conexión se cerró antes. */
  next(): Promise<Record<string, unknown> | null>;
  /** Resuelve cuando el servidor cierra la conexión. */
  closed: Promise<void>;
  destroy(): void;
}

export function openClient(port: number): Promise<Client> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    const parser = new FrameParser();
    const inbox: Record<string, unknown>[] = [];
    const waiters: ((msg: Record<string, unknown> | null) => void)[] = [];
    let ended = false;

    const closed = new Promise<void>((done) => {
      socket.on("close", () => {
        ended = true;
        for (const waiter of waiters.splice(0)) waiter(null);
        done();
      });
    });

    socket.on("data", (chunk: Buffer) => {
      parser.push(chunk);
      for (let frame = parser.next(); frame !== null; frame = parser.next()) {
        const msg = JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>;
        const waiter = waiters.shift();
        if (waiter) waiter(msg);
        else inbox.push(msg);
      }
    });
    socket.on("error", () => {});
    socket.once("error", reject);
    socket.once("connect", () => {
      resolve({
        socket,
        sendJson: (message) => socket.write(encodeJson(message)),
        sendRaw: (data) => socket.write(data),
        next: () => {
          const queued = inbox.shift();
          if (queued) return Promise.resolve(queued);
          if (ended) return Promise.resolve(null);
          return new Promise((res) => waiters.push(res));
        },
        closed,
        destroy: () => socket.destroy(),
      });
    });
  });
}

export function hello(token: string): Record<string, unknown> {
  return { type: "hello", token, client: "vitest", version: "0.2.0" };
}

/**
 * Comprueba que el contador de fallos de la IP sigue funcionando después de
 * un escenario: no quedó bloqueada, no arrastra fallos y `failures` tokens
 * malos seguidos sí la bloquean.
 */
export async function expectTrackerAlive(h: Harness, failures = 5, ip = "127.0.0.1"): Promise<void> {
  await drained(h.server);
  for (let i = 0; i < failures; i++) {
    if (h.tracker.isBlocked(ip)) throw new Error(`la IP quedó bloqueada con solo ${i} fallos nuevos`);
    const client = await openClient(h.port);
    client.sendJson(hello(newToken()));
    const answer = await client.next();
    await client.closed;
    if (answer?.error !== "auth_failed") throw new Error(`se esperaba auth_failed y llegó ${JSON.stringify(answer)}`);
  }
  if (!h.tracker.isBlocked(ip)) throw new Error(`${failures} tokens malos no bloquearon la IP`);
}

/** Espera (sondeando) a que se cumpla la condición. */
export async function until(condition: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const limit = Date.now() + ms;
  while (!(await condition())) {
    if (Date.now() > limit) throw new Error("until: la condición no se cumplió a tiempo");
    await sleep(5);
  }
}

/** Resuelve cuando el servidor ya no tiene ninguna conexión abierta. */
export function drained(server: Server): Promise<void> {
  return until(
    () => new Promise<boolean>((resolve) => server.getConnections((_err, count) => resolve(count === 0))),
  );
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Carga mixta con sockets reales (240 pasos). Pesada: corre con npm run test:ataque.
// Solo 127.0.0.1 con puerto efímero; las "otras IP" se inyectan.
import { once } from "node:events";
import { Socket, connect } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FailureTracker } from "../../src/auth.ts";
import { encodeJson } from "../../src/framing.ts";
import { MAX_AUTHED, MAX_CONNECTIONS, MAX_UNAUTH_TOTAL, deckStats } from "../../src/server.ts";
import { drained, hello, newToken, openClient, sleep, startServer } from "../helpers.ts";
import type { Client, Harness } from "../helpers.ts";

const LOCAL = "127.0.0.1";
const ip = (n: number): string => `192.168.70.${10 + n}`;

let h: Harness;
const rawSockets: Socket[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const socket of rawSockets.splice(0)) socket.destroy();
  await h?.close();
});

/** Cliente que NO cierra su lado cuando el servidor cierra el suyo. */
async function openStubborn(port: number): Promise<Socket> {
  const socket = connect({ host: LOCAL, port, allowHalfOpen: true });
  socket.on("error", () => {});
  rawSockets.push(socket);
  await once(socket, "connect");
  socket.resume();
  return socket;
}

async function authed(open: () => Promise<Client> = () => openClient(h.port)): Promise<Client> {
  const client = await open();
  client.sendJson(hello(h.token));
  expect((await client.next())?.type).toBe("welcome");
  return client;
}

async function expectAlive(client: Client): Promise<void> {
  client.sendJson({ type: "ping" });
  expect(await client.next()).toMatchObject({ type: "pong" });
}

function connections(): Promise<number> {
  return new Promise((resolve) => h.server.getConnections((_err, count) => resolve(count)));
}

async function closeAll(clients: Client[]): Promise<void> {
  for (const client of clients) client.destroy();
  await Promise.all(clients.map((client) => client.closed));
}

describe("ataque: carga mixta sobre los cupos", () => {
  it("invariante bajo carga mixta: autenticadas + sin autenticar nunca pasa de maxConnections y Node no descarta ninguna", async () => {
    const pending: string[] = [];
    h = await startServer({
      remoteAddressOf: () => pending.shift() ?? ip(0),
      tracker: new FailureTracker(100_000),
      helloTimeoutMs: 1000,
      idleTimeoutMs: 5000,
    });
    let dropped = 0;
    h.server.on("drop", () => dropped++);
    let worstTotal = 0;
    let worstSockets = 0;
    const check = async (): Promise<void> => {
      const stats = deckStats(h.server);
      const sockets = await connections();
      worstTotal = Math.max(worstTotal, stats.unauth + stats.authed);
      worstSockets = Math.max(worstSockets, sockets);
      if (stats.unauth > MAX_UNAUTH_TOTAL || stats.authed > MAX_AUTHED || sockets > MAX_CONNECTIONS) {
        throw new Error(`invariante rota: ${JSON.stringify(stats)}, sockets=${sockets}`);
      }
    };

    // Generador determinista: la misma carga en cada corrida.
    let seed = 20261201;
    const rand = (n: number): number => {
      // mulberry32
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const clients: Client[] = [];
    for (let step = 0; step < 240; step++) {
      const action = rand(8);
      if (action <= 5) {
        pending.push(ip(rand(8)));
        if (action === 5) {
          // Terco: provoca un error y no cierra su lado.
          const stubborn = await openStubborn(h.port);
          stubborn.write(rand(2) === 0 ? encodeJson(hello(newToken())) : Buffer.from([0x09]));
        } else {
          const client = await openClient(h.port);
          clients.push(client);
          if (action <= 1) client.sendJson(hello(h.token));
          else if (action === 2) client.sendJson(hello(newToken()));
          else if (action === 3) client.sendRaw(encodeJson(hello(h.token)).subarray(0, 9));
          // action 4: muda
        }
      } else if (action === 6 && clients.length > 0) {
        clients.splice(rand(clients.length), 1)[0]!.destroy();
      } else if (clients.length > 0) {
        clients[rand(clients.length)]!.sendJson({ type: "ping" });
      }
      await check();
      if (step % 16 === 0) {
        await sleep(15);
        await check();
      }
    }
    // La carga de verdad llenó los cupos (si no, la prueba no prueba nada).
    expect(worstTotal).toBeGreaterThanOrEqual(MAX_CONNECTIONS - 2);
    expect(worstTotal).toBeLessThanOrEqual(MAX_CONNECTIONS);
    expect(worstSockets).toBeLessThanOrEqual(MAX_CONNECTIONS);
    expect(dropped).toBe(0);

    // Y en medio de todo eso, un cliente legítimo entra.
    pending.push(ip(20));
    const legit = await authed();
    await expectAlive(legit);
    await closeAll([...clients, legit]);
    for (const socket of rawSockets.splice(0)) socket.destroy();
    await drained(h.server);
    expect(deckStats(h.server)).toEqual({ unauth: 0, authed: 0 });
    expect(dropped).toBe(0);
  });
});

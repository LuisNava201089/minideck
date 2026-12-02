// Cupos globales, desalojo, timeout de inactividad y mensajes mal formados.
// Solo sockets en 127.0.0.1 con puerto efímero; las "otras IP" se inyectan.
import { once } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { Socket, connect } from "node:net";
import { join, relative, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FailureTracker } from "../src/auth.ts";
import { encodeJson } from "../src/framing.ts";
import {
  IDLE_TIMEOUT_MS,
  KEEPALIVE_MS,
  MAX_AUTHED,
  MAX_CONNECTIONS,
  MAX_UNAUTH_PER_IP,
  MAX_UNAUTH_TOTAL,
  deckCounters,
  deckStats,
} from "../src/server.ts";
import type { DeckServerOptions } from "../src/server.ts";
import { drained, hello, newToken, openClient, sleep, startServer, until } from "./helpers.ts";
import type { Client, Harness } from "./helpers.ts";

const LOCAL = "127.0.0.1";
/** IPs privadas de ejemplo (RFC 1918). */
const ip = (n: number): string => `192.168.70.${10 + n}`;
const PUBLIC_IP = "203.0.113.9";
const EVICT_UNAUTH = "cupo de conexiones sin autenticar lleno: se desaloja la más vieja";
const EVICT_AUTHED = "cupo de conexiones autenticadas lleno: se desaloja la más inactiva";

let h: Harness;
let lines: string[] = [];
const rawSockets: Socket[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const socket of rawSockets.splice(0)) socket.destroy();
  await h?.close();
});

/** Servidor donde cada conexión nueva "viene" de la IP que se le indique. */
async function startWithIps(overrides: Partial<DeckServerOptions> = {}) {
  const pending: string[] = [];
  lines = [];
  h = await startServer({
    remoteAddressOf: () => pending.shift(),
    log: (line) => lines.push(line),
    ...overrides,
  });
  return (address: string): Promise<Client> => {
    pending.push(address);
    return openClient(h.port);
  };
}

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
  expect(await client.next()).toEqual({ type: "pong" });
}

function connections(): Promise<number> {
  return new Promise((resolve) => h.server.getConnections((_err, count) => resolve(count)));
}

async function closeAll(clients: Client[]): Promise<void> {
  for (const client of clients) client.destroy();
  await Promise.all(clients.map((client) => client.closed));
}

describe("topes", () => {
  it("valores acordados: 16 en total, 6 sin autenticar, 10 autenticadas, 30 s de inactividad, keepalive de 10 s", () => {
    expect(MAX_CONNECTIONS).toBe(16);
    expect(MAX_UNAUTH_PER_IP).toBe(2);
    expect(MAX_UNAUTH_TOTAL).toBe(6);
    expect(MAX_AUTHED).toBe(10);
    expect(MAX_AUTHED + MAX_UNAUTH_TOTAL).toBe(MAX_CONNECTIONS);
    expect(IDLE_TIMEOUT_MS).toBe(30_000);
    expect(KEEPALIVE_MS).toBe(10_000);
  });

  it("Node deja pasar una más que el tope (la que llega y desaloja) y deckStats solo conoce servidores de MiniDeck", async () => {
    h = await startServer();
    expect(h.server.maxConnections).toBe(MAX_CONNECTIONS + 1);
    expect(deckStats(h.server)).toEqual({ unauth: 0, authed: 0 });
    expect(() => deckStats({} as never)).toThrow("no es un servidor de MiniDeck");
  });

  it("cada conexión aceptada activa el keepalive de TCP a 10 s", async () => {
    const spy = vi.spyOn(Socket.prototype, "setKeepAlive");
    h = await startServer();
    const client = await authed();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(true, 10_000);
    await closeAll([client]);
  });
});

describe("inactividad de conexiones autenticadas", () => {
  it("sin ningún frame en el plazo: idle_timeout, cierre, log y cero fallos", async () => {
    lines = [];
    h = await startServer({
      idleTimeoutMs: 80,
      tracker: new FailureTracker(1),
      log: (line) => lines.push(line),
    });
    const client = await authed();
    const started = Date.now();
    expect(await client.next()).toEqual({ type: "error", error: "idle_timeout" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(60);
    expect(await client.next()).toBeNull();
    await client.closed;
    await drained(h.server);
    expect(deckStats(h.server)).toEqual({ unauth: 0, authed: 0 });
    expect(h.tracker.isBlocked(LOCAL)).toBe(false);
    expect(lines).toEqual([`${LOCAL}: cliente autenticado`, `${LOCAL}: conexión inactiva, se corta`]);
  });

  it("por defecto el plazo es de 30 s: una conexión callada no se corta enseguida", async () => {
    const spy = vi.spyOn(globalThis, "setTimeout");
    h = await startServer();
    const client = await authed();
    expect(spy.mock.calls.some((call) => call[1] === 30_000)).toBe(true);
    await sleep(150);
    await expectAlive(client);
    await closeAll([client]);
  });

  it("cada frame reinicia el plazo: con ping periódico sigue viva; al callar, se corta", async () => {
    h = await startServer({ idleTimeoutMs: 150 });
    const client = await authed();
    // 6 pings a 60 ms: 360 ms en total, más del doble del plazo.
    for (let i = 0; i < 6; i++) {
      await sleep(60);
      await expectAlive(client);
    }
    expect(await client.next()).toEqual({ type: "error", error: "idle_timeout" });
    await client.closed;
  });

  it("también cuenta como actividad un mensaje que el servidor no entiende", async () => {
    h = await startServer({ idleTimeoutMs: 150 });
    const client = await authed();
    for (let i = 0; i < 6; i++) {
      await sleep(60);
      client.sendJson(i % 2 === 0 ? { type: "nada" } : 7);
      expect((await client.next())?.type).toBe("error");
    }
    await expectAlive(client);
    await closeAll([client]);
  });

  it("bytes sueltos que no completan un frame NO reinician el plazo", async () => {
    h = await startServer({ idleTimeoutMs: 150 });
    const client = await authed();
    const started = Date.now();
    const wire = encodeJson({ type: "ping", relleno: "x".repeat(200) });
    let sent = 0;
    const drip = setInterval(() => {
      if (sent < wire.length - 1) client.sendRaw(wire.subarray(sent, ++sent));
    }, 20);
    try {
      expect(await client.next()).toEqual({ type: "error", error: "idle_timeout" });
    } finally {
      clearInterval(drip);
    }
    // El goteo solo habría durado 4 s: se cortó por el plazo, no por terminar.
    expect(Date.now() - started).toBeLessThan(1000);
    await client.closed;
  });

  it("antes de autenticar no rige este plazo sino el del hello", async () => {
    h = await startServer({ idleTimeoutMs: 30, helloTimeoutMs: 250 });
    const client = await openClient(h.port);
    const started = Date.now();
    expect(await client.next()).toEqual({ type: "error", error: "hello_timeout" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
    await client.closed;
  });
});

describe("cupo global de conexiones sin autenticar", () => {
  it("la séptima desaloja a la más vieja, sin respuesta y sin contar fallo; las demás siguen", async () => {
    const openFrom = await startWithIps({ tracker: new FailureTracker(1) });
    const mute: Client[] = [];
    for (let i = 0; i < MAX_UNAUTH_TOTAL; i++) mute.push(await openFrom(ip(i >> 1)));
    await until(() => deckStats(h.server).unauth === MAX_UNAUTH_TOTAL);
    expect(lines).toEqual([]);

    const seventh = await openFrom(ip(3));
    expect(await mute[0]!.next()).toBeNull();
    await mute[0]!.closed;
    expect(lines).toEqual([EVICT_UNAUTH]);
    expect(deckStats(h.server)).toEqual({ unauth: MAX_UNAUTH_TOTAL, authed: 0 });
    expect(h.tracker.isBlocked(ip(0))).toBe(false);

    // Las otras cinco y la nueva siguen adentro y pueden autenticarse.
    const rest = [...mute.slice(1), seventh];
    for (const client of rest) {
      client.sendJson(hello(h.token));
      expect((await client.next())?.type).toBe("welcome");
    }
    expect(deckStats(h.server)).toEqual({ unauth: 0, authed: MAX_UNAUTH_TOTAL });
    await closeAll(rest);
  });

  it("al desalojar, la IP desalojada recupera su cupo por IP", async () => {
    const openFrom = await startWithIps();
    const mute: Client[] = [];
    for (let i = 0; i < MAX_UNAUTH_TOTAL; i++) mute.push(await openFrom(ip(i >> 1)));
    const seventh = await openFrom(ip(3)); // desaloja a mute[0], de ip(0)
    await mute[0]!.closed;
    // ip(0) tenía 2; ahora tiene 1: entra una más (y esa desaloja a mute[1]).
    const again = await openFrom(ip(0));
    again.sendJson(hello(h.token));
    expect((await again.next())?.type).toBe("welcome");
    await closeAll([...mute, seventh, again]);
  });

  it("se desaloja primero a una que ya se estaba cerrando, aunque haya otra más vieja", async () => {
    const pending: string[] = [];
    lines = [];
    h = await startServer({ remoteAddressOf: () => pending.shift(), log: (line) => lines.push(line) });
    const openFrom = (address: string): Promise<Client> => {
      pending.push(address);
      return openClient(h.port);
    };
    const oldestMute = await openFrom(ip(0));
    // Recibe auth_failed pero no cierra su lado: queda "cerrándose" hasta 1 s.
    pending.push(ip(1));
    const stubborn = await openStubborn(h.port);
    stubborn.write(encodeJson(hello(newToken())));
    await once(stubborn, "end");
    const others = [await openFrom(ip(2)), await openFrom(ip(2)), await openFrom(ip(3)), await openFrom(ip(3))];
    await until(() => deckStats(h.server).unauth === MAX_UNAUTH_TOTAL);

    const started = Date.now();
    const extra = await openFrom(ip(4));
    // El servidor soltó el socket de la terca ya, por desalojo: no esperó el respaldo de 1 s.
    await until(async () => (await connections()) === MAX_UNAUTH_TOTAL);
    expect(Date.now() - started).toBeLessThan(700);
    expect(deckStats(h.server)).toEqual({ unauth: MAX_UNAUTH_TOTAL, authed: 0 });
    expect(lines.filter((line) => line === EVICT_UNAUTH)).toHaveLength(1);
    // La muda más vieja sigue adentro.
    oldestMute.sendJson(hello(h.token));
    expect((await oldestMute.next())?.type).toBe("welcome");
    await closeAll([oldestMute, extra, ...others]);
  });

  it("una IP con su cupo por IP lleno no desaloja a nadie", async () => {
    const openFrom = await startWithIps();
    const mute: Client[] = [];
    for (let i = 0; i < MAX_UNAUTH_TOTAL; i++) mute.push(await openFrom(ip(i >> 1)));
    for (let i = 0; i < 5; i++) {
      const extra = await openFrom(ip(0));
      expect(await extra.next()).toBeNull();
      await extra.closed;
    }
    expect(lines.filter((line) => line === EVICT_UNAUTH)).toHaveLength(0);
    for (const client of mute) {
      client.sendJson(hello(h.token));
      expect((await client.next())?.type).toBe("welcome");
    }
    await closeAll(mute);
  });
});

describe("cupo de conexiones autenticadas", () => {
  it("entran 10 sin desalojar a nadie", async () => {
    lines = [];
    h = await startServer({ log: (line) => lines.push(line) });
    const clients: Client[] = [];
    for (let i = 0; i < MAX_AUTHED; i++) clients.push(await authed());
    expect(deckStats(h.server)).toEqual({ unauth: 0, authed: MAX_AUTHED });
    expect(lines.filter((line) => line === EVICT_AUTHED)).toHaveLength(0);
    for (const client of clients) await expectAlive(client);
    await closeAll(clients);
  });

  it("la 11.ª desaloja a la que lleva más tiempo sin frames, no a la más vieja", async () => {
    lines = [];
    h = await startServer({ log: (line) => lines.push(line) });
    const clients: Client[] = [];
    for (let i = 0; i < MAX_AUTHED; i++) clients.push(await authed());
    // La más vieja manda un ping: deja de ser la más inactiva; ahora es la segunda.
    await sleep(5);
    await expectAlive(clients[0]!);

    const newcomer = await authed();
    expect(await clients[1]!.next()).toBeNull();
    await clients[1]!.closed;
    expect(lines.filter((line) => line === EVICT_AUTHED)).toHaveLength(1);
    expect(deckStats(h.server)).toEqual({ unauth: 0, authed: MAX_AUTHED });
    for (const client of [clients[0]!, ...clients.slice(2), newcomer]) await expectAlive(client);
    await closeAll([...clients, newcomer]);
  });

  it("con empate de inactividad sale la más vieja", async () => {
    // Reloj congelado: todas tienen el mismo "último frame".
    const spy = vi.spyOn(performance, "now").mockReturnValue(1000);
    h = await startServer();
    const clients: Client[] = [];
    for (let i = 0; i < MAX_AUTHED; i++) clients.push(await authed());
    const newcomer = await authed();
    spy.mockRestore();
    expect(await clients[0]!.next()).toBeNull();
    for (const client of [...clients.slice(1), newcomer]) await expectAlive(client);
    await closeAll([...clients, newcomer]);
  });

  it("se desaloja primero a una autenticada que ya se estaba cerrando", async () => {
    h = await startServer();
    // Autentica, manda un frame inválido y no cierra su lado.
    const stubborn = await openStubborn(h.port);
    const first = await authed(); // más vieja que el frame inválido de la terca
    stubborn.write(encodeJson(hello(h.token)));
    await once(stubborn, "data");
    stubborn.write(Buffer.from([0x09]));
    await once(stubborn, "end");
    const clients: Client[] = [first];
    for (let i = 2; i < MAX_AUTHED; i++) clients.push(await authed());
    expect(deckStats(h.server)).toEqual({ unauth: 0, authed: MAX_AUTHED });

    const started = Date.now();
    const newcomer = await authed();
    // Salió la terca (por desalojo, sin esperar el respaldo de 1 s) y nadie más.
    await until(async () => (await connections()) === MAX_AUTHED);
    expect(Date.now() - started).toBeLessThan(700);
    expect(deckStats(h.server)).toEqual({ unauth: 0, authed: MAX_AUTHED });
    for (const client of [...clients, newcomer]) await expectAlive(client);
    await closeAll([...clients, newcomer]);
  });

  it("sin el token nadie desaloja a una autenticada: ni mudas ni tokens malos", async () => {
    const openFrom = await startWithIps({ tracker: new FailureTracker(1000) });
    const clients: Client[] = [];
    for (let i = 0; i < MAX_AUTHED; i++) clients.push(await authed(() => openFrom(LOCAL)));
    const noise: Client[] = [];
    for (let i = 0; i < 24; i++) {
      const client = await openFrom(ip(i % 8));
      if (i % 3 === 0) client.sendJson(hello(newToken()));
      noise.push(client);
    }
    expect(lines.filter((line) => line === EVICT_AUTHED)).toHaveLength(0);
    expect(deckStats(h.server).authed).toBe(MAX_AUTHED);
    for (const client of clients) await expectAlive(client);
    await closeAll([...clients, ...noise]);
  });
});

describe("adversarial: timers y cupos", () => {
  it("el timer de inactividad no queda vivo al cerrar, por ninguna salida", async () => {
    const IDLE = 54_321; // valor único para reconocer el timer
    const set = vi.spyOn(globalThis, "setTimeout");
    const clear = vi.spyOn(globalThis, "clearTimeout");
    h = await startServer({ idleTimeoutMs: IDLE });
    const idleTimers = (): unknown[] =>
      set.mock.calls.flatMap((call, i) => (call[1] === IDLE ? [set.mock.results[i]!.value] : []));
    const cleared = (timer: unknown): boolean => clear.mock.calls.some((call) => call[0] === timer);

    // 1) el cliente cierra
    const a = await authed();
    expect(idleTimers()).toHaveLength(1);
    expect(cleared(idleTimers()[0])).toBe(false);
    await closeAll([a]);
    await drained(h.server);
    expect(cleared(idleTimers()[0])).toBe(true);

    // 2) el servidor la corta por un frame inválido
    const b = await authed();
    b.sendRaw(Buffer.from([0x09]));
    expect(await b.next()).toEqual({ type: "error", error: "bad_frame" });
    expect(idleTimers()).toHaveLength(2);
    expect(cleared(idleTimers()[1])).toBe(true);
    await b.closed;

    // 3) la desaloja otra autenticada
    await drained(h.server);
    const crowd: Client[] = [];
    for (let i = 0; i < MAX_AUTHED + 1; i++) crowd.push(await authed());
    expect(await crowd[0]!.next()).toBeNull();
    const timers = idleTimers();
    expect(timers).toHaveLength(2 + MAX_AUTHED + 1);
    expect(cleared(timers[2])).toBe(true);
    await closeAll(crowd);
    await drained(h.server);
    for (const timer of timers) expect(cleared(timer)).toBe(true);
  });

  it("ping justo al vencer el plazo: o llega antes y reinicia el plazo entero, o llega tarde y solo hay idle_timeout", async () => {
    const IDLE = 80;
    h = await startServer({ idleTimeoutMs: IDLE, tracker: new FailureTracker(1) });
    const outcomes: string[] = [];
    for (const delta of [-12, -8, -4, -2, 0, 2, 4, 8, 12]) {
      const client = await authed();
      await sleep(IDLE + delta);
      client.sendJson({ type: "ping" });
      const answer = await client.next();
      if (answer?.type === "pong") {
        // Ganó el ping: el plazo arranca de nuevo, así que a mitad de plazo sigue viva.
        await sleep(IDLE / 2);
        await expectAlive(client);
        outcomes.push("pong");
        await closeAll([client]);
      } else {
        // Ganó el timer: un único error y cierre; el ping tardío no se contesta.
        expect(answer).toEqual({ type: "error", error: "idle_timeout" });
        expect(await client.next()).toBeNull();
        outcomes.push("timeout");
        await client.closed;
      }
    }
    expect(outcomes).toHaveLength(9);
    await drained(h.server);
    expect(deckStats(h.server)).toEqual({ unauth: 0, authed: 0 });
    expect(h.tracker.isBlocked(LOCAL)).toBe(false);
  });

  it("autenticarse con el cupo global de no autenticadas lleno: entra, libera su lugar y no desaloja a nadie", async () => {
    const openFrom = await startWithIps();
    const waiting: Client[] = [];
    for (let i = 0; i < MAX_UNAUTH_TOTAL; i++) waiting.push(await openFrom(ip(i >> 1)));
    await until(() => deckStats(h.server).unauth === MAX_UNAUTH_TOTAL);

    waiting[3]!.sendJson(hello(h.token));
    expect((await waiting[3]!.next())?.type).toBe("welcome");
    expect(deckStats(h.server)).toEqual({ unauth: MAX_UNAUTH_TOTAL - 1, authed: 1 });

    // El lugar que dejó lo ocupa una nueva sin desalojar a nadie.
    const next = await openFrom(ip(4));
    await until(() => deckStats(h.server).unauth === MAX_UNAUTH_TOTAL);
    expect(lines.filter((line) => line === EVICT_UNAUTH)).toHaveLength(0);

    // Recién la siguiente desaloja, y a una sin autenticar: nunca a la autenticada.
    const overflow = await openFrom(ip(5));
    expect(await waiting[0]!.next()).toBeNull();
    expect(lines.filter((line) => line === EVICT_UNAUTH)).toHaveLength(1);
    expect(deckStats(h.server)).toEqual({ unauth: MAX_UNAUTH_TOTAL, authed: 1 });
    await expectAlive(waiting[3]!);
    await closeAll([...waiting, next, overflow]);
  });

  describe("el contador global no se fuga por ninguna salida", () => {
    type OpenFrom = (address: string) => Promise<Client>;
    const exits: Record<string, (openFrom: OpenFrom) => Promise<void>> = {
      "autenticó y cerró": async (openFrom) => {
        await closeAll([await authed(() => openFrom(ip(0)))]);
      },
      "token malo": async (openFrom) => {
        const client = await openFrom(ip(0));
        client.sendJson(hello(newToken()));
        expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
        await client.closed;
      },
      "frame inválido antes de autenticar": async (openFrom) => {
        const client = await openFrom(ip(0));
        client.sendRaw(Buffer.from([0x09]));
        expect(await client.next()).toEqual({ type: "error", error: "bad_frame" });
        await client.closed;
      },
      "frame inválido después de autenticar": async (openFrom) => {
        const client = await authed(() => openFrom(ip(0)));
        client.sendRaw(Buffer.from([0x09]));
        expect(await client.next()).toEqual({ type: "error", error: "bad_frame" });
        await client.closed;
      },
      "timeout del hello sin mandar nada": async (openFrom) => {
        const client = await openFrom(ip(0));
        expect(await client.next()).toEqual({ type: "error", error: "hello_timeout" });
        await client.closed;
      },
      "timeout del hello a medias": async (openFrom) => {
        const client = await openFrom(ip(0));
        client.sendRaw(encodeJson(hello(h.token)).subarray(0, 12));
        expect(await client.next()).toEqual({ type: "error", error: "hello_timeout" });
        await client.closed;
      },
      "el cliente corta sin mandar nada": async (openFrom) => {
        await closeAll([await openFrom(ip(0))]);
      },
      "el cliente corta con el hello a medias": async (openFrom) => {
        const client = await openFrom(ip(0));
        client.sendRaw(encodeJson(hello(h.token)).subarray(0, 12));
        await closeAll([client]);
      },
      "tercera conexión de la misma IP": async (openFrom) => {
        const pair = [await openFrom(ip(0)), await openFrom(ip(0))];
        const third = await openFrom(ip(0));
        expect(await third.next()).toBeNull();
        await closeAll([...pair, third]);
      },
      "IP pública": async (openFrom) => {
        const client = await openFrom(PUBLIC_IP);
        expect(await client.next()).toBeNull();
        await client.closed;
      },
      "desalojo por cupo global": async (openFrom) => {
        const clients: Client[] = [];
        for (let i = 0; i < MAX_UNAUTH_TOTAL + 3; i++) clients.push(await openFrom(ip(1 + (i >> 1))));
        await closeAll(clients);
      },
      "inactividad después de autenticar": async (openFrom) => {
        const client = await authed(() => openFrom(ip(0)));
        expect(await client.next()).toEqual({ type: "error", error: "idle_timeout" });
        await client.closed;
      },
      "desalojo de una autenticada": async (openFrom) => {
        const clients: Client[] = [];
        for (let i = 0; i < MAX_AUTHED + 2; i++) clients.push(await authed(() => openFrom(ip(0))));
        await closeAll(clients);
      },
      "el cliente no cierra su lado tras el error": async () => {
        const stubborn = await openStubborn(h.port);
        stubborn.write(encodeJson(hello(newToken())));
        await once(stubborn, "end");
        // Hasta que el servidor lo destruya (al segundo) sigue ocupando su lugar.
        expect(deckStats(h.server)).toEqual({ unauth: 1, authed: 0 });
      },
    };

    for (const [name, exit] of Object.entries(exits)) {
      it(`salida: ${name}`, async () => {
        const pending: string[] = [];
        const tagged: OpenFrom = (address) => {
          pending.push(address);
          return openClient(h.port);
        };
        lines = [];
        h = await startServer({
          helloTimeoutMs: 120,
          idleTimeoutMs: 120,
          tracker: new FailureTracker(1000),
          log: (line) => lines.push(line),
          // Lo que no venga etiquetado (el cliente terco) usa una IP privada fija.
          remoteAddressOf: () => pending.shift() ?? ip(0),
        });
        for (let round = 0; round < 2; round++) {
          await exit(tagged);
          await drained(h.server);
          expect(deckStats(h.server)).toEqual({ unauth: 0, authed: 0 });
        }
        // Sin fuga: caben otra vez las 6 completas sin desalojar a ninguna.
        lines.length = 0;
        const fresh: Client[] = [];
        for (let i = 0; i < MAX_UNAUTH_TOTAL; i++) fresh.push(await tagged(ip(10 + (i >> 1))));
        await until(() => deckStats(h.server).unauth === MAX_UNAUTH_TOTAL);
        expect(lines.filter((line) => line === EVICT_UNAUTH)).toHaveLength(0);
        for (const client of fresh) {
          client.sendJson(hello(h.token));
          expect((await client.next())?.type).toBe("welcome");
        }
        expect(lines.filter((line) => line === EVICT_AUTHED)).toHaveLength(0);
        await closeAll(fresh);
      });
    }

    it("salida: corte por IP bloqueada", async () => {
      const openFrom = await startWithIps();
      const parked = await openFrom(ip(0));
      for (let i = 0; i < 5; i++) {
        const client = await openFrom(ip(0));
        client.sendJson(hello(newToken()));
        expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
        await client.closed;
      }
      parked.sendJson(hello(h.token));
      expect(await parked.next()).toBeNull();
      await parked.closed;
      const late = await openFrom(ip(0));
      expect(await late.next()).toBeNull();
      await late.closed;
      await drained(h.server);
      expect(deckStats(h.server)).toEqual({ unauth: 0, authed: 0 });
    });
  });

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

// Node descuenta la conexión al destruir el socket, pero emite "close" una o
// más vueltas del bucle después. En esa ventana el socket muerto no puede
// ocupar cupo. Para que la ventana sea determinista, cada prueba destruye el
// socket del lado del servidor y, en el mismo bloque síncrono, le entrega una
// conexión nueva al servidor con emit("connection").
describe("socket destruido antes de su close", () => {
  const PER_IP_FULL = `conexión rechazada: ${ip(0)} ya tiene ${MAX_UNAUTH_PER_IP} conexiones sin autenticar`;
  let serverSide: Socket[] = [];
  let addresses: string[] = [];

  async function boot(): Promise<void> {
    serverSide = [];
    addresses = [];
    lines = [];
    h = await startServer({
      remoteAddressOf: () => addresses.shift(),
      log: (line) => lines.push(line),
      tracker: new FailureTracker(1000),
    });
    h.server.on("connection", (socket: Socket) => serverSide.push(socket));
  }

  async function openFrom(address: string): Promise<Client> {
    const expected = serverSide.length + 1;
    addresses.push(address);
    const client = await openClient(h.port);
    await until(() => serverSide.length === expected);
    return client;
  }

  /** Conexión nueva entregada a mano, en el mismo tick que la llamada. */
  function injectFrom(address: string): Socket {
    const fake = new Socket();
    rawSockets.push(fake);
    addresses.push(address);
    h.server.emit("connection", fake);
    return fake;
  }

  it("(a) cupo sin autenticar lleno con una muerta: sale la muerta, no la más vieja viva", async () => {
    await boot();
    const clients: Client[] = [];
    for (let i = 0; i < MAX_UNAUTH_TOTAL; i++) clients.push(await openFrom(ip(i)));
    expect(deckStats(h.server)).toEqual({ unauth: MAX_UNAUTH_TOTAL, authed: 0 });

    serverSide[3]!.destroy();
    injectFrom(ip(9));

    expect(serverSide[0]!.destroyed).toBe(false);
    expect(lines).not.toContain(EVICT_UNAUTH);
    expect(deckCounters(h.server).pending).toBe(MAX_UNAUTH_TOTAL);
    await closeAll(clients);
  });

  it("(b) cupo de autenticadas lleno con una muerta: sale la muerta, no la más inactiva viva", async () => {
    await boot();
    const clients: Client[] = [];
    for (let i = 0; i < MAX_AUTHED; i++) clients.push(await authed(() => openFrom(ip(0))));
    expect(deckStats(h.server)).toEqual({ unauth: 0, authed: MAX_AUTHED });

    // La muerte llega entre la conexión y el hello: cubre el reap del login.
    const fake = injectFrom(ip(9));
    serverSide[5]!.destroy();
    fake.emit("data", encodeJson(hello(h.token)));

    expect(lines).toContain(`${ip(9)}: cliente autenticado`);
    expect(serverSide[0]!.destroyed).toBe(false);
    expect(lines).not.toContain(EVICT_AUTHED);
    expect(deckCounters(h.server).authed).toBe(MAX_AUTHED);
    await closeAll(clients);
  });

  it("(c) una muerta de la IP no le quita el cupo por IP a la reconexión", async () => {
    await boot();
    const pair = [await openFrom(ip(0)), await openFrom(ip(0))];

    serverSide[1]!.destroy();
    const fake = injectFrom(ip(0));

    expect(fake.destroyed).toBe(false);
    expect(lines).not.toContain(PER_IP_FULL);
    expect(deckCounters(h.server).unauthByIp).toEqual({ [ip(0)]: 2 });
    await closeAll(pair);
  });

  it("(d) deckStats deja de contarlo en el mismo instante del destroy", async () => {
    await boot();
    const client = await openFrom(ip(0));
    await until(() => deckStats(h.server).unauth === 1);

    serverSide[0]!.destroy();

    expect(deckStats(h.server)).toEqual({ unauth: 0, authed: 0 });
    await client.closed;
  });

  it("(e) el close tardío después del reap no descuenta nada dos veces ni deja negativos", async () => {
    await boot();
    const deadUnauth = await openFrom(ip(0));
    const liveUnauth = await openFrom(ip(0));
    const deadAuthed = await authed(() => openFrom(ip(1)));
    expect(deckCounters(h.server)).toEqual({ pending: 2, authed: 1, unauthByIp: { [ip(0)]: 2 } });

    const lateCloses = [once(serverSide[0]!, "close"), once(serverSide[2]!, "close")];
    serverSide[0]!.destroy();
    serverSide[2]!.destroy();
    injectFrom(ip(2));
    const afterReap = { pending: 2, authed: 0, unauthByIp: { [ip(0)]: 1, [ip(2)]: 1 } };
    expect(deckCounters(h.server)).toEqual(afterReap);

    // Llegan los close de las dos muertas: los contadores no se mueven.
    await Promise.all(lateCloses);
    await Promise.all([deadUnauth.closed, deadAuthed.closed]);
    const counters = deckCounters(h.server);
    expect(counters).toEqual(afterReap);
    for (const value of [counters.pending, counters.authed, ...Object.values(counters.unauthByIp)]) {
      expect(value).toBeGreaterThanOrEqual(0);
    }
    await closeAll([liveUnauth]);
  });
});

describe("mensajes mal formados: nunca una excepción", () => {
  const WEIRD: [string, unknown][] = [
    ["null", null],
    ["array", [hello("x")]],
    ["número", 7],
    ["string", "hello"],
  ];

  it("ANTES de autenticar, null / array / número / string son un hello mal formado: auth_failed y cuentan como fallo", async () => {
    h = await startServer({ tracker: new FailureTracker(WEIRD.length) });
    for (const [name, payload] of WEIRD) {
      expect(h.tracker.isBlocked(LOCAL), name).toBe(false);
      const client = await openClient(h.port);
      client.sendJson(payload);
      expect(await client.next(), name).toEqual({ type: "error", error: "auth_failed" });
      expect(await client.next(), name).toBeNull();
      await client.closed;
    }
    // Los cuatro contaron: el cuarto bloqueó.
    expect(h.tracker.isBlocked(LOCAL)).toBe(true);
    expect(h.ran).toHaveLength(0);
  });

  it("DESPUÉS de autenticar, los mismos payloads responden bad_message y la conexión sigue", async () => {
    h = await startServer({ tracker: new FailureTracker(1) });
    const client = await authed();
    for (const [name, payload] of WEIRD) {
      client.sendJson(payload);
      expect(await client.next(), name).toEqual({ type: "error", error: "bad_message" });
    }
    // JSON roto dentro de un frame bien armado: igual.
    client.sendRaw(Buffer.concat([Buffer.from([0x01, 0, 0, 0, 3]), Buffer.from("{{{")]));
    expect(await client.next()).toEqual({ type: "error", error: "bad_message" });
    await expectAlive(client);
    expect(h.tracker.isBlocked(LOCAL)).toBe(false);
    expect(h.ran).toHaveLength(0);
    await closeAll([client]);
  });

  it("después de autenticar, un objeto sin type (o con type que no es string) responde bad_message", async () => {
    h = await startServer();
    const client = await authed();
    for (const message of [{}, { id: "copiar" }, { type: 5 }, { type: null }, { type: ["ping"] }, { type: { a: 1 } }]) {
      client.sendJson(message);
      expect(await client.next(), JSON.stringify(message)).toEqual({ type: "error", error: "bad_message" });
    }
    // Con type string pero desconocido es otro error.
    client.sendJson({ type: "" });
    expect(await client.next()).toEqual({ type: "error", error: "unknown_type" });
    await expectAlive(client);
    expect(h.ran).toHaveLength(0);
    await closeAll([client]);
  });

  it("el hello exige type \"hello\" y version string", async () => {
    h = await startServer({ tracker: new FailureTracker(1000) });
    const base = { token: h.token, client: "vitest" };
    const bad: unknown[] = [
      { ...base, type: "hello", version: 1 },
      { ...base, type: "hello", version: 0.2 },
      { ...base, type: "hello", version: null },
      { ...base, type: "hello", version: ["0.2.0"] },
      { ...base, type: "hello" },
      { ...base, type: "HELLO", version: "0.2.0" },
      { ...base, type: "ping", version: "0.2.0" },
      { ...base, version: "0.2.0" },
    ];
    for (const message of bad) {
      const client = await openClient(h.port);
      client.sendJson(message);
      expect(await client.next(), JSON.stringify(message).replace(h.token, "<token>")).toEqual({
        type: "error",
        error: "auth_failed",
      });
      await client.closed;
    }
    const good = await openClient(h.port);
    good.sendJson({ ...base, type: "hello", version: "0.2.0" });
    expect((await good.next())?.type).toBe("welcome");
    await closeAll([good]);
  });
});

describe("capa platform", () => {
  it("process.platform no aparece en src/ fuera de src/platform/", () => {
    const root = join(import.meta.dirname, "..", "src");
    const files = (readdirSync(root, { recursive: true }) as string[])
      .filter((name) => /\.(ts|js|mts|cts)$/.test(name))
      .map((name) => join(root, name));
    const outside = files.filter((file) => !relative(root, file).startsWith(`platform${sep}`));
    // El recorrido ve los dos lados.
    expect(outside.length).toBeGreaterThanOrEqual(5);
    expect(files.length).toBeGreaterThan(outside.length);
    const pattern = /process\s*(\?\.|\.)\s*platform|process\s*\[\s*["'`]platform/;
    const offenders = outside.filter((file) => pattern.test(readFileSync(file, "utf8")));
    expect(offenders.map((file) => relative(root, file))).toEqual([]);
  });
});

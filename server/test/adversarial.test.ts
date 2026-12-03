// Revisión adversarial del bloqueo por IP y del cupo de conexiones sin
// autenticar: concurrencia, hello duplicado, cortes a medias, reloj y fugas.
// Solo sockets en 127.0.0.1 con puerto efímero; las "otras IP" se inyectan.
import { once } from "node:events";
import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { FailureTracker } from "../src/auth.ts";
import { encodeJson } from "../src/framing.ts";
import { MAX_UNAUTH_PER_IP } from "../src/server.ts";
import type { DeckServerOptions } from "../src/server.ts";
import { drained, expectTrackerAlive, hello, newToken, openClient, startServer, until } from "./helpers.ts";
import type { Client, Harness } from "./helpers.ts";

const LOCAL = "127.0.0.1";
// Direcciones de ejemplo: privadas (RFC 1918) y de documentación (RFC 5737).
const IP_A = "192.168.50.10";
const IP_B = "192.168.50.11";
const PUBLIC_IP = "203.0.113.7";

let h: Harness;
afterEach(async () => {
  await h.close();
});

/** Servidor donde cada conexión nueva "viene" de la IP que se le indique. */
async function startWithIps(overrides: Partial<DeckServerOptions> = {}) {
  const pending: (string | undefined)[] = [];
  h = await startServer({ remoteAddressOf: () => pending.shift(), ...overrides });
  return (ip: string | undefined): Promise<Client> => {
    pending.push(ip);
    return openClient(h.port);
  };
}

async function failOnce(open: () => Promise<Client> = () => openClient(h.port)): Promise<void> {
  const client = await open();
  client.sendJson(hello(newToken()));
  expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
  await client.closed;
}

/** Comprueba que la IP tiene libres exactamente los 2 cupos sin autenticar. */
async function expectBothSlotsFree(open: () => Promise<Client> = () => openClient(h.port)): Promise<void> {
  const first = await open();
  const second = await open();
  const third = await open();
  // La tercera sobra: se corta sin respuesta.
  expect(await third.next()).toBeNull();
  // Las dos primeras estaban adentro al mismo tiempo, sin autenticar.
  first.sendJson(hello(h.token));
  second.sendJson(hello(h.token));
  expect((await first.next())?.type).toBe("welcome");
  expect((await second.next())?.type).toBe("welcome");
  first.destroy();
  second.destroy();
  await Promise.all([first.closed, second.closed, third.closed]);
}

describe("adversarial: conexiones simultáneas desde la misma IP", () => {
  it("el cupo es 2: la tercera sin autenticar se corta sin respuesta y no cuenta como fallo", async () => {
    expect(MAX_UNAUTH_PER_IP).toBe(2);
    const lines: string[] = [];
    h = await startServer({ log: (line) => lines.push(line), tracker: new FailureTracker(1) });
    const first = await openClient(h.port);
    const second = await openClient(h.port);
    for (let i = 0; i < 4; i++) {
      const extra = await openClient(h.port);
      extra.sendJson(hello(h.token)); // ni con el token correcto
      expect(await extra.next()).toBeNull();
      await extra.closed;
    }
    // Con límite de 1 fallo, cualquier fallo anotado habría bloqueado la IP.
    expect(h.tracker.isBlocked(LOCAL)).toBe(false);
    expect(lines.filter((line) => line.includes("ya tiene 2 conexiones sin autenticar"))).toHaveLength(4);

    // Las dos primeras siguen vivas y pueden autenticarse.
    first.sendJson(hello(h.token));
    second.sendJson(hello(h.token));
    expect((await first.next())?.type).toBe("welcome");
    expect((await second.next())?.type).toBe("welcome");
    first.destroy();
    second.destroy();
    await Promise.all([first.closed, second.closed]);
  });

  it("las conexiones ya autenticadas no ocupan cupo", async () => {
    h = await startServer();
    const authed: Client[] = [];
    for (let i = 0; i < 5; i++) {
      const client = await openClient(h.port);
      client.sendJson(hello(h.token));
      expect((await client.next())?.type).toBe("welcome");
      authed.push(client);
    }
    await expectBothSlotsFree();
    for (const client of authed) {
      client.sendJson({ type: "ping" });
      expect(await client.next()).toMatchObject({ type: "pong" });
      client.destroy();
    }
    await Promise.all(authed.map((client) => client.closed));
  });

  it("autenticar y cerrar una conexión no libera el cupo de OTRA que sigue sin autenticar", async () => {
    h = await startServer();
    const parked = await openClient(h.port);
    for (let i = 0; i < 3; i++) {
      const other = await openClient(h.port);
      other.sendJson(hello(h.token));
      expect((await other.next())?.type).toBe("welcome");
      other.destroy();
      await other.closed;
      // Espera a que el servidor vea el cierre: solo queda la estacionada.
      await until(async () => (await connections()) === 1);
    }
    // La estacionada sigue ocupando 1 de 2: entra una más, la siguiente no.
    const second = await openClient(h.port);
    const third = await openClient(h.port);
    expect(await third.next()).toBeNull();
    parked.sendJson(hello(h.token));
    second.sendJson(hello(h.token));
    expect((await parked.next())?.type).toBe("welcome");
    expect((await second.next())?.type).toBe("welcome");
    parked.destroy();
    second.destroy();
    await Promise.all([parked.closed, second.closed, third.closed]);

    function connections(): Promise<number> {
      return new Promise((resolve) => h.server.getConnections((_err, count) => resolve(count)));
    }
  });

  it("el log dice por qué cortó, con la IP y sin el token", async () => {
    const lines: string[] = [];
    h = await startServer({
      log: (line) => lines.push(line),
      helloTimeoutMs: 60,
      tracker: new FailureTracker(1),
    });
    const mute = await openClient(h.port);
    expect(await mute.next()).toEqual({ type: "error", error: "hello_timeout" });
    await mute.closed;
    expect(lines).toEqual([`${LOCAL}: sin hello a tiempo, se corta`]);

    const parked = await openClient(h.port);
    await failOnce();
    parked.sendJson(hello(h.token));
    expect(await parked.next()).toBeNull();
    await parked.closed;
    const late = await openClient(h.port);
    expect(await late.next()).toBeNull();
    await late.closed;
    expect(lines.slice(1)).toEqual([
      `${LOCAL}: autenticación fallida`,
      `${LOCAL}: bloqueada temporalmente, se corta`,
      `conexión rechazada: ${LOCAL} está bloqueada temporalmente`,
    ]);
    expect(lines.join("\n")).not.toContain(h.token);
  });

  it("si el cliente no cierra su lado tras el error, el servidor destruye el socket al segundo", async () => {
    h = await startServer();
    const socket = connect({ host: LOCAL, port: h.port, allowHalfOpen: true });
    socket.on("error", () => {});
    await once(socket, "connect");
    const started = Date.now();
    socket.write(encodeJson(hello(newToken())));
    socket.resume();
    await once(socket, "end"); // el servidor cerró su lado; este cliente no cierra el suyo
    expect(socket.destroyed).toBe(false);
    await drained(h.server);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(900);
    expect(elapsed).toBeLessThan(2500);
    socket.destroy();
  });

  it("el cupo y los fallos son por IP: una IP no gasta los de otra", async () => {
    const openFrom = await startWithIps();
    const a1 = await openFrom(IP_A);
    const a2 = await openFrom(IP_A);
    const a3 = await openFrom(IP_A);
    expect(await a3.next()).toBeNull();

    // B entra aunque A tenga el cupo lleno.
    const b1 = await openFrom(IP_B);
    b1.sendJson(hello(h.token));
    expect((await b1.next())?.type).toBe("welcome");

    a1.destroy();
    a2.destroy();
    await Promise.all([a1.closed, a2.closed, a3.closed]);
    await until0(IP_A);

    for (let i = 0; i < 5; i++) await failOnce(() => openFrom(IP_A));
    expect(h.tracker.isBlocked(IP_A)).toBe(true);
    expect(h.tracker.isBlocked(IP_B)).toBe(false);
    const b2 = await openFrom(IP_B);
    b2.sendJson(hello(h.token));
    expect((await b2.next())?.type).toBe("welcome");
    b1.destroy();
    b2.destroy();
    await Promise.all([b1.closed, b2.closed]);

    /** Espera a que el servidor haya visto cerrarse las conexiones de la IP. */
    async function until0(ip: string): Promise<void> {
      for (;;) {
        const probe = await openFrom(ip);
        probe.sendJson(hello(h.token));
        const answer = await probe.next();
        probe.destroy();
        await probe.closed;
        if (answer?.type === "welcome") return;
      }
    }
  });

  it("16 a la vez con el token correcto: entran como mucho las que tienen cupo y ninguna cuenta como fallo", async () => {
    h = await startServer();
    const clients = await Promise.all(Array.from({ length: 16 }, () => openClient(h.port)));
    for (const client of clients) client.sendJson(hello(h.token));
    const answers = await Promise.all(clients.map((client) => client.next()));
    const welcomed = answers.filter((msg) => msg?.type === "welcome").length;
    expect(welcomed).toBeGreaterThanOrEqual(2);
    // Lo que no entró se cortó sin respuesta: nunca un error de autenticación.
    expect(answers.filter((msg) => msg !== null && msg.type !== "welcome")).toHaveLength(0);
    expect(h.tracker.isBlocked(LOCAL)).toBe(false);
    for (const client of clients) client.destroy();
    await Promise.all(clients.map((client) => client.closed));
    // El contador de fallos sigue vivo después de la ráfaga.
    await expectTrackerAlive(h);
  });
});

describe("adversarial: hello duplicado en la misma conexión", () => {
  it("malo + bueno en el mismo chunk: el segundo ni se evalúa", async () => {
    h = await startServer({ tracker: new FailureTracker(2) });
    const client = await openClient(h.port);
    client.sendRaw(Buffer.concat([encodeJson(hello(newToken())), encodeJson(hello(h.token))]));
    expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
    expect(await client.next()).toBeNull();
    await client.closed;
    // Si el segundo se hubiera evaluado, el "éxito" habría borrado el fallo
    // y este otro fallo no alcanzaría para bloquear.
    await failOnce();
    expect(h.tracker.isBlocked(LOCAL)).toBe(true);
  });

  it("malo + malo en el mismo chunk cuenta un solo fallo", async () => {
    h = await startServer({ tracker: new FailureTracker(2) });
    const client = await openClient(h.port);
    client.sendRaw(Buffer.concat([encodeJson(hello(newToken())), encodeJson(hello(newToken()))]));
    expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
    expect(await client.next()).toBeNull();
    await client.closed;
    expect(h.tracker.isBlocked(LOCAL)).toBe(false);
  });

  it("bueno + bueno: un solo welcome y el cupo no se devuelve dos veces", async () => {
    h = await startServer();
    const client = await openClient(h.port);
    client.sendRaw(Buffer.concat([encodeJson(hello(h.token)), encodeJson(hello(h.token))]));
    expect((await client.next())?.type).toBe("welcome");
    expect(await client.next()).toEqual({ type: "error", error: "unknown_type" });
    // Si el cupo se hubiera devuelto dos veces, ahora entrarían tres.
    await expectBothSlotsFree();
    client.destroy();
    await client.closed;
    await drained(h.server);
    await expectBothSlotsFree();
  });

  it("bueno + malo: el segundo hello no vuelve a autenticar ni cuenta como fallo", async () => {
    h = await startServer({ tracker: new FailureTracker(1) });
    const client = await openClient(h.port);
    client.sendRaw(Buffer.concat([encodeJson(hello(h.token)), encodeJson(hello(newToken()))]));
    expect((await client.next())?.type).toBe("welcome");
    expect(await client.next()).toEqual({ type: "error", error: "unknown_type" });
    expect(h.tracker.isBlocked(LOCAL)).toBe(false);
    client.destroy();
    await client.closed;
    // El tracker sigue vivo: con límite 1, un token malo de verdad sí bloquea.
    await expectTrackerAlive(h, 1);
  });

  it("bueno + malo con el límite normal: después, 5 tokens malos sí bloquean", async () => {
    h = await startServer();
    const client = await openClient(h.port);
    client.sendRaw(Buffer.concat([encodeJson(hello(h.token)), encodeJson(hello(newToken()))]));
    expect((await client.next())?.type).toBe("welcome");
    expect(await client.next()).toEqual({ type: "error", error: "unknown_type" });
    client.destroy();
    await client.closed;
    await expectTrackerAlive(h);
  });
});

describe("adversarial: frames pegados al hello", () => {
  it("hello válido + frame inválido en el mismo chunk: welcome, corte y cero fallos", async () => {
    h = await startServer({ tracker: new FailureTracker(1) });
    const client = await openClient(h.port);
    client.sendRaw(Buffer.concat([encodeJson(hello(h.token)), Buffer.from([0x7f])]));
    expect((await client.next())?.type).toBe("welcome");
    expect(await client.next()).toEqual({ type: "error", error: "bad_frame" });
    await client.closed;
    expect(h.tracker.isBlocked(LOCAL)).toBe(false);
  });

  it("hello válido + frame de más de 1 MB anunciado: corte sin fallo de login", async () => {
    h = await startServer({ tracker: new FailureTracker(1) });
    const client = await openClient(h.port);
    client.sendRaw(Buffer.concat([encodeJson(hello(h.token)), Buffer.from([0x01, 0x00, 0x10, 0x00, 0x01])]));
    expect((await client.next())?.type).toBe("welcome");
    expect(await client.next()).toEqual({ type: "error", error: "bad_frame" });
    await client.closed;
    expect(h.tracker.isBlocked(LOCAL)).toBe(false);
  });

  it("el tope de 4 KB sigue valiendo ANTES de autenticar, también para el propio hello", async () => {
    h = await startServer({ tracker: new FailureTracker(2) });
    // Un hello con el token correcto pero de más de 4 KB.
    const fat = await openClient(h.port);
    fat.sendJson({ ...hello(h.token), relleno: "x".repeat(5000) });
    expect(await fat.next()).toEqual({ type: "error", error: "bad_frame" });
    await fat.closed;
    // Frame grande primero y hello válido detrás: el hello no llega a evaluarse.
    const big = await openClient(h.port);
    big.sendRaw(
      Buffer.concat([encodeJson({ type: "ping", relleno: "x".repeat(5000) }), encodeJson(hello(h.token))]),
    );
    expect(await big.next()).toEqual({ type: "error", error: "bad_frame" });
    expect(await big.next()).toBeNull();
    await big.closed;
    // Los dos contaron como fallo de login.
    expect(h.tracker.isBlocked(LOCAL)).toBe(true);
  });

  it("exactamente 4 KB de hello se acepta", async () => {
    h = await startServer();
    const base = Buffer.byteLength(JSON.stringify({ ...hello(h.token), relleno: "" }));
    const client = await openClient(h.port);
    client.sendJson({ ...hello(h.token), relleno: "x".repeat(4096 - base) });
    expect((await client.next())?.type).toBe("welcome");
    client.destroy();
    await client.closed;
  });
});

describe("adversarial: desconexión a mitad del hello", () => {
  it("cortar con el hello a medias no fuga cupo ni cuenta como fallo", async () => {
    h = await startServer({ tracker: new FailureTracker(1) });
    const half = encodeJson(hello(h.token)).subarray(0, 20);
    for (let i = 0; i < 6; i++) {
      const pair = [await openClient(h.port), await openClient(h.port)];
      for (const client of pair) {
        client.sendRaw(half);
        client.destroy();
      }
      await Promise.all(pair.map((client) => client.closed));
      await drained(h.server);
    }
    expect(h.tracker.isBlocked(LOCAL)).toBe(false);
    await expectBothSlotsFree();
  });

  it("cortar sin mandar nada tampoco", async () => {
    h = await startServer({ tracker: new FailureTracker(1) });
    for (let i = 0; i < 6; i++) {
      const client = await openClient(h.port);
      client.destroy();
      await client.closed;
    }
    await drained(h.server);
    expect(h.tracker.isBlocked(LOCAL)).toBe(false);
    await expectBothSlotsFree();
  });
});

describe("adversarial: el contador de conexiones sin autenticar no se fuga", () => {
  const exits: Record<string, (client: Client, token: string) => Promise<void>> = {
    "timeout sin mandar nada": async (client) => {
      expect(await client.next()).toEqual({ type: "error", error: "hello_timeout" });
    },
    "timeout con el hello a medias": async (client, token) => {
      client.sendRaw(encodeJson(hello(token)).subarray(0, 12));
      expect(await client.next()).toEqual({ type: "error", error: "hello_timeout" });
    },
    "token malo": async (client) => {
      client.sendJson(hello(newToken()));
      expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
    },
    "frame inválido": async (client) => {
      client.sendRaw(Buffer.from([0x09]));
      expect(await client.next()).toEqual({ type: "error", error: "bad_frame" });
    },
    "autenticó y después cerró": async (client, token) => {
      client.sendJson(hello(token));
      expect((await client.next())?.type).toBe("welcome");
      client.destroy();
    },
    "autenticó y después mandó un frame inválido": async (client, token) => {
      client.sendJson(hello(token));
      expect((await client.next())?.type).toBe("welcome");
      client.sendRaw(Buffer.from([0x09]));
      expect(await client.next()).toEqual({ type: "error", error: "bad_frame" });
    },
  };

  for (const [name, exit] of Object.entries(exits)) {
    it(`salida: ${name}`, async () => {
      h = await startServer({ helloTimeoutMs: 150, tracker: new FailureTracker(1000) });
      // Varias rondas con el cupo lleno: una fuga dejaría la IP sin lugar.
      for (let round = 0; round < 3; round++) {
        const pair = [await openClient(h.port), await openClient(h.port)];
        await Promise.all(pair.map((client) => exit(client, h.token)));
        await Promise.all(pair.map((client) => client.closed));
        await drained(h.server);
      }
      await expectBothSlotsFree();
    });
  }

  it("salida: corte por IP bloqueada", async () => {
    let now = 0;
    h = await startServer({ tracker: new FailureTracker(5, 60_000, () => now) });
    const parked = await openClient(h.port);
    for (let i = 0; i < 5; i++) await failOnce();
    parked.sendJson(hello(h.token));
    expect(await parked.next()).toBeNull();
    await parked.closed;
    await drained(h.server);
    now = 60_000;
    await expectBothSlotsFree();
  });
});

describe("adversarial: el reloj avanza durante el bloqueo", () => {
  async function blockWithParked(now: () => number) {
    h = await startServer({ tracker: new FailureTracker(5, 60_000, now) });
    const parked = await openClient(h.port); // abierta antes del bloqueo
    for (let i = 0; i < 5; i++) await failOnce();
    expect(h.tracker.isBlocked(LOCAL)).toBe(true);
    return parked;
  }

  it("1 ms antes de vencer, la conexión estacionada se corta sin respuesta", async () => {
    let now = 0;
    const parked = await blockWithParked(() => now);
    now = 59_999;
    parked.sendJson(hello(h.token));
    expect(await parked.next()).toBeNull();
    await parked.closed;
    expect(h.tracker.isBlocked(LOCAL)).toBe(true);
  });

  it("si el bloqueo vence entre el connect y el hello, entra y empieza de cero", async () => {
    let now = 0;
    const parked = await blockWithParked(() => now);
    now = 60_000;
    parked.sendJson(hello(h.token));
    expect((await parked.next())?.type).toBe("welcome");
    parked.destroy();
    await parked.closed;
    // De cero: hacen falta otros 5 fallos completos.
    for (let i = 0; i < 4; i++) await failOnce();
    expect(h.tracker.isBlocked(LOCAL)).toBe(false);
    await failOnce();
    expect(h.tracker.isBlocked(LOCAL)).toBe(true);
  });

  it("bloqueada: basta el primer byte para cortar, sin esperar el frame entero", async () => {
    let now = 0;
    const parked = await blockWithParked(() => now);
    parked.sendRaw(encodeJson(hello(h.token)).subarray(0, 1));
    expect(await parked.next()).toBeNull();
    await parked.closed;
  });

  it("el bloqueo nace entre dos conexiones ya abiertas: la segunda no llega a probar su token", async () => {
    h = await startServer({ tracker: new FailureTracker(1) });
    const first = await openClient(h.port);
    const second = await openClient(h.port);
    first.sendJson(hello(newToken()));
    expect(await first.next()).toEqual({ type: "error", error: "auth_failed" });
    second.sendJson(hello(h.token));
    expect(await second.next()).toBeNull();
    await Promise.all([first.closed, second.closed]);
    expect(h.tracker.isBlocked(LOCAL)).toBe(true);
  });
});

describe("adversarial: dirección remota", () => {
  it("una IP pública se corta sin respuesta, aunque traiga el token correcto", async () => {
    const lines: string[] = [];
    const openFrom = await startWithIps({ log: (line) => lines.push(line) });
    const client = await openFrom(PUBLIC_IP);
    client.sendJson(hello(h.token));
    expect(await client.next()).toBeNull();
    await client.closed;
    expect(lines).toEqual(["conexión rechazada: IP no privada"]);
    expect(h.ran).toHaveLength(0);
  });

  it("sin dirección remota, IPv6 o mapeada a una pública: también se corta", async () => {
    const openFrom = await startWithIps();
    for (const address of [undefined, "", "::1", "fe80::1", `::ffff:${PUBLIC_IP}`, "no-es-una-ip"]) {
      const client = await openFrom(address);
      client.sendJson(hello(h.token));
      expect(await client.next(), String(address)).toBeNull();
      await client.closed;
    }
  });

  it("una privada mapeada en IPv6 entra y comparte cuenta con su forma IPv4", async () => {
    const openFrom = await startWithIps({ tracker: new FailureTracker(2) });
    const ok = await openFrom(`::ffff:${IP_A}`);
    ok.sendJson(hello(h.token));
    expect((await ok.next())?.type).toBe("welcome");
    ok.destroy();
    await ok.closed;

    await failOnce(() => openFrom(`::FFFF:${IP_A}`));
    await failOnce(() => openFrom(IP_A));
    expect(h.tracker.isBlocked(IP_A)).toBe(true);
    const blocked = await openFrom(`::ffff:${IP_A}`);
    blocked.sendJson(hello(h.token));
    expect(await blocked.next()).toBeNull();
    await blocked.closed;
  });

  it("por defecto usa la dirección real del socket", async () => {
    h = await startServer();
    await failOnce();
    for (let i = 0; i < 4; i++) await failOnce();
    expect(h.tracker.isBlocked(LOCAL)).toBe(true);
  });
});

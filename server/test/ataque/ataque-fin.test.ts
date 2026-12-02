// Ataques del verificador con sockets REALES (sin server.emit).
// Solo 127.0.0.1 y puerto efímero. No arregla nada: solo mide.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { FailureTracker } from "../../src/auth.ts";
import type { Button } from "../../src/buttons.ts";
import { FrameParser, encodeJson } from "../../src/framing.ts";
import {
  MAX_AUTHED,
  MAX_UNAUTH_PER_IP,
  MAX_UNAUTH_TOTAL,
  REAP_FLUSH_MS,
  deckCounters,
  deckStats,
} from "../../src/server.ts";
import type { DeckServerOptions } from "../../src/server.ts";
import { hello, startServer, until } from "../helpers.ts";
import type { Harness } from "../helpers.ts";

const EVICT_UNAUTH = "cupo de conexiones sin autenticar lleno: se desaloja la más vieja";
const EVICT_AUTHED = "cupo de conexiones autenticadas lleno: se desaloja la más inactiva";
const LONG = 600_000;

type KillMode = "rst" | "fin" | "end";
type Gap = "mismo-tick" | "setImmediate" | "2ms";

interface C {
  socket: Socket;
  closed: boolean;
  killed: boolean;
  didConnect: boolean;
  error?: string;
  connected: Promise<void>;
  /** true si llegó algún dato (welcome); false si se cerró antes. */
  answered: Promise<boolean>;
}

let h: Harness | undefined;
let lines: string[] = [];
let drops = 0;
const open = new Set<C>();
const results: Record<string, unknown>[] = [];
let clientErrors: Record<string, number> = {};
const logKinds = (): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const l of lines) {
    const k = l.replace(/[0-9]+[.][0-9]+[.][0-9]+[.][0-9]+/g, "IP");
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
};

/** Destruye los sockets cliente que queden y espera su "close" de verdad. */
async function closeAll(): Promise<void> {
  for (const c of [...open]) c.socket.destroy();
  const limit = Date.now() + 3000;
  while (open.size > 0 && Date.now() < limit) await new Promise((r) => setTimeout(r, 5));
}

afterEach(async () => {
  await closeAll();
  await h?.close();
  h = undefined;
});
afterAll(() => {
  // Fuera del repo: es diagnóstico, no se versiona.
  writeFileSync(join(tmpdir(), "minideck-ataque-resultados.json"), JSON.stringify(results, null, 1));
});

let ipSeq = 0;
const freshIp = (): string => {
  const n = ++ipSeq;
  return `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
};

function dial(withHello: boolean): C {
  const socket = connect({ host: "127.0.0.1", port: h!.port });
  socket.on("error", (err: NodeJS.ErrnoException) => {
    c.error = err.code ?? String(err);
    if (!c.killed) clientErrors[c.error] = (clientErrors[c.error] ?? 0) + 1;
  });
  let onConnected: () => void = () => {};
  let onAnswered: (ok: boolean) => void = () => {};
  const c: C = {
    socket,
    closed: false,
    killed: false,
    didConnect: false,
    connected: new Promise<void>((r) => (onConnected = r)),
    answered: new Promise<boolean>((r) => (onAnswered = r)),
  };
  open.add(c);
  socket.once("connect", () => {
    c.didConnect = true;
    onConnected();
  });
  socket.on("data", () => onAnswered(true));
  socket.on("close", () => {
    c.closed = true;
    open.delete(c);
    onConnected();
    onAnswered(false);
  });
  if (withHello) socket.write(encodeJson(hello(h!.token)));
  return c;
}

function kill(c: C, mode: KillMode): void {
  c.killed = true;
  if (mode === "rst") c.socket.resetAndDestroy();
  else if (mode === "fin") c.socket.destroy();
  else c.socket.end();
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const serverConns = (): Promise<number> =>
  new Promise((r) => h!.server.getConnections((_e, n) => r(n)));

/** Espera a que cliente y servidor coincidan en cuántas conexiones hay. */
async function settle(): Promise<boolean> {
  const limit = Date.now() + 3000;
  let stable = 0;
  for (;;) {
    const n = await serverConns();
    const mine = [...open].filter((c) => !c.closed).length;
    if (n === mine) {
      if (++stable >= 3) return true;
    } else stable = 0;
    if (Date.now() > limit) return false;
    await tick();
  }
}

interface Violations {
  negative: number;
  overCap: number;
  perIpOver: number;
  byIpAbovePending: number;
}

function checkCounters(v: Violations): void {
  const c = deckCounters(h!.server);
  const perIp = Object.values(c.unauthByIp);
  if (c.pending < 0 || c.authed < 0 || perIp.some((n) => n <= 0)) v.negative++;
  if (c.pending > MAX_UNAUTH_TOTAL || c.authed > MAX_AUTHED) v.overCap++;
  if (perIp.some((n) => n > MAX_UNAUTH_PER_IP)) v.perIpOver++;
  if (perIp.reduce((a, b) => a + b, 0) > c.pending) v.byIpAbovePending++;
}

async function boot(addresses?: string[], extra: Partial<DeckServerOptions> = {}): Promise<void> {
  lines = [];
  clientErrors = {};
  drops = 0;
  h = await startServer({
    helloTimeoutMs: LONG,
    idleTimeoutMs: LONG,
    tracker: new FailureTracker(1_000_000_000),
    log: (line) => lines.push(line),
    ...(addresses ? { remoteAddressOf: () => addresses.shift() ?? freshIp() } : {}),
    ...extra,
  });
  h.server.on("drop", () => drops++);
}

interface Plan {
  name: string;
  /** Cuántas sin autenticar se mantienen. */
  unauthTarget: number;
  killUnauth: number;
  killAuthed: number;
  mode: KillMode;
  gap: Gap;
  cycles: number;
}

/**
 * Cupos llenos (6 sin autenticar + 10 autenticadas, todas reales). En cada
 * ciclo mueren las MÁS NUEVAS de cada clase y, tras `gap`, entran reemplazos.
 * Las más viejas siguen vivas: cualquier desalojo le pega a una viva.
 */
async function attack(plan: Plan): Promise<Record<string, unknown>> {
  await boot([]);
  const unauth: C[] = [];
  const authed: C[] = [];
  const topUp = async (): Promise<void> => {
    // Primero las autenticadas: cada login pasa por el cupo sin autenticar, y
    // con ese cupo lleno desalojaría a una viva POR DISEÑO (no es lo que se mide).
    while (authed.length < MAX_AUTHED) {
      while (unauth.length >= MAX_UNAUTH_TOTAL) {
        kill(unauth.pop()!, "fin");
        await settle();
      }
      const c = dial(true);
      if (!(await c.answered) && !c.didConnect) {
        await wait(200);
        continue;
      }
      if (c.closed) throw new Error("relleno: no llegó welcome; log=" + JSON.stringify(lines.slice(-4)) + " stats=" + JSON.stringify(deckCounters(h!.server)));
      await settle();
      authed.push(c);
    }
    while (unauth.length < plan.unauthTarget) {
      const c = dial(false);
      await c.connected;
      await settle();
      if (!c.didConnect) {
        await wait(200);
        continue;
      }
      unauth.push(c);
    }
  };
  await topUp();
  expect(deckStats(h!.server)).toEqual({ unauth: plan.unauthTarget, authed: MAX_AUTHED });
  // Nunca más de 6 pendientes legítimas a la vez: así todo desalojo es un hallazgo.
  expect(plan.unauthTarget + plan.killAuthed).toBeLessThanOrEqual(MAX_UNAUTH_TOTAL);
  lines.length = 0;

  const v: Violations = { negative: 0, overCap: 0, perIpOver: 0, byIpAbovePending: 0 };
  let liveUnauthEvicted = 0;
  let liveAuthedEvicted = 0;
  let newUnauthLost = 0;
  let newAuthedLost = 0;
  let unsettled = 0;
  let cyclesWithLiveEviction = 0;

  for (let cycle = 0; cycle < plan.cycles; cycle++) {
    const deadU = unauth.splice(unauth.length - plan.killUnauth, plan.killUnauth);
    const deadA = authed.splice(authed.length - plan.killAuthed, plan.killAuthed);
    for (const c of [...deadU, ...deadA]) kill(c, plan.mode);
    if (plan.gap === "setImmediate") await tick();
    else if (plan.gap === "2ms") await wait(2);
    const newU = deadU.map(() => dial(false));
    const newA = deadA.map(() => dial(true));
    await Promise.all(newU.map((c) => c.connected));
    const welcomes = await Promise.all(newA.map((c) => c.answered));
    if (!(await settle())) unsettled++;
    checkCounters(v);

    const lostU = unauth.filter((c) => c.closed).length;
    const lostA = authed.filter((c) => c.closed).length;
    liveUnauthEvicted += lostU;
    liveAuthedEvicted += lostA;
    if (lostU + lostA > 0) cyclesWithLiveEviction++;
    newUnauthLost += newU.filter((c) => c.closed && c.didConnect).length;
    newAuthedLost += newA.filter((c, i) => c.didConnect && (!welcomes[i] || c.closed)).length;

    const keepU = [...unauth, ...newU].filter((c) => !c.closed);
    const keepA = [...authed, ...newA].filter((c) => !c.closed);
    unauth.splice(0, unauth.length, ...keepU);
    authed.splice(0, authed.length, ...keepA);
    await topUp();
    checkCounters(v);
  }

  const evictUnauthLogs = lines.filter((l) => l === EVICT_UNAUTH).length;
  const evictAuthedLogs = lines.filter((l) => l === EVICT_AUTHED).length;
  const perIpRejects = lines.filter((l) => l.includes("conexiones sin autenticar") && l.startsWith("conexión rechazada")).length;

  await closeAll();
  await settle();
  await wait(50);
  const final = deckCounters(h!.server);
  const out = {
    ...plan,
    liveUnauthEvicted,
    liveAuthedEvicted,
    cyclesWithLiveEviction,
    evictUnauthLogs,
    evictAuthedLogs,
    newUnauthLost,
    newAuthedLost,
    perIpRejects,
    drops,
    unsettled,
    violations: v,
    final,
    clientErrors,
    logKinds: logKinds(),
  };
  results.push(out);
  console.log(JSON.stringify(out));
  return out;
}

function expectClean(out: Record<string, unknown>): void {
  expect.soft(out.violations).toEqual({ negative: 0, overCap: 0, perIpOver: 0, byIpAbovePending: 0 });
  expect.soft(out.final).toEqual({ pending: 0, authed: 0, unauthByIp: {} });
  expect.soft(out.drops).toBe(0);
  expect.soft(out.newUnauthLost).toBe(0);
  expect.soft(out.newAuthedLost).toBe(0);
  expect.soft(out.liveUnauthEvicted).toBe(0);
  expect.soft(out.liveAuthedEvicted).toBe(0);
}

const MODES: KillMode[] = ["rst", "fin", "end"];
// 150 en todos los modos: con más, la corrida agota los puertos efímeros de Windows.
const cyclesFor = (_mode: KillMode): number => 150;
const GAPS: Gap[] = ["mismo-tick", "setImmediate", "2ms"];

// Limitación conocida: con socket.end() el FIN del cliente sale después del SYN
// de la conexión nueva; el servidor no puede saber que la vieja murió. El
// cliente reconecta con backoff. El verificador lo clasificó como no-hallazgo.
// Solo los 4 escenarios «end · mismo tick» que lo reproducen usan it.fails.
const knownEndSameTick = (mode: KillMode, gap: Gap, applies: boolean) =>
  mode === "end" && gap === "mismo-tick" && applies ? it.fails : it;

describe("ataque: una muere justo antes de que otra llene el cupo (sockets reales)", () => {
  for (const mode of MODES) {
    for (const gap of GAPS) {
      knownEndSameTick(mode, gap, true)(`sin autenticar · ${mode} · ${gap}`, { timeout: 120_000 }, async () => {
        expectClean(await attack({ name: "1-unauth", unauthTarget: 6, killUnauth: 1, killAuthed: 0, mode, gap, cycles: 150 }));
      });
      it(`autenticada · ${mode} · ${gap}`, { timeout: 120_000 }, async () => {
        expectClean(await attack({ name: "1-authed", unauthTarget: 5, killUnauth: 0, killAuthed: 1, mode, gap, cycles: 150 }));
      });
    }
  }
});

describe("ataque: ráfaga de muertes, 150 ciclos (sockets reales)", () => {
  // El último campo: si el escenario reproduce la limitación conocida con «end».
  const BURSTS: [string, number, number, number, boolean][] = [
    ["mueren 3 de 6 sin autenticar y entran 3", 6, 3, 0, true],
    ["mueren las 6 sin autenticar y entran 6", 6, 6, 0, false],
    ["mueren 5 de 10 autenticadas y entran 5", 0, 0, 5, false],
    ["mixta: mueren 2 de 4 sin autenticar y 2 de 10 autenticadas", 4, 2, 2, true],
  ];
  for (const [label, unauthTarget, killUnauth, killAuthed, known] of BURSTS) {
    for (const mode of MODES) {
      knownEndSameTick(mode, "mismo-tick", known)(`${label}, reemplazo en el mismo tick · ${mode}`, { timeout: 300_000 }, async () => {
        expectClean(
          await attack({ name: `rafaga: ${label}`, unauthTarget, killUnauth, killAuthed, mode, gap: "mismo-tick", cycles: cyclesFor(mode) }),
        );
      });
    }
  }
});

describe("ataque: reconexión rápida desde la misma IP real (127.0.0.1), 150 ciclos", () => {
  for (const mode of MODES) {
    for (const gap of GAPS) {
      knownEndSameTick(mode, gap, true)(`las 2 sin autenticar de la IP mueren y reconectan 2 · ${mode} · ${gap}`, { timeout: 300_000 }, async () => {
        await boot();
        const v: Violations = { negative: 0, overCap: 0, perIpOver: 0, byIpAbovePending: 0 };
        let pair: C[] = [];
        let refused = 0;
        let maxLive = 0;
        const fill = async (): Promise<void> => {
          while (pair.length < MAX_UNAUTH_PER_IP) {
            const c = dial(false);
            await c.connected;
            await settle();
            if (!c.didConnect) {
              await wait(200);
              continue;
            }
            if (c.closed) throw new Error("relleno rechazado con la IP ya drenada; log=" + JSON.stringify(lines.slice(-4)) + " err=" + c.error + " didConnect=" + c.didConnect + " stats=" + JSON.stringify(deckCounters(h!.server)) + " conns=" + (await serverConns()));
            pair.push(c);
          }
        };
        await fill();
        for (let cycle = 0; cycle < cyclesFor(mode); cycle++) {
          for (const c of pair) kill(c, mode);
          if (gap === "setImmediate") await tick();
          else if (gap === "2ms") await wait(2);
          const fresh = [dial(false), dial(false)];
          await Promise.all(fresh.map((c) => c.connected));
          await settle();
          checkCounters(v);
          maxLive = Math.max(maxLive, deckStats(h!.server).unauth, await serverConns());
          refused += fresh.filter((c) => c.closed && c.didConnect).length;
          pair = fresh.filter((c) => !c.closed);
          await fill();
        }
        const perIpRejects = lines.filter((l) => l.startsWith("conexión rechazada")).length;
        await closeAll();
        await settle();
        await wait(50);
        const final = deckCounters(h!.server);
        const out = { name: "misma-ip", mode, gap, cycles: cyclesFor(mode), refused, perIpRejects, maxLive, drops, violations: v, final, clientErrors, logKinds: logKinds() };
        results.push(out);
        console.log(JSON.stringify(out));
        expect.soft(v).toEqual({ negative: 0, overCap: 0, perIpOver: 0, byIpAbovePending: 0 });
        expect.soft(final).toEqual({ pending: 0, authed: 0, unauthByIp: {} });
        expect.soft(maxLive).toBeLessThanOrEqual(MAX_UNAUTH_PER_IP);
        expect.soft(refused).toBe(0);
        expect.soft(perIpRejects).toBe(0);
      });
    }
  }
});

describe("deckCounters: solo lectura y sin datos de más", () => {
  it("modificar lo devuelto no cambia el estado del servidor ni los cupos", async () => {
    await boot(["192.168.70.10", "192.168.70.10"]);
    const a = dial(false);
    await a.connected;
    await settle();
    const got = deckCounters(h!.server);
    expect(got).toEqual({ pending: 1, authed: 0, unauthByIp: { "192.168.70.10": 1 } });
    expect(Object.keys(got).sort()).toEqual(["authed", "pending", "unauthByIp"]);
    got.pending = -5;
    got.authed = 99;
    got.unauthByIp["192.168.70.10"] = 99;
    got.unauthByIp["192.168.70.99"] = 2;
    delete got.unauthByIp["192.168.70.10"];
    expect(deckCounters(h!.server)).toEqual({ pending: 1, authed: 0, unauthByIp: { "192.168.70.10": 1 } });
    const stats = deckStats(h!.server) as { unauth: number; authed: number };
    stats.unauth = 99;
    expect(deckStats(h!.server)).toEqual({ unauth: 1, authed: 0 });
    // El cupo por IP sigue en 1: la segunda de la misma IP entra.
    const b = dial(false);
    await b.connected;
    await settle();
    expect(b.closed).toBe(false);
    expect(deckCounters(h!.server).unauthByIp).toEqual({ "192.168.70.10": 2 });
    // Nada del token ni del host en lo expuesto.
    const dump = JSON.stringify([deckCounters(h!.server), deckStats(h!.server)]);
    expect(dump).not.toContain(h!.token);
    expect(dump).not.toContain("equipo-de-prueba");
  });

  it("solo conoce servidores de MiniDeck", () => {
    expect(() => deckCounters({} as never)).toThrow("deckCounters: no es un servidor de MiniDeck");
  });
});

// ---------------------------------------------------------------------------
// Revisión adversarial del reap por readableEnded (FIN del cliente ya leído).
// ---------------------------------------------------------------------------

/** Welcome de ~850 KB. */
const BIG_BUTTONS: Button[] = Array.from({ length: 1000 }, (_, i) => ({
  id: `b${i}`,
  // El welcome lleva la lista dos veces (buttons y profiles) y debe caber en 1 MB.
  label: "x".repeat(350),
  color: "#112233",
  action: { type: "hotkey", keys: ["ctrl", "c"] },
}));
const PINGS = 50_000;
/**
 * hello + PINGS pings + FIN en un solo envío. Welcome + pongs suman ~1,8 MB:
 * con el cliente sin leer, el loopback de Windows deja ~1 MB en el buffer
 * del socket del servidor (medido), así que queda muerto con bytes por mandar.
 */
const helloPingsFin = (): Buffer =>
  Buffer.concat([encodeJson(hello(h!.token)), ...Array.from({ length: PINGS }, () => encodeJson({ type: "ping" }))]);

interface Raw {
  socket: Socket;
  /** Mensajes JSON completos recibidos. */
  msgs: Record<string, unknown>[];
  closed: Promise<void>;
}

/** Cliente crudo. `paused`: no lee nada hasta que se llame socket.resume(). */
function rawClient(paused: boolean): Raw {
  const socket = connect({ host: "127.0.0.1", port: h!.port });
  if (paused) socket.pause();
  const parser = new FrameParser();
  const msgs: Record<string, unknown>[] = [];
  socket.on("error", () => {});
  socket.on("data", (chunk: Buffer) => {
    parser.push(chunk);
    for (let f = parser.next(); f !== null; f = parser.next()) msgs.push(JSON.parse(f.payload.toString("utf8")));
  });
  const closed = new Promise<void>((r) => socket.on("close", () => r()));
  return { socket, msgs, closed };
}

/** El próximo socket que el servidor acepte (del lado del servidor). */
const nextServerSocket = (): Promise<Socket> => new Promise((r) => h!.server.once("connection", r));

describe("adversarial: FIN del cliente ya leído (readableEnded)", () => {
  it("hello + FIN en el mismo paquete: el hello se procesa (welcome, sin fallo) aunque otra conexión dispare el reap", async () => {
    await boot();
    const failures = vi.spyOn(h!.tracker, "recordFailure");
    for (let i = 0; i < 30; i++) {
      const a = rawClient(false);
      await new Promise<void>((r) => a.socket.once("connect", () => r()));
      // Datos y FIN en una sola llamada: salen juntos.
      a.socket.end(encodeJson(hello(h!.token)));
      // En el mismo tick, otra conexión: handleConnection corre reapDead.
      const trigger = dial(false);
      await a.closed;
      expect(a.msgs[0]?.type).toBe("welcome");
      await trigger.connected;
      trigger.socket.destroy();
      await settle();
    }
    expect(failures).not.toHaveBeenCalled();
    expect(lines.filter((l) => l.includes("fallida"))).toEqual([]);
    expect(drops).toBe(0);
    await wait(50);
    expect(deckCounters(h!.server)).toEqual({ pending: 0, authed: 0, unauthByIp: {} });
  });

  it("hello + FIN con welcome pendiente de salir: el reap libera el cupo ya pero no corta el welcome", async () => {
    await boot(undefined, { buttons: BIG_BUTTONS });
    const failures = vi.spyOn(h!.tracker, "recordFailure");
    const serverSide = nextServerSocket();
    const a = rawClient(true);
    await new Promise<void>((r) => a.socket.once("connect", () => r()));
    a.socket.end(helloPingsFin());
    const s = await serverSide;
    await until(() => s.readableEnded && deckCounters(h!.server).authed === 1);
    // La rama que se prueba: muerta (FIN leído) pero con bytes por mandar.
    expect(s.destroyed).toBe(false);
    expect(s.writableLength).toBeGreaterThan(0);
    expect(deckStats(h!.server)).toEqual({ unauth: 0, authed: 0 });

    const trigger = dial(false);
    await trigger.connected;
    await until(() => deckCounters(h!.server).pending === 1);
    // Cupo devuelto ya, sin esperar el close ni cortar lo pendiente.
    expect(deckCounters(h!.server).authed).toBe(0);
    expect(s.destroyed).toBe(false);

    a.socket.resume();
    await a.closed;
    expect(a.msgs[0]?.type).toBe("welcome");
    expect((a.msgs[0]?.buttons as unknown[]).length).toBe(BIG_BUTTONS.length);
    // Ni un byte cortado: llegan todos los pongs.
    expect(a.msgs.length).toBe(1 + PINGS);
    expect(a.msgs.slice(1).every((m) => m.type === "pong")).toBe(true);
    expect(failures).not.toHaveBeenCalled();
    expect(drops).toBe(0);
  });

  it("FIN a mitad de un frame: se da por muerta sin contar fallo y el cupo de la IP queda libre", async () => {
    const X = "10.77.0.1";
    await boot([X, X, X]);
    const failures = vi.spyOn(h!.tracker, "recordFailure");
    const serverSide = nextServerSocket();
    const a = rawClient(false);
    await new Promise<void>((r) => a.socket.once("connect", () => r()));
    const frame = encodeJson(hello(h!.token));
    a.socket.end(frame.subarray(0, 9));
    const s = await serverSide;
    const b = dial(false);
    await b.connected;
    await until(() => s.readableEnded || s.destroyed);
    // Tercera de la misma IP: entra porque la de frame cortado ya no cuenta.
    const c = dial(false);
    await c.connected;
    await settle();
    expect(b.closed).toBe(false);
    expect(c.closed).toBe(false);
    expect(deckCounters(h!.server)).toEqual({ pending: 2, authed: 0, unauthByIp: { [X]: 2 } });
    expect(deckStats(h!.server)).toEqual({ unauth: 2, authed: 0 });
    await a.closed;
    expect(a.msgs).toEqual([]);
    expect(failures).not.toHaveBeenCalled();
    expect(lines.filter((l) => l.startsWith("conexión rechazada"))).toEqual([]);
    expect(drops).toBe(0);
  });

  it("close tardío después del reap por readableEnded: ningún contador se descuenta dos veces", async () => {
    const X = "10.77.0.2";
    await boot([X, X, X], { buttons: BIG_BUTTONS });
    const serverSide = nextServerSocket();
    // A: autentica, manda FIN y no lee: su socket queda vivo hasta REAP_FLUSH_MS.
    const a = rawClient(true);
    await new Promise<void>((r) => a.socket.once("connect", () => r()));
    a.socket.end(helloPingsFin());
    const s = await serverSide;
    await until(() => s.readableEnded && deckCounters(h!.server).authed === 1);
    expect(s.writableLength).toBeGreaterThan(0);
    let lateClose = false;
    s.once("close", () => (lateClose = true));

    // B y C, misma IP que A: B dispara el reap de A.
    const b = dial(false);
    await b.connected;
    expect(deckCounters(h!.server)).toEqual({ pending: 1, authed: 0, unauthByIp: { [X]: 1 } });
    expect(lateClose).toBe(false);
    const c = dial(false);
    await c.connected;
    await until(() => deckCounters(h!.server).pending === 2);

    // El close de A llega tarde (lo fuerza el tope de REAP_FLUSH_MS).
    await until(() => lateClose, REAP_FLUSH_MS + 2000);
    await wait(20);
    expect(deckCounters(h!.server)).toEqual({ pending: 2, authed: 0, unauthByIp: { [X]: 2 } });
    expect(deckStats(h!.server)).toEqual({ unauth: 2, authed: 0 });
    expect(b.closed).toBe(false);
    expect(c.closed).toBe(false);
    expect(drops).toBe(0);
    a.socket.destroy();
  });
});

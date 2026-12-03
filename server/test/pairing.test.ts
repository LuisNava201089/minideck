// Emparejamiento con código de 6 dígitos: unidad (PairingSession) e
// integración contra el servidor real en 127.0.0.1.
import { afterEach, describe, expect, it, vi } from "vitest";
import { FailureTracker } from "../src/auth.ts";
import { PAIR_CODE_TTL_MS, PAIR_MAX_FAILURES, PairingSession, newPairCode } from "../src/pairing.ts";
import type { PairEnd } from "../src/pairing.ts";
import { encodeJson } from "../src/framing.ts";
import { drained, hello, openClient, startServer } from "./helpers.ts";
import type { Harness } from "./helpers.ts";

function pair(code: unknown): Record<string, unknown> {
  return { type: "pair", code, client: "vitest", version: "0.3.0" };
}

/** Código distinto del vigente (mismo formato). */
function otherCode(code: string): string {
  return ((Number(code) + 1) % 1_000_000).toString().padStart(6, "0");
}

function clock(start = 1000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("PairingSession", () => {
  afterEach(() => vi.restoreAllMocks());

  it("genera 6 dígitos con crypto, nunca con Math.random", () => {
    const spy = vi.spyOn(Math, "random");
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const code = newPairCode();
      expect(code).toMatch(/^[0-9]{6}$/);
      seen.add(code);
    }
    expect(seen.size).toBeGreaterThan(190);
    expect(spy).not.toHaveBeenCalled();
  });

  it("sin código vigente responde off", () => {
    const s = new PairingSession();
    expect(s.isActive()).toBe(false);
    expect(s.tryConsume("123456")).toBe("off");
  });

  it("código correcto: ok una sola vez (reusado = off)", () => {
    const ends: PairEnd[] = [];
    const s = new PairingSession({ onEnd: (w) => ends.push(w) });
    const code = s.newCode();
    expect(s.isActive()).toBe(true);
    expect(s.tryConsume(code)).toBe("ok");
    expect(s.isActive()).toBe(false);
    expect(s.tryConsume(code)).toBe("off");
    expect(ends).toEqual(["used"]);
  });

  it("código incorrecto o con otro formato: invalid y el código sigue valiendo", () => {
    const s = new PairingSession();
    const code = s.newCode();
    for (const bad of [otherCode(code), code.slice(0, 5), `${code}0`, ` ${code}`, Number(code), null, "abcdef"]) {
      expect(s.tryConsume(bad)).toBe("invalid");
    }
    expect(s.tryConsume(code)).toBe("ok");
  });

  it("vence a los 120 s exactos (reloj inyectado)", () => {
    const c = clock();
    const ends: PairEnd[] = [];
    const s = new PairingSession({ now: c.now, onEnd: (w) => ends.push(w) });
    const code = s.newCode();
    c.advance(PAIR_CODE_TTL_MS - 1);
    expect(s.isActive()).toBe(true);
    c.advance(1);
    expect(s.tryConsume(code)).toBe("off");
    expect(ends).toEqual(["expired"]);
  });

  it("vence solo por timer, aunque nadie lo consulte", () => {
    vi.useFakeTimers();
    try {
      const ends: PairEnd[] = [];
      const s = new PairingSession({ now: () => 0, onEnd: (w) => ends.push(w) });
      s.newCode();
      vi.advanceTimersByTime(PAIR_CODE_TTL_MS - 1);
      expect(ends).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(ends).toEqual(["expired"]);
      expect(s.isActive()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("10 fallos en total anulan el código; el 9.º todavía no", () => {
    const ends: PairEnd[] = [];
    const s = new PairingSession({ onEnd: (w) => ends.push(w) });
    const code = s.newCode();
    for (let i = 0; i < PAIR_MAX_FAILURES - 1; i++) expect(s.tryConsume(otherCode(code))).toBe("invalid");
    expect(s.isActive()).toBe(true);
    expect(s.tryConsume(otherCode(code))).toBe("invalid");
    expect(ends).toEqual(["annulled"]);
    expect(s.tryConsume(code)).toBe("off");
  });

  it("código nuevo: anula el anterior y reinicia el contador de fallos", () => {
    const codes = ["111111", "222222"];
    const ends: PairEnd[] = [];
    const s = new PairingSession({ generate: () => codes.shift() as string, onEnd: (w) => ends.push(w) });
    s.newCode();
    for (let i = 0; i < PAIR_MAX_FAILURES - 1; i++) s.tryConsume("000000");
    s.newCode();
    expect(ends).toEqual(["replaced"]);
    expect(s.tryConsume("111111")).toBe("invalid");
    // Con el contador reiniciado, 8 fallos más no lo anulan (llevaría 9).
    for (let i = 0; i < PAIR_MAX_FAILURES - 2; i++) s.tryConsume("000000");
    expect(s.tryConsume("222222")).toBe("ok");
  });

  it("usado o detenido, el timer ya no avisa 'expired' después", () => {
    vi.useFakeTimers();
    try {
      const ends: PairEnd[] = [];
      const used = new PairingSession({ now: () => 0, onEnd: (w) => ends.push(w) });
      used.tryConsume(used.newCode());
      const stopped = new PairingSession({ now: () => 0, onEnd: (w) => ends.push(w) });
      stopped.newCode();
      stopped.stop();
      vi.advanceTimersByTime(PAIR_CODE_TTL_MS * 2);
      expect(ends).toEqual(["used"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stop() olvida el código sin avisar", () => {
    const ends: PairEnd[] = [];
    const s = new PairingSession({ onEnd: (w) => ends.push(w) });
    const code = s.newCode();
    s.stop();
    expect(s.tryConsume(code)).toBe("off");
    expect(ends).toEqual([]);
  });
});

describe("pair en el servidor", () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  async function boot(remote?: () => string) {
    const logs: string[] = [];
    const pairing = new PairingSession();
    h = await startServer({
      pairing,
      log: (line) => logs.push(line),
      ...(remote ? { remoteAddressOf: remote } : {}),
    });
    return { h, logs, pairing, code: pairing.newCode() };
  }

  it("código correcto → paired; hello en la misma conexión → welcome", async () => {
    const { h, logs, code } = await boot();
    const c = await openClient(h.port);
    c.sendJson(pair(code));
    expect(await c.next()).toEqual({ type: "paired", token: h.token, host: "equipo-de-prueba" });
    c.sendJson(hello(h.token));
    expect((await c.next())?.type).toBe("welcome");
    c.sendJson({ type: "ping" });
    expect(await c.next()).toMatchObject({ type: "pong" });
    c.destroy();
    expect(logs.join("\n")).toContain("emparejamiento correcto");
    expect(logs.join("\n")).not.toContain(h.token);
    expect(logs.join("\n")).not.toContain(code);
  });

  it("después de paired, hello en una conexión nueva también sirve", async () => {
    const { h, code } = await boot();
    const c = await openClient(h.port);
    c.sendJson(pair(code));
    const paired = await c.next();
    c.destroy();
    await c.closed;
    const d = await openClient(h.port);
    d.sendJson(hello(paired?.token as string));
    expect((await d.next())?.type).toBe("welcome");
    d.destroy();
    // Cerrar la de pair sin mandar hello no es un fallo.
    await drained(h.server);
    expect(h.tracker.isBlocked("127.0.0.1")).toBe(false);
  });

  it("código incorrecto → auth_failed, cierre, cuenta como fallo de la IP y gasta el cupo global de 10", async () => {
    const tracker = new FailureTracker(2);
    const pairing = new PairingSession();
    const code = pairing.newCode();
    // Las 2 primeras salen de la IP que se bloquea; las siguientes, de una IP
    // distinta cada una (con 1 fallo ninguna llega al bloqueo).
    const others = Array.from({ length: 8 }, (_, i) => `192.168.1.${30 + i}`);
    let n = 0;
    const blockedIp = "192.168.1.20";
    h = await startServer({
      pairing,
      tracker,
      remoteAddressOf: () => {
        const i = n++;
        return (i < 2 ? blockedIp : others[(i - 2) % others.length]) as string;
      },
    });
    const wrongAttempt = async (): Promise<void> => {
      const c = await openClient(h!.port);
      c.sendJson(pair(otherCode(code)));
      expect(await c.next()).toEqual({ type: "error", error: "auth_failed" });
      await c.closed;
    };
    for (let i = 0; i < 2; i++) await wrongAttempt();
    expect(tracker.isBlocked(blockedIp)).toBe(true);

    // Con los 2 de arriba, 9 fallos en total: el código todavía vale.
    for (let i = 0; i < PAIR_MAX_FAILURES - 3; i++) await wrongAttempt();
    expect(pairing.isActive()).toBe(true);
    // El 10.º lo anula: el código real ya no empareja.
    await wrongAttempt();
    expect(pairing.isActive()).toBe(false);
    for (const ip of others) expect(tracker.isBlocked(ip)).toBe(false);
    const late = await openClient(h.port);
    late.sendJson(pair(code));
    expect(await late.next()).toEqual({ type: "error", error: "auth_failed", detail: "pairing_off" });
  });

  it("código vencido → pairing_off", async () => {
    const c0 = clock();
    const pairing = new PairingSession({ now: c0.now });
    const code = pairing.newCode();
    h = await startServer({ pairing });
    c0.advance(PAIR_CODE_TTL_MS);
    const c = await openClient(h.port);
    c.sendJson(pair(code));
    expect(await c.next()).toEqual({ type: "error", error: "auth_failed", detail: "pairing_off" });
    await c.closed;
  });

  it("código reusado → pairing_off", async () => {
    const { h, code } = await boot();
    const a = await openClient(h.port);
    a.sendJson(pair(code));
    expect((await a.next())?.type).toBe("paired");
    a.destroy();
    const b = await openClient(h.port);
    b.sendJson(pair(code));
    expect(await b.next()).toEqual({ type: "error", error: "auth_failed", detail: "pairing_off" });
  });

  it("pair fuera del modo emparejamiento → auth_failed + pairing_off y cuenta como fallo", async () => {
    const tracker = new FailureTracker(1);
    h = await startServer({ tracker });
    const c = await openClient(h.port);
    c.sendJson(pair("123456"));
    expect(await c.next()).toEqual({ type: "error", error: "auth_failed", detail: "pairing_off" });
    await c.closed;
    expect(tracker.isBlocked("127.0.0.1")).toBe(true);
  });

  it("pair mal formado → auth_failed sin gastar intentos del código", async () => {
    const { h, code, pairing } = await boot();
    for (const bad of [
      { type: "pair", code },
      { type: "pair", code, client: "x".repeat(65), version: "0.3.0" },
      { type: "pair", code, client: "vitest", version: 3 },
    ]) {
      const c = await openClient(h.port);
      c.sendJson(bad);
      expect(await c.next()).toEqual({ type: "error", error: "auth_failed" });
      await c.closed;
    }
    expect(pairing.isActive()).toBe(true);
  });

  it("pair mal formado y pair duplicado cuentan como fallo de la IP; client de 64 vale", async () => {
    const tracker = new FailureTracker(2);
    const logs: string[] = [];
    const pairing = new PairingSession();
    const code = pairing.newCode();
    h = await startServer({ pairing, tracker, log: (l) => logs.push(l) });
    const ok = await openClient(h.port);
    ok.sendJson({ ...pair(code), client: "x".repeat(64) });
    expect((await ok.next())?.type).toBe("paired");
    ok.sendJson(pair(code)); // duplicado: 1.er fallo
    expect((await ok.next())?.error).toBe("auth_failed");
    await ok.closed;
    expect(tracker.isBlocked("127.0.0.1")).toBe(false);
    const bad = await openClient(h.port);
    bad.sendJson({ type: "pair", code }); // mal formado: 2.º fallo
    expect((await bad.next())?.error).toBe("auth_failed");
    await bad.closed;
    expect(tracker.isBlocked("127.0.0.1")).toBe(true);
    const text = logs.join("\n");
    expect(text).toContain("127.0.0.1: emparejamiento fallido");
    expect(text).not.toContain(h.token);
  });

  it("los fallos de pair se loguean sin código ni token", async () => {
    const booted = await boot();
    const { logs, code } = booted;
    const wrong = await openClient(booted.h.port);
    wrong.sendJson(pair(otherCode(code)));
    await wrong.closed;
    const token = booted.h.token;
    const off = await startServer({ log: (l) => logs.push(l) });
    const c = await openClient(off.port);
    c.sendJson(pair(code));
    await c.closed;
    await off.close();
    const text = logs.join("\n");
    expect(text).toContain("127.0.0.1: emparejamiento fallido\n");
    expect(text).toContain("emparejamiento fallido (no está en modo emparejamiento)");
    expect(text).not.toContain(code);
    expect(text).not.toContain(token);
    expect(text).not.toContain(off.token);
  });

  it("pair duplicado en la misma conexión → auth_failed (y el código ya se usó)", async () => {
    const { h, code } = await boot();
    const c = await openClient(h.port);
    c.sendJson(pair(code));
    expect((await c.next())?.type).toBe("paired");
    c.sendJson(pair(code));
    expect(await c.next()).toEqual({ type: "error", error: "auth_failed" });
    await c.closed;
  });

  it("pair malo + pair bueno en el mismo paquete: el segundo ni se evalúa", async () => {
    const { h, code, pairing } = await boot();
    const c = await openClient(h.port);
    c.sendRaw(Buffer.concat([encodeJson(pair(otherCode(code))), encodeJson(pair(code))]));
    expect(await c.next()).toEqual({ type: "error", error: "auth_failed" });
    expect(await c.next()).toBeNull();
    expect(pairing.isActive()).toBe(true);
  });

  it("dos clientes con el mismo código a la vez: gana exactamente uno", async () => {
    const { h, code } = await boot();
    const [a, b] = await Promise.all([openClient(h.port), openClient(h.port)]);
    a.sendJson(pair(code));
    b.sendJson(pair(code));
    const answers = await Promise.all([a.next(), b.next()]);
    const types = answers.map((m) => m?.type).sort();
    expect(types).toEqual(["error", "paired"]);
    a.destroy();
    b.destroy();
  });

  it("fuerza bruta desde varias IPs: al 10.º fallo el código se anula", async () => {
    const ips = ["192.168.1.10", "192.168.1.11", "192.168.1.12"];
    let n = 0;
    // Cada conexión sale de la siguiente IP: 10 fallos = 4 + 3 + 3, nadie llega a 5.
    const { h, code, pairing } = await boot(() => ips[n++ % ips.length] as string);
    for (let i = 0; i < PAIR_MAX_FAILURES; i++) {
      expect(pairing.isActive()).toBe(true);
      const c = await openClient(h.port);
      c.sendJson(pair(otherCode(code)));
      expect((await c.next())?.error).toBe("auth_failed");
      await c.closed;
    }
    for (const ip of ips) expect(h.tracker.isBlocked(ip)).toBe(false);
    expect(pairing.isActive()).toBe(false);
    const c = await openClient(h.port);
    c.sendJson(pair(code));
    expect(await c.next()).toEqual({ type: "error", error: "auth_failed", detail: "pairing_off" });
  });

  it("IP bloqueada: pair con el código correcto se corta sin respuesta y no lo gasta", async () => {
    const tracker = new FailureTracker(1);
    const pairing = new PairingSession();
    const code = pairing.newCode();
    h = await startServer({ pairing, tracker });
    tracker.recordFailure("127.0.0.1");
    const c = await openClient(h.port);
    c.sendJson(pair(code));
    expect(await c.next()).toBeNull();
    expect(pairing.isActive()).toBe(true);
  });

  it("pair respeta el tope de 4 KB antes de autenticar", async () => {
    const { h, pairing } = await boot();
    const c = await openClient(h.port);
    c.sendJson({ ...pair("123456"), pad: "x".repeat(5000) });
    expect(await c.next()).toEqual({ type: "error", error: "bad_frame" });
    expect(pairing.isActive()).toBe(true);
  });

  it("tras paired, sin hello, el timer de 3 s sigue corriendo", async () => {
    const pairing = new PairingSession();
    const code = pairing.newCode();
    h = await startServer({ pairing, helloTimeoutMs: 100 });
    const c = await openClient(h.port);
    c.sendJson(pair(code));
    expect((await c.next())?.type).toBe("paired");
    expect(await c.next()).toEqual({ type: "error", error: "hello_timeout" });
    await c.closed;
  });
});

// Casos de ruptura escritos por el verificador. NO arreglan nada: cada prueba
// afirma lo que la spec promete, así que FALLA mientras el hueco exista.
// Solo usa sockets en 127.0.0.1 con puerto efímero y un runAction falso.
import { afterEach, describe, expect, it } from "vitest";
import { FailureTracker } from "../src/auth.ts";
import { encodeJson } from "../src/framing.ts";
import { isPrivateIPv4 } from "../src/net.ts";
import { expectTrackerAlive, hello, newToken, openClient, startServer } from "./helpers.ts";
import type { Harness } from "./helpers.ts";

describe("ruptura: bloqueo por IP", () => {
  let h: Harness;
  afterEach(async () => {
    await h.close();
  });

  it("A) 16 conexiones abiertas a la vez no deben poder probar más de 5 tokens", async () => {
    h = await startServer();
    // Todas pasan el chequeo isBlocked() al conectar, cuando aún hay 0 fallos.
    const clients = await Promise.all(Array.from({ length: 16 }, () => openClient(h.port)));
    for (const client of clients) client.sendJson(hello(newToken()));
    const answers = await Promise.all(clients.map((client) => client.next()));
    await Promise.all(clients.map((client) => client.closed));
    // Cada "auth_failed" es un token que el servidor SÍ comparó.
    const evaluated = answers.filter((msg) => msg?.error === "auth_failed").length;
    expect(evaluated).toBeLessThanOrEqual(5);
  });

  it("B) con la IP ya bloqueada, una conexión abierta antes no debe poder autenticarse", async () => {
    h = await startServer();
    const parked = await openClient(h.port); // abierta antes del bloqueo, sin mandar nada
    for (let i = 0; i < 5; i++) {
      const client = await openClient(h.port);
      client.sendJson(hello(newToken()));
      await client.next();
      await client.closed;
    }
    expect(h.tracker.isBlocked("127.0.0.1")).toBe(true);

    parked.sendJson(hello(h.token));
    const answer = await parked.next();
    parked.destroy();
    await parked.closed;
    expect(answer?.type).not.toBe("welcome"); // la IP está bloqueada 60 s
    expect(h.tracker.isBlocked("127.0.0.1")).toBe(true); // y el bloqueo no debe borrarse
  });

  it("C) un intento por minuto, para siempre: los fallos sueltos nunca caducan", () => {
    // No es bypass sino lo contrario: 4 fallos de hoy + 1 de la semana que viene = bloqueo.
    let now = 0;
    const tracker = new FailureTracker(5, 60_000, () => now);
    for (let i = 0; i < 4; i++) tracker.recordFailure("192.168.0.10");
    now += 7 * 24 * 3600 * 1000;
    tracker.recordFailure("192.168.0.10");
    expect(tracker.isBlocked("192.168.0.10")).toBe(false);
  });
});

describe("ruptura: hello y tope de 4 KB", () => {
  let h: Harness;
  afterEach(async () => {
    await h.close();
  });

  it("D) hello válido + frame de 5 KB en el mismo chunk no debe contar como fallo de login", async () => {
    h = await startServer();
    const big = encodeJson({ type: "ping", relleno: "x".repeat(5000) });
    const client = await openClient(h.port);
    client.sendRaw(Buffer.concat([encodeJson(hello(h.token)), big]));
    const first = await client.next();
    client.destroy();
    await client.closed;
    expect(first?.type).toBe("welcome");
    // Y el contador de fallos sigue vivo: no quedó ni bloqueado ni anulado.
    await expectTrackerAlive(h);
  });

  it("E) un cliente legítimo que hace eso 5 veces no debe quedar bloqueado", async () => {
    h = await startServer();
    const big = encodeJson({ type: "ping", relleno: "x".repeat(5000) });
    for (let i = 0; i < 5; i++) {
      const client = await openClient(h.port);
      client.sendRaw(Buffer.concat([encodeJson(hello(h.token)), big]));
      await client.next();
      client.destroy();
      await client.closed;
    }
    expect(h.tracker.isBlocked("127.0.0.1")).toBe(false);
    // "No bloqueado" no alcanza: 5 tokens malos de verdad sí deben bloquear.
    await expectTrackerAlive(h);
  });
});

describe("control: casos que SÍ aguantan (deben pasar)", () => {
  it("IPv6 mapeada en hexadecimal y formas raras se rechazan (falla cerrado)", () => {
    for (const ip of ["::ffff:c0a8:0114", "::ffff:7f00:1", "0:0:0:0:0:ffff:192.168.1.1", "127.1", "0x7f.0.0.1", "192.168.1.1 ", "::ffff:192.168.1.1%eth0", "10.0.0.256"]) {
      expect(isPrivateIPv4(ip), ip).toBe(false);
    }
  });

  it("id con caracteres raros: no ejecuta nada ni aparece en el log", async () => {
    const lines: string[] = [];
    const h = await startServer({ log: (line) => lines.push(line) });
    const client = await openClient(h.port);
    client.sendJson(hello(h.token));
    await client.next();
    for (const id of ["copiar\u0000", "copiar\r\n[falso] 10.0.0.9: cliente autenticado", "COPIAR", " copiar", "copiar ", "ｃｏｐｉａｒ", "\u{1F600}".repeat(32), "toString", "hasOwnProperty"]) {
      client.sendJson({ type: "press", id });
      expect((await client.next())?.error, JSON.stringify(id)).toBe("unknown_button");
    }
    client.destroy();
    await client.closed;
    await h.close();
    expect(h.ran).toHaveLength(0);
    expect(lines.join("\n")).not.toContain("falso");
  });

  it("token correcto escondido en un hello mal formado no llega al log", async () => {
    const lines: string[] = [];
    const h = await startServer({ log: (line) => lines.push(line) });
    const client = await openClient(h.port);
    client.sendJson({ type: "hello", token: h.token, client: h.token, version: h.token, extra: h.token });
    await client.next();
    client.destroy();
    await client.closed;
    const bad = await openClient(h.port);
    bad.sendRaw(Buffer.from(h.token)); // basura que contiene el token
    await bad.next();
    await bad.closed;
    await h.close();
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(h.token);
  });
});

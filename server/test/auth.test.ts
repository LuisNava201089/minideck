import { afterEach, describe, expect, it } from "vitest";
import { FailureTracker, LOCK_MS, MAX_FAILURES, tokensEqual } from "../src/auth.ts";
import { encodeJson } from "../src/framing.ts";
import { isPrivateIPv4, toIPv4 } from "../src/net.ts";
import { HELLO_TIMEOUT_MS, PRE_AUTH_MAX_PAYLOAD } from "../src/server.ts";
import { hello, newToken, openClient, sleep, startServer } from "./helpers.ts";
import type { Harness } from "./helpers.ts";

describe("tokensEqual", () => {
  it("acepta el mismo token", () => {
    const token = newToken();
    expect(tokensEqual(token, token)).toBe(true);
  });

  it("rechaza tokens distintos, prefijos, vacío y otro largo", () => {
    const token = newToken();
    expect(tokensEqual(newToken(), token)).toBe(false);
    expect(tokensEqual(token.slice(0, -1), token)).toBe(false);
    expect(tokensEqual(token + "0", token)).toBe(false);
    expect(tokensEqual("", token)).toBe(false);
    expect(tokensEqual(token.toUpperCase(), token.toLowerCase() + "x")).toBe(false);
  });
});

describe("FailureTracker", () => {
  const IP = "192.168.0.10";

  it("usa 5 fallos y 60 s por defecto", () => {
    expect(MAX_FAILURES).toBe(5);
    expect(LOCK_MS).toBe(60_000);
  });

  it("no bloquea una IP desconocida", () => {
    expect(new FailureTracker().isBlocked(IP)).toBe(false);
  });

  it("bloquea recién al quinto fallo", () => {
    const tracker = new FailureTracker();
    for (let i = 0; i < 4; i++) {
      tracker.recordFailure(IP);
      expect(tracker.isBlocked(IP)).toBe(false);
    }
    tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(true);
  });

  it("el bloqueo dura exactamente 60 s y después la IP empieza de cero", () => {
    let now = 1_000_000;
    const tracker = new FailureTracker(5, 60_000, () => now);
    for (let i = 0; i < 5; i++) tracker.recordFailure(IP);

    now += 59_999;
    expect(tracker.isBlocked(IP)).toBe(true);
    now += 1;
    expect(tracker.isBlocked(IP)).toBe(false);

    // Tras el bloqueo hacen falta otros 5 fallos completos.
    for (let i = 0; i < 4; i++) tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(false);
    tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(true);
  });

  it("los fallos durante el bloqueo no lo extienden", () => {
    let now = 0;
    const tracker = new FailureTracker(5, 60_000, () => now);
    for (let i = 0; i < 5; i++) tracker.recordFailure(IP);
    now = 30_000;
    tracker.recordFailure(IP);
    tracker.recordFailure(IP);
    now = 60_000;
    expect(tracker.isBlocked(IP)).toBe(false);
  });

  it("un login correcto reinicia la cuenta", () => {
    const tracker = new FailureTracker();
    for (let i = 0; i < 4; i++) tracker.recordFailure(IP);
    tracker.recordSuccess(IP);
    for (let i = 0; i < 4; i++) tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(false);
    tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(true);
  });

  it("cuenta cada IP por separado", () => {
    const tracker = new FailureTracker();
    for (let i = 0; i < 5; i++) tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(true);
    expect(tracker.isBlocked("192.168.0.11")).toBe(false);
  });

  it("respeta límites propios", () => {
    let now = 0;
    const tracker = new FailureTracker(2, 100, () => now);
    tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(false);
    tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(true);
    now = 100;
    expect(tracker.isBlocked(IP)).toBe(false);
  });
});

describe("filtro de IP privada", () => {
  it("acepta solo 10/8, 172.16/12, 192.168/16 y 127/8", () => {
    for (const ip of [
      "10.0.0.1",
      "10.255.255.255",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.0.1",
      "192.168.255.255",
      "127.0.0.1",
      "127.5.5.5",
      "::ffff:192.168.1.20",
      "::FFFF:10.1.2.3",
    ]) {
      expect(isPrivateIPv4(ip), ip).toBe(true);
    }
  });

  it("rechaza públicas, bordes de rango, IPv6 y basura", () => {
    for (const ip of [
      "8.8.8.8",
      "11.0.0.1",
      "9.255.255.255",
      "172.15.255.255",
      "172.32.0.1",
      "192.167.1.1",
      "192.169.1.1",
      "193.168.1.1",
      "126.0.0.1",
      "128.0.0.1",
      "169.254.1.1",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fe80::1",
      "::ffff:8.8.8.8",
      "10.0.0",
      "10.0.0.1.5",
      "010.0.0.1x",
      "",
      undefined,
    ]) {
      expect(isPrivateIPv4(ip), String(ip)).toBe(false);
    }
  });

  it("normaliza IPv4 mapeada en IPv6", () => {
    expect(toIPv4("::ffff:192.168.1.20")).toBe("192.168.1.20");
    expect(toIPv4("192.168.1.20")).toBe("192.168.1.20");
    expect(toIPv4("::1")).toBeNull();
    expect(toIPv4(undefined)).toBeNull();
  });
});

describe("servidor: autenticación", () => {
  let h: Harness;
  afterEach(async () => {
    await h.close();
  });

  it("hello válido → welcome con host y botones, sin exponer las acciones", async () => {
    h = await startServer();
    const client = await openClient(h.port);
    client.sendJson(hello(h.token));
    const msg = await client.next();
    expect(msg).toEqual({
      type: "welcome",
      host: "equipo-de-prueba",
      buttons: [
        { id: "copiar", label: "Copiar", color: "#112233" },
        { id: "consola", label: "Consola", color: "#445566" },
      ],
    });
    client.destroy();
    await client.closed;
  });

  it("token malo → error y corte", async () => {
    h = await startServer();
    const client = await openClient(h.port);
    client.sendJson(hello(newToken()));
    expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
    await client.closed;
    expect(await client.next()).toBeNull();
    expect(h.ran).toHaveLength(0);
  });

  it("antes del hello no se atiende press ni ping: se corta", async () => {
    h = await startServer();
    for (const first of [{ type: "press", id: "copiar" }, { type: "ping" }]) {
      const client = await openClient(h.port);
      client.sendJson(first);
      expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
      await client.closed;
    }
    expect(h.ran).toHaveLength(0);
  });

  it("hello mal formado o JSON inválido → mismo error y corte", async () => {
    h = await startServer({ tracker: new FailureTracker(100) });
    const bad: Buffer[] = [
      encodeJson({ type: "hello", token: h.token }), // faltan client y version
      encodeJson({ type: "hello", token: h.token, client: 5, version: 1 }),
      encodeJson({ type: "hello", token: h.token, client: "x".repeat(65), version: 1 }),
      encodeJson({ type: "hello", token: h.token, client: "x", version: null }),
      encodeJson({ type: "hello", token: 12345, client: "x", version: 1 }),
      encodeJson([hello(h.token)]),
      encodeJson("hello"),
      Buffer.concat([Buffer.from([0x01, 0, 0, 0, 3]), Buffer.from("{{{")]),
    ];
    for (const wire of bad) {
      const client = await openClient(h.port);
      client.sendRaw(wire);
      expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
      await client.closed;
    }
  });

  it("sin hello a tiempo, se corta", async () => {
    expect(HELLO_TIMEOUT_MS).toBe(3000);
    h = await startServer({ helloTimeoutMs: 150 });
    const client = await openClient(h.port);
    const started = Date.now();
    expect(await client.next()).toEqual({ type: "error", error: "hello_timeout" });
    await client.closed;
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
  });

  it("un hello a medias tampoco frena el timeout", async () => {
    h = await startServer({ helloTimeoutMs: 150 });
    const client = await openClient(h.port);
    client.sendRaw(encodeJson(hello(h.token)).subarray(0, 10));
    expect(await client.next()).toEqual({ type: "error", error: "hello_timeout" });
    await client.closed;
  });

  it("después de autenticar ya no hay timeout", async () => {
    h = await startServer({ helloTimeoutMs: 100 });
    const client = await openClient(h.port);
    client.sendJson(hello(h.token));
    expect((await client.next())?.type).toBe("welcome");
    await sleep(250);
    client.sendJson({ type: "ping" });
    expect(await client.next()).toEqual({ type: "pong" });
    client.destroy();
    await client.closed;
  });

  it("5 fallos desde la misma IP → bloqueo, incluso con el token correcto", async () => {
    let now = 0;
    h = await startServer({ tracker: new FailureTracker(5, 60_000, () => now) });

    for (let i = 0; i < 5; i++) {
      const client = await openClient(h.port);
      client.sendJson(hello(newToken()));
      expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
      await client.closed;
    }

    // Bloqueada: se corta sin responder nada, aunque el token sea bueno.
    const blocked = await openClient(h.port);
    blocked.sendJson(hello(h.token));
    expect(await blocked.next()).toBeNull();
    await blocked.closed;

    // Sigue bloqueada justo antes de los 60 s.
    now = 59_999;
    const still = await openClient(h.port);
    still.sendJson(hello(h.token));
    expect(await still.next()).toBeNull();

    // A los 60 s vuelve a entrar.
    now = 60_000;
    const ok = await openClient(h.port);
    ok.sendJson(hello(h.token));
    expect((await ok.next())?.type).toBe("welcome");
    ok.destroy();
    await ok.closed;
  });

  it("4 fallos no bloquean y un login correcto reinicia la cuenta", async () => {
    h = await startServer();
    const failOnce = async (): Promise<void> => {
      const client = await openClient(h.port);
      client.sendJson(hello(newToken()));
      await client.next();
      await client.closed;
    };
    for (let i = 0; i < 4; i++) await failOnce();

    const ok = await openClient(h.port);
    ok.sendJson(hello(h.token));
    expect((await ok.next())?.type).toBe("welcome");
    ok.destroy();
    await ok.closed;

    for (let i = 0; i < 4; i++) await failOnce();
    expect(h.tracker.isBlocked("127.0.0.1")).toBe(false);
  });

  it("los timeouts de hello también cuentan como fallo", async () => {
    h = await startServer({ helloTimeoutMs: 30, tracker: new FailureTracker(2) });
    for (let i = 0; i < 2; i++) {
      const client = await openClient(h.port);
      await client.closed;
    }
    expect(h.tracker.isBlocked("127.0.0.1")).toBe(true);
  });

  it("antes de autenticar, un frame grande se rechaza por la cabecera", async () => {
    expect(PRE_AUTH_MAX_PAYLOAD).toBe(4096);
    h = await startServer();
    const client = await openClient(h.port);
    const header = Buffer.from([0x01, 0, 0, 0x10, 0x01]); // 4097 bytes anunciados
    client.sendRaw(header);
    expect(await client.next()).toEqual({ type: "error", error: "bad_frame" });
    await client.closed;
  });

  it("autenticado: más de 1 MB anunciado → error y corte; 1 MB justo se acepta", async () => {
    h = await startServer();
    const client = await openClient(h.port);
    client.sendJson(hello(h.token));
    expect((await client.next())?.type).toBe("welcome");

    // 1 MB exacto de JSON válido (espacios + un ping).
    const body = Buffer.alloc(1024 * 1024, 0x20);
    body.write('{"type":"ping"}');
    client.sendRaw(Buffer.concat([Buffer.from([0x01, 0x00, 0x10, 0x00, 0x00]), body]));
    expect(await client.next()).toEqual({ type: "pong" });

    client.sendRaw(Buffer.from([0x01, 0x00, 0x10, 0x00, 0x01])); // 1 MB + 1
    expect(await client.next()).toEqual({ type: "error", error: "bad_frame" });
    await client.closed;
    // Un frame inválido ya autenticado no cuenta como fallo de login.
    expect(h.tracker.isBlocked("127.0.0.1")).toBe(false);
  });
});

describe("servidor: mensajes", () => {
  let h: Harness;
  afterEach(async () => {
    await h.close();
  });

  it("hello partido en trozos y hello+ping+press en un solo chunk", async () => {
    h = await startServer();

    const split = await openClient(h.port);
    const wire = encodeJson(hello(h.token));
    for (let i = 0; i < wire.length; i += 7) {
      split.sendRaw(wire.subarray(i, i + 7));
      await sleep(1);
    }
    expect((await split.next())?.type).toBe("welcome");
    split.destroy();
    await split.closed;

    const joined = await openClient(h.port);
    joined.sendRaw(
      Buffer.concat([
        encodeJson(hello(h.token)),
        encodeJson({ type: "ping" }),
        encodeJson({ type: "press", id: "copiar" }),
      ]),
    );
    expect((await joined.next())?.type).toBe("welcome");
    expect(await joined.next()).toEqual({ type: "pong" });
    expect(await joined.next()).toEqual({ type: "result", id: "copiar", ok: true });
    expect(h.ran).toEqual([{ type: "hotkey", keys: ["ctrl", "c"] }]);
    joined.destroy();
    await joined.closed;
  });

  it("press de un id desconocido o hostil no ejecuta nada", async () => {
    h = await startServer();
    const client = await openClient(h.port);
    client.sendJson(hello(h.token));
    await client.next();

    const hostile = ["no-existe", "copiar; calc.exe", "../../etc/passwd", "__proto__", "constructor", ""];
    for (const id of hostile) {
      client.sendJson({ type: "press", id });
      expect(await client.next()).toEqual({ type: "result", id, ok: false, error: "unknown_button" });
    }
    for (const id of [42, null, { a: 1 }, ["copiar"], "x".repeat(65)]) {
      client.sendJson({ type: "press", id });
      expect(await client.next()).toEqual({ type: "result", id: null, ok: false, error: "bad_request" });
    }
    client.sendJson({ type: "press" });
    expect(await client.next()).toEqual({ type: "result", id: null, ok: false, error: "bad_request" });

    expect(h.ran).toHaveLength(0);
    client.destroy();
    await client.closed;
  });

  it("tipo desconocido, hello repetido o mensaje inválido → error sin cortar", async () => {
    h = await startServer();
    const client = await openClient(h.port);
    client.sendJson(hello(h.token));
    await client.next();

    client.sendJson({ type: "apagar" });
    expect(await client.next()).toEqual({ type: "error", error: "unknown_type" });
    client.sendJson(hello(h.token));
    expect(await client.next()).toEqual({ type: "error", error: "unknown_type" });
    client.sendJson([1, 2, 3]);
    expect(await client.next()).toEqual({ type: "error", error: "bad_message" });
    client.sendRaw(Buffer.concat([Buffer.from([0x01, 0, 0, 0, 2]), Buffer.from("{{")]));
    expect(await client.next()).toEqual({ type: "error", error: "bad_message" });

    client.sendJson({ type: "ping" });
    expect(await client.next()).toEqual({ type: "pong" });
    client.destroy();
    await client.closed;
  });

  it("si la acción falla, el error genérico no filtra detalles", async () => {
    h = await startServer({
      runAction: async () => {
        throw new Error("ENOENT C:\\ruta\\privada\\app.exe");
      },
    });
    const client = await openClient(h.port);
    client.sendJson(hello(h.token));
    await client.next();
    client.sendJson({ type: "press", id: "copiar" });
    expect(await client.next()).toEqual({
      type: "result",
      id: "copiar",
      ok: false,
      error: "action_failed",
    });
    client.destroy();
    await client.closed;
  });

  it("el log nunca contiene el token", async () => {
    const lines: string[] = [];
    h = await startServer({ log: (line) => lines.push(line) });
    const wrong = newToken();

    const bad = await openClient(h.port);
    bad.sendJson(hello(wrong));
    await bad.next();
    await bad.closed;

    const good = await openClient(h.port);
    good.sendJson(hello(h.token));
    await good.next();
    good.sendJson({ type: "press", id: "copiar" });
    await good.next();
    good.destroy();
    await good.closed;

    expect(lines.length).toBeGreaterThan(0);
    const all = lines.join("\n");
    expect(all).not.toContain(h.token);
    expect(all).not.toContain(wrong);
  });
});

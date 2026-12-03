import { afterEach, describe, expect, it, vi } from "vitest";
import { FailureTracker, LOCK_MS, MAX_FAILURES, WINDOW_MS, monotonicNow } from "../src/auth.ts";
import { encodeJson } from "../src/framing.ts";
import { isPrivateIPv4, toIPv4 } from "../src/net.ts";
import { HELLO_TIMEOUT_MS, PRE_AUTH_MAX_PAYLOAD } from "../src/server.ts";
import { hello, newToken, openClient, sleep, startServer } from "./helpers.ts";
import type { Harness } from "./helpers.ts";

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
    vi.useFakeTimers();
    try {
      const tracker = new FailureTracker(); // reloj y tiempos por defecto
      for (let i = 0; i < 5; i++) tracker.recordFailure(IP);
      expect(tracker.isBlocked(IP)).toBe(true);

      vi.advanceTimersByTime(30_000);
      for (let i = 0; i < 10; i++) tracker.recordFailure(IP);
      expect(tracker.isBlocked(IP)).toBe(true); // a los 30 s sigue bloqueada

      vi.advanceTimersByTime(29_999);
      expect(tracker.isBlocked(IP)).toBe(true); // 59,999 s

      vi.advanceTimersByTime(1_001);
      expect(tracker.isBlocked(IP)).toBe(false); // a los 61 s ya no

      // Y los fallos hechos durante el bloqueo tampoco quedaron anotados.
      for (let i = 0; i < 4; i++) tracker.recordFailure(IP);
      expect(tracker.isBlocked(IP)).toBe(false);
      tracker.recordFailure(IP);
      expect(tracker.isBlocked(IP)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("el reloj por defecto es monotónico: cambiar la hora del sistema no mueve el bloqueo", () => {
    const perf = vi.spyOn(performance, "now").mockReturnValue(1000);
    const date = vi.spyOn(Date, "now").mockReturnValue(0);
    try {
      expect(monotonicNow()).toBe(1000);
      const tracker = new FailureTracker();
      for (let i = 0; i < 5; i++) tracker.recordFailure(IP);
      // La hora del sistema salta un año adelante: el bloqueo sigue.
      date.mockReturnValue(365 * 24 * 3600 * 1000);
      expect(tracker.isBlocked(IP)).toBe(true);
      perf.mockReturnValue(1000 + 59_999);
      expect(tracker.isBlocked(IP)).toBe(true);
      // La hora del sistema retrocede: el bloqueo vence igual a los 60 s reales.
      date.mockReturnValue(-1_000_000);
      perf.mockReturnValue(1000 + 60_000);
      expect(tracker.isBlocked(IP)).toBe(false);
    } finally {
      perf.mockRestore();
      date.mockRestore();
    }
  });

  it("los fallos vencen a los 10 minutos (ventana deslizante)", () => {
    expect(WINDOW_MS).toBe(600_000);
    let now = 5_000;
    const tracker = new FailureTracker(5, 60_000, () => now);
    for (let i = 0; i < 4; i++) tracker.recordFailure(IP);

    // 1 ms antes de los 10 minutos los 4 todavía cuentan: el quinto bloquea.
    now = 5_000 + 599_999;
    tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(true);

    // Justo a los 10 minutos ya no cuentan.
    const other = "192.168.0.12";
    now = 5_000;
    for (let i = 0; i < 4; i++) tracker.recordFailure(other);
    now = 5_000 + 600_000;
    tracker.recordFailure(other);
    expect(tracker.isBlocked(other)).toBe(false);
  });

  it("la ventana se desliza: cada fallo vence por separado", () => {
    const MIN = 60_000;
    let now = 0;
    const tracker = new FailureTracker(5, 60_000, () => now);
    for (const minute of [0, 3, 6, 9]) {
      now = minute * MIN;
      tracker.recordFailure(IP);
    }
    now = 11 * MIN; // el del minuto 0 ya venció: quedan 3, 6, 9 y este
    tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(false);
    now = 12 * MIN; // 3, 6, 9, 11 y 12: cinco dentro de 10 minutos
    tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(true);
  });

  it("acepta una ventana propia", () => {
    let now = 0;
    const tracker = new FailureTracker(2, 60_000, () => now, 100);
    tracker.recordFailure(IP);
    now = 100;
    tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(false);
    now = 199;
    tracker.recordFailure(IP);
    expect(tracker.isBlocked(IP)).toBe(true);
  });

  it("recordSuccess no borra un bloqueo activo", () => {
    let now = 0;
    const tracker = new FailureTracker(5, 60_000, () => now);
    for (let i = 0; i < 5; i++) tracker.recordFailure(IP);
    tracker.recordSuccess(IP);
    expect(tracker.isBlocked(IP)).toBe(true);
    now = 59_999;
    tracker.recordSuccess(IP);
    expect(tracker.isBlocked(IP)).toBe(true);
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
      profiles: [
        {
          id: "general",
          name: "General",
          buttons: [
            { id: "copiar", label: "Copiar", color: "#112233", icon: "keyboard" },
            { id: "consola", label: "Consola", color: "#445566", icon: "square-terminal" },
          ],
        },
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
      encodeJson({ type: "hello", token: h.token, client: 5, version: "0.2.0" }),
      encodeJson({ type: "hello", token: h.token, client: "x".repeat(65), version: "0.2.0" }),
      encodeJson({ type: "hello", token: h.token, client: "x", version: null }),
      encodeJson({ type: "hello", token: h.token, client: "x", version: 1 }), // version debe ser string
      encodeJson({ type: "hola", token: h.token, client: "x", version: "0.2.0" }),
      encodeJson({ token: h.token, client: "x", version: "0.2.0" }), // sin type
      encodeJson({ type: "hello", token: 12345, client: "x", version: "0.2.0" }),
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
    expect(await client.next()).toMatchObject({ type: "pong" });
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

  it("10 conexiones mudas seguidas no bloquean la IP; 5 tokens malos sí", async () => {
    h = await startServer({ helloTimeoutMs: 30 });
    for (let i = 0; i < 10; i++) {
      const client = await openClient(h.port);
      // Se corta igual, pero sin contar como fallo de login.
      expect(await client.next()).toEqual({ type: "error", error: "hello_timeout" });
      await client.closed;
      expect(h.tracker.isBlocked("127.0.0.1")).toBe(false);
    }
    for (let i = 0; i < 5; i++) {
      expect(h.tracker.isBlocked("127.0.0.1")).toBe(false);
      const client = await openClient(h.port);
      client.sendJson(hello(newToken()));
      expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
      await client.closed;
    }
    expect(h.tracker.isBlocked("127.0.0.1")).toBe(true);
  });

  it("un hello que queda a medias hasta el timeout sí cuenta (hello mal formado)", async () => {
    h = await startServer({ helloTimeoutMs: 30, tracker: new FailureTracker(2) });
    for (let i = 0; i < 2; i++) {
      expect(h.tracker.isBlocked("127.0.0.1")).toBe(false);
      const client = await openClient(h.port);
      client.sendRaw(Buffer.from([0x01]));
      expect(await client.next()).toEqual({ type: "error", error: "hello_timeout" });
      await client.closed;
    }
    expect(h.tracker.isBlocked("127.0.0.1")).toBe(true);
  });

  it("hello mal formado y error de framing antes de autenticar cuentan como fallo", async () => {
    for (const wire of [encodeJson({ type: "hello", token: 1 }), Buffer.from([0x02])]) {
      const one = await startServer({ tracker: new FailureTracker(1) });
      const client = await openClient(one.port);
      client.sendRaw(wire);
      await client.next();
      await client.closed;
      expect(one.tracker.isBlocked("127.0.0.1")).toBe(true);
      await one.close();
    }
    h = await startServer();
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
    expect(await client.next()).toMatchObject({ type: "pong" });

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
    expect(await joined.next()).toMatchObject({ type: "pong" });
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
    expect(await client.next()).toMatchObject({ type: "pong" });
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

  it("el log nunca contiene el token: ni al autenticar bien ni al fallar", async () => {
    const lines: string[] = [];
    h = await startServer({ log: (line) => lines.push(line) });
    const check = (expected: string, ...secrets: string[]): void => {
      // Hubo log de ese caso, y no trae ningún token.
      expect(lines.some((line) => line.includes(expected)), expected).toBe(true);
      const all = lines.join("\n");
      for (const secret of [h.token, ...secrets]) expect(all).not.toContain(secret);
      // Tampoco nada con forma de token (hex largo) ni trozos del real.
      expect(all).not.toMatch(/[0-9a-f]{32}/i);
      expect(all).not.toContain(h.token.slice(0, 16));
      lines.length = 0;
    };

    // 1) Autentica con éxito y usa la conexión.
    const good = await openClient(h.port);
    good.sendJson(hello(h.token));
    expect((await good.next())?.type).toBe("welcome");
    good.sendJson({ type: "press", id: "copiar" });
    expect(await good.next()).toEqual({ type: "result", id: "copiar", ok: true });
    good.sendJson({ type: "press", id: h.token });
    expect((await good.next())?.error).toBe("unknown_button");
    good.destroy();
    await good.closed;
    check("cliente autenticado");

    // 2) Falla con un token equivocado.
    const wrong = newToken();
    const bad = await openClient(h.port);
    bad.sendJson(hello(wrong));
    expect(await bad.next()).toEqual({ type: "error", error: "auth_failed" });
    await bad.closed;
    check("autenticación fallida", wrong);

    // 3) Falla con el token CORRECTO dentro de un hello mal formado.
    const malformed = await openClient(h.port);
    malformed.sendJson({ type: "hello", token: h.token, client: h.token.repeat(2), version: "0.2.0" });
    expect(await malformed.next()).toEqual({ type: "error", error: "auth_failed" });
    await malformed.closed;
    check("autenticación fallida");

    // 4) Falla por framing con el token en los bytes.
    const framing = await openClient(h.port);
    framing.sendRaw(Buffer.from(h.token));
    expect(await framing.next()).toEqual({ type: "error", error: "bad_frame" });
    await framing.closed;
    check("frame inválido");
  });
});

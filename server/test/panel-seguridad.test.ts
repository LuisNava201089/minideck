// Panel: las guardias contra páginas web maliciosas (CSRF, DNS rebinding).
// Todo pedido malo recibe 403, siempre con el mismo cuerpo, y nunca hay
// headers de CORS.
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ActionError } from "../src/actions.ts";
import { serializeDeck } from "../src/buttons.ts";
import type { Action } from "../src/buttons.ts";
import { PANEL_HOST, createPanelServer, guard } from "../src/panel/http.ts";
import type { PanelBackend, PanelServer } from "../src/panel/http.ts";
import { corsHeaders, get, post, raw, sameOrigin } from "./panel-helpers.ts";
import type { RawRequest, RawResponse } from "./panel-helpers.ts";

function fakeBackend(): PanelBackend & { tested: Action[]; pairs: number } {
  const backend = {
    tested: [] as Action[],
    pairs: 0,
    allowShell: false,
    platform: "windows",
    readDeck: () => ({ doc: serializeDeck([{ id: "general", name: "General", buttons: [] }]), rev: "r1" }),
    saveDeck: async () => ({ rev: "r2", notified: 0 }),
    status: () => ({
      clients: 0,
      obs: { configured: false, connected: false, scenes: [] },
      screen: { active: false, captures: 0 },
      pairing: { active: false, remainingMs: 0, gen: 0, end: null },
    }),
    newPairCode() {
      backend.pairs++;
      return { code: "123456", ttlMs: 120_000, gen: backend.pairs };
    },
    async test(action: Action) {
      backend.tested.push(action);
      if (action.type === "shell") throw new ActionError("shell_disabled", "x");
    },
  };
  return backend;
}

let panel: PanelServer;
let backend: ReturnType<typeof fakeBackend>;
let port: number;
let token: string;
/** Cada respuesta que se vio en este archivo, para revisar CORS en todas. */
const seen: RawResponse[] = [];

async function send(options: RawRequest): Promise<RawResponse> {
  const res = await raw(port, options);
  seen.push(res);
  return res;
}

beforeAll(async () => {
  backend = fakeBackend();
  panel = createPanelServer({ backend });
  await panel.listen(0);
  port = (panel.server.address() as AddressInfo).port;
  token = panel.token;
});

afterAll(() => {
  panel.close();
  for (const res of seen) expect(corsHeaders(res), JSON.stringify(res.headers)).toEqual([]);
});

describe("panel: dónde escucha", () => {
  it("solo en 127.0.0.1, y la URL lleva el token", async () => {
    const address = panel.server.address() as AddressInfo;
    expect(address.address).toBe("127.0.0.1");
    expect(PANEL_HOST).toBe("127.0.0.1");
    const other = createPanelServer({ backend: fakeBackend() });
    const url = await other.listen(0);
    expect(url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:\\d+/${other.token}/$`));
    expect((other.server.address() as AddressInfo).address).toBe("127.0.0.1");
    other.close();
  });

  it("el token de sesión es nuevo en cada panel, de 32 bytes, y no parece un token hex", () => {
    const a = createPanelServer({ backend: fakeBackend() });
    const b = createPanelServer({ backend: fakeBackend() });
    expect(a.token).not.toBe(b.token);
    expect(Buffer.from(a.token, "base64url")).toHaveLength(32);
    expect(a.token).not.toMatch(/[0-9a-f]{32}/);
  });
});

describe("panel: pedidos buenos", () => {
  it("la página, sus archivos y la API responden con el token correcto", async () => {
    const page = await send({ path: `/${token}/`, headers: { "sec-fetch-site": "none" } });
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(page.headers["x-frame-options"]).toBe("DENY");
    expect(page.headers["referrer-policy"]).toBe("no-referrer");
    expect(page.headers["cache-control"]).toBe("no-store");
    for (const asset of ["panel.css", "panel.js", "model.js"]) {
      const res = await send({ path: `/${token}/${asset}`, headers: { "sec-fetch-site": "same-origin" } });
      expect(res.status, asset).toBe(200);
    }
    const deck = await send({ path: `/${token}/api/deck` });
    expect(deck.status).toBe(200);
    expect(JSON.parse(deck.body)).toMatchObject({ rev: "r1", allowShell: false, platform: "windows" });
    const pair = await post(port, token, "api/pair", {});
    seen.push(pair);
    expect(pair.status).toBe(200);
    expect(JSON.parse(pair.body)).toMatchObject({ code: "123456" });
  });

  it("localhost también vale, con su propio Origin", async () => {
    const res = await send({
      method: "POST",
      path: `/${token}/api/pair`,
      headers: { host: `localhost:${port}`, origin: `http://localhost:${port}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(200);
  });

  it("/<token> sin barra redirige a /<token>/", async () => {
    const res = await send({ path: `/${token}` });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`/${token}/`);
  });
});

describe("panel: todo pedido malo es 403 (y siempre el mismo 403)", () => {
  const forbidden = async (label: string, options: RawRequest): Promise<void> => {
    const before = backend.pairs;
    const res = await send(options);
    expect(res.status, label).toBe(403);
    expect(res.body, label).toBe("prohibido");
    expect(res.headers["content-type"], label).toContain("text/plain");
    // Lo malo nunca llegó a ejecutar nada.
    expect(backend.pairs, label).toBe(before);
  };
  const pairPost = (headers: Record<string, string | null>): RawRequest => ({
    method: "POST",
    path: `/${token}/api/pair`,
    headers: { ...sameOrigin(port), ...headers },
    body: "{}",
  });

  it("Host ajeno (DNS rebinding), con otro puerto, sin puerto o ausente", async () => {
    for (const host of [
      `evil.example:${port}`,
      `127.0.0.1:${port + 1}`,
      `localhost:${port + 1}`,
      `0.0.0.0:${port}`,
      `[::1]:${port}`,
      "127.0.0.1",
      "localhost",
      `127.0.0.1:${port}.evil.example`,
      `127.0.0.1.evil.example:${port}`,
      `127.0.0.2:${port}`,
      "",
    ]) {
      await forbidden(`GET host=${host}`, { path: `/${token}/`, headers: { host } });
      await forbidden(`POST host=${host}`, pairPost({ host, origin: `http://${host}` }));
    }
    await forbidden("sin Host", { path: `/${token}/`, headers: { host: null } });
  });

  it("sin Host a nivel de socket (HTTP/1.0 crudo) también es 403", async () => {
    const answer = await new Promise<string>((resolve) => {
      const socket = connect({ host: "127.0.0.1", port }, () => socket.write(`GET /${token}/ HTTP/1.0\r\n\r\n`));
      let text = "";
      socket.on("data", (chunk) => (text += chunk.toString("utf8")));
      socket.on("close", () => resolve(text));
    });
    expect(answer.split("\r\n")[0]).toMatch(/^HTTP\/1\.[01] 403/);
  });

  it("Origin distinto al propio, en GET y en POST", async () => {
    for (const origin of [
      "http://evil.example",
      "null",
      `http://localhost:${port}`, // el propio es 127.0.0.1:<puerto>; localhost es otro origen
      `http://127.0.0.1:${port + 1}`,
      `https://127.0.0.1:${port}`,
      `http://127.0.0.1:${port}.evil.example`,
      `http://127.0.0.1:${port}/`,
      "",
    ]) {
      await forbidden(`GET origin=${origin}`, { path: `/${token}/api/deck`, headers: { origin } });
      await forbidden(`POST origin=${origin}`, pairPost({ origin }));
    }
  });

  it("POST sin Origin, y Sec-Fetch-Site de otro sitio (aunque sea el mismo equipo)", async () => {
    await forbidden("POST sin origin", pairPost({ origin: null }));
    for (const site of ["cross-site", "same-site", "otra-cosa"]) {
      await forbidden(`GET site=${site}`, { path: `/${token}/api/deck`, headers: { "sec-fetch-site": site } });
      await forbidden(`POST site=${site}`, pairPost({ "sec-fetch-site": site }));
    }
  });

  it("sin token, con uno equivocado o en otro lugar", async () => {
    const other = Buffer.from(token, "base64url");
    other[0] = (other[0] ?? 0) ^ 1;
    const wrong = other.toString("base64url");
    for (const path of [
      "/",
      "/api/deck",
      "/panel.js",
      `/${wrong}/`,
      `/${wrong}/api/deck`,
      `/${token.slice(0, -1)}/`,
      `/${token}x/`,
      `/x${token}/`,
      `/${token.toUpperCase()}/`,
      `/?t=${token}`,
      `/api/deck?token=${token}`,
      `/x/${token}/`,
      `//${token}/`,
      `/%2F${token}/`,
      `http://127.0.0.1:${port}/${token}/`,
      "*",
    ]) {
      await forbidden(`GET ${path}`, { path, headers: { "x-panel-token": token } });
    }
    await forbidden("POST token malo", { ...pairPost({}), path: `/${wrong}/api/pair` });
  });

  it("métodos que no son GET o POST, preflight de CORS y cambios por GET", async () => {
    for (const method of ["OPTIONS", "PUT", "DELETE", "PATCH", "HEAD"]) {
      const res = await send({
        method,
        path: `/${token}/api/pair`,
        headers: { ...sameOrigin(port), "access-control-request-method": "POST" },
      });
      expect(res.status, method).toBe(403);
    }
    for (const route of ["api/pair", "api/save", "api/test", "api/test/stop", "api/pick-file"]) {
      await forbidden(`GET ${route}`, { path: `/${token}/${route}` });
    }
  });

  it("POST que no es JSON (lo único que un formulario de otra página puede mandar sin preflight)", async () => {
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "", "application/jsonx"]) {
      await forbidden(`content-type=${type}`, pairPost({ "content-type": type }));
    }
  });

  it("rutas desconocidas también son 403", async () => {
    await forbidden("GET ruta", { path: `/${token}/../config.local.json` });
    await forbidden("GET ruta 2", { path: `/${token}/config.local.json` });
    await forbidden("POST ruta", { ...pairPost({}), path: `/${token}/api/nada` });
  });
});

describe("panel: guard() por dentro", () => {
  const request = (overrides: { remote?: string; headers?: Record<string, string>; method?: string; url?: string }) =>
    ({
      socket: { remoteAddress: overrides.remote ?? "127.0.0.1" },
      headers: { host: "127.0.0.1:5000", ...overrides.headers },
      method: overrides.method ?? "GET",
      url: overrides.url ?? "/tok/api/deck",
    }) as unknown as Parameters<typeof guard>[0];

  it("devuelve la ruta dentro del panel solo si todo calza", () => {
    expect(guard(request({}), 5000, "tok")).toBe("/api/deck");
    expect(guard(request({ remote: "::ffff:127.0.0.1" }), 5000, "tok")).toBe("/api/deck");
    expect(guard(request({ url: "/tok" }), 5000, "tok")).toBe("");
    expect(guard(request({ url: "/tok/?a=1" }), 5000, "tok")).toBe("/");
  });

  it("un socket que no es loopback no pasa aunque traiga todo bien", () => {
    for (const remote of ["192.168.1.20", "10.0.0.5", "::1", "", "127.0.0.1.evil"]) {
      expect(guard(request({ remote }), 5000, "tok"), remote).toBeNull();
    }
  });
});

describe("panel: Probar valida antes de ejecutar", () => {
  it("un botón inválido o una carpeta no ejecutan nada", async () => {
    const before = backend.tested.length;
    for (const button of [
      { id: "x", label: "X", color: "#000000", action: { type: "hotkey", keys: ["ctrl", "nada"] } },
      { id: "x", label: "X", color: "#000000", action: { type: "url", url: "javascript:alert(1)" } },
      { id: "x", label: "X", color: "#000000", action: { type: "open", target: "-rf" } },
      { id: "x", label: "X", color: "#000000", type: "folder", buttons: [] },
      { id: "X!", label: "X", color: "#000000", action: { type: "media", key: "mute" } },
      null,
    ]) {
      const res = await post(port, token, "api/test", { button });
      seen.push(res);
      expect(res.status, JSON.stringify(button)).toBe(400);
    }
    expect(backend.tested.length).toBe(before);
  });

  it("uno válido se ejecuta, y el error de la acción vuelve como código", async () => {
    // Sin teclas: se ejecuta en el mismo pedido (las teclas esperan; ver panel-probar).
    const ok = await post(port, token, "api/test", { button: { id: "v", label: "V", color: "#000000", action: { type: "obs", op: "scene", name: "Juego" } } });
    expect(JSON.parse(ok.body)).toEqual({ ok: true });
    const shell = await post(port, token, "api/test", { button: { id: "s", label: "S", color: "#000000", action: { type: "shell", cmd: "echo" } } });
    expect(JSON.parse(shell.body)).toEqual({ ok: false, error: "shell_disabled" });
    seen.push(ok, shell);
  });

  it("un cuerpo de más de 1 MB se rechaza sin leerlo entero", async () => {
    const res = await send({ ...{ method: "POST", path: `/${token}/api/save`, headers: sameOrigin(port) }, body: `{"doc":"${"a".repeat(1_100_000)}"}` });
    expect(res.status).toBe(413);
    const bad = await send({ method: "POST", path: `/${token}/api/save`, headers: sameOrigin(port), body: "{nojson" });
    expect(bad.status).toBe(400);
  });
});

describe("panel: CSP", () => {
  it("la política es exactamente esta (sin 'unsafe-inline' ni 'unsafe-eval'), en la página y en la API", async () => {
    const expected =
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
      "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    for (const route of ["", "panel.js", "api/deck", "api/status"]) {
      const res = await get(port, token, route);
      seen.push(res);
      expect(res.headers["content-security-policy"], route).toBe(expected);
      expect(res.headers["content-security-policy"]).not.toMatch(/unsafe-inline|unsafe-eval/);
    }
    const forbidden = await send({ path: "/otro/" });
    expect(forbidden.headers["content-security-policy"]).toBe(expected);
  });
});

describe("panel: error interno", () => {
  it("un 500 no lleva el mensaje ni el stack del error (ni en la respuesta ni en el log)", async () => {
    const secret = "C:\\ruta\\secreta\\del-usuario";
    const logs: string[] = [];
    const broken = fakeBackend();
    broken.status = () => {
      throw new Error(secret);
    };
    broken.readDeck = () => {
      throw new TypeError(secret);
    };
    const other = createPanelServer({ backend: broken, log: (line) => logs.push(line) });
    await other.listen(0);
    try {
      const otherPort = (other.server.address() as AddressInfo).port;
      for (const route of ["api/status", "api/deck"]) {
        const res = await get(otherPort, other.token, route);
        expect(res.status, route).toBe(500);
        expect(res.body).toBe('{"ok":false,"error":"internal"}');
        expect(res.body).not.toContain("ruta");
        expect(res.body).not.toMatch(/\bat\b|\.ts:/);
      }
      expect(logs).toEqual(["panel: error interno (Error)", "panel: error interno (TypeError)"]);
    } finally {
      other.close();
    }
  });
});

describe("panel: estado", () => {
  it("GET api/status responde lo del backend", async () => {
    const res = await get(port, token, "api/status");
    seen.push(res);
    expect(JSON.parse(res.body)).toMatchObject({ clients: 0, obs: { configured: false } });
  });
});

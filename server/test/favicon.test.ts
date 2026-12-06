// Descarga del favicon: todo con transporte y DNS falsos, nunca red real.
// El transporte falso se porta como node: un host que no es IP literal pasa
// por el lookup que recibe (el revisado) antes de "conectar".
import { isIP } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FAVICON_MAX_BYTES,
  FAVICON_MAX_REDIRECTS,
  FAVICON_TIMEOUT_MS,
  fetchFavicon,
  guardedLookup,
  nodeTransport,
} from "../src/favicon.ts";
import type { HttpTransport, Resolver } from "../src/favicon.ts";
import { IconError } from "../src/icon-error.ts";
import { isBlockedAddress } from "../src/net-guard.ts";
import { HTML_BYTES, ICO_BYTES, makePng } from "./png-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
});

interface Route {
  status: number;
  headers?: Record<string, string>;
  body?: Buffer | (() => AsyncIterable<Buffer>);
  /** No responde nunca (hasta que se aborta). */
  hang?: boolean;
}

function fakeNet(routes: Record<string, Route>, dns: Record<string, string[]> = {}) {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const lookups: string[] = [];
  const destroyed: string[] = [];
  const resolve: Resolver = async (host) => {
    lookups.push(host);
    const list = dns[host];
    if (!list) throw Object.assign(new Error("no existe"), { code: "ENOTFOUND" });
    return list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };
  const transport: HttpTransport = async (url, options) => {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) === 0) {
      await new Promise<void>((ok, ko) => options.lookup(host, { all: true }, (err) => (err ? ko(err) : ok())));
    }
    requests.push({ url: url.href, headers: { ...options.headers } });
    const route = routes[url.href] ?? { status: 404 };
    if (route.hang) {
      return new Promise((_ok, ko) => {
        options.signal.addEventListener("abort", () => ko(Object.assign(new Error("abortado"), { name: "AbortError" })));
      });
    }
    const body = route.body ?? Buffer.alloc(0);
    return {
      status: route.status,
      headers: route.headers ?? {},
      body: typeof body === "function" ? body() : (async function* () {
        if (body.length > 0) yield body;
      })(),
      destroy: () => destroyed.push(url.href),
    };
  };
  return { transport, resolve, requests, lookups, destroyed };
}

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (err) {
    return err instanceof IconError ? err.code : `otro: ${(err as Error).message}`;
  }
}

const PUBLIC = "93.184.215.14";
const PNG = makePng({ width: 64, height: 64 });

describe("net-guard: direcciones bloqueadas", () => {
  it("loopback, privadas, link-local, CGNAT, multicast, reservadas, IPv6 locales y mapeadas", () => {
    for (const address of [
      "127.0.0.1", "127.255.255.254", "0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.255",
      "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.0.1", "192.168.1.10", "192.0.0.1", "192.0.2.1",
      "198.18.0.1", "198.51.100.7", "203.0.113.9", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
      "::", "::1", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:192.168.1.1",
      "::ffff:7f00:1", "64:ff9b::a00:1", "2002:c0a8:101::1", "2001:db8::1", "2001::1",
      "", "no-es-ip", "999.1.1.1",
    ]) {
      expect(isBlockedAddress(address), address).toBe(true);
    }
  });

  it("direcciones públicas pasan", () => {
    for (const address of [PUBLIC, "1.1.1.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      expect(isBlockedAddress(address), address).toBe(false);
    }
  });
});

describe("favicon: esquemas y URLs", () => {
  it("solo http y https, sin usuario ni clave: lo demás es bad_url sin pedir nada", async () => {
    const net = fakeNet({}, { "ejemplo.com": [PUBLIC] });
    for (const url of [
      "ftp://ejemplo.com/", "file:///C:/Windows/win.ini", "javascript:alert(1)", "steam://rungameid/440", "data:image/png;base64,AA",
      "no es una url", "", "http://usuario:clave@ejemplo.com/", "http://usuario@ejemplo.com/",
    ]) {
      expect(await codeOf(fetchFavicon(url, { transport: net.transport, resolve: net.resolve })), url).toBe("bad_url");
    }
    expect(net.requests).toEqual([]);
    expect(net.lookups).toEqual([]);
  });
});

describe("favicon: destinos bloqueados (comprobados después del DNS y en cada redirección)", () => {
  it("IP literal privada o local en la URL: blocked sin pedir nada", async () => {
    const net = fakeNet({});
    for (const url of [
      "http://127.0.0.1/", "http://192.168.1.10/", "http://[::1]/", "http://[fe80::1]/", "http://[::ffff:127.0.0.1]/",
      "http://169.254.169.254/latest/meta-data/", "http://0.0.0.0/", "http://10.0.0.1/", "http://100.64.0.1/",
      "http://172.16.0.1/", "http://2130706433/", "http://0x7f.1/", "https://127.1/",
    ]) {
      expect(await codeOf(fetchFavicon(url, { transport: net.transport, resolve: net.resolve })), url).toBe("blocked");
    }
    expect(net.requests).toEqual([]);
  });

  it("URL que redirige a 127.0.0.1: blocked, no se pide el destino ni el segundo candidato", async () => {
    const net = fakeNet(
      { "http://ejemplo.com/apple-touch-icon.png": { status: 302, headers: { location: "http://127.0.0.1/secreto" } } },
      { "ejemplo.com": [PUBLIC] },
    );
    expect(await codeOf(fetchFavicon("http://ejemplo.com/pagina", { transport: net.transport, resolve: net.resolve }))).toBe("blocked");
    expect(net.requests.map((r) => r.url)).toEqual(["http://ejemplo.com/apple-touch-icon.png"]);
  });

  it("URL que redirige a 192.168.x: blocked", async () => {
    const net = fakeNet(
      { "https://ejemplo.com/apple-touch-icon.png": { status: 301, headers: { location: "http://192.168.1.10/router.png" } } },
      { "ejemplo.com": [PUBLIC] },
    );
    expect(await codeOf(fetchFavicon("https://ejemplo.com/", { transport: net.transport, resolve: net.resolve }))).toBe("blocked");
    expect(net.requests.map((r) => r.url)).not.toContain("http://192.168.1.10/router.png");
  });

  it("DNS que resuelve un nombre de aspecto público a una IP privada: blocked antes de conectar", async () => {
    const net = fakeNet({}, { "interno.ejemplo.com": ["192.168.0.5"], localhost: ["127.0.0.1"] });
    for (const url of ["http://interno.ejemplo.com/", "http://localhost/"]) {
      expect(await codeOf(fetchFavicon(url, { transport: net.transport, resolve: net.resolve })), url).toBe("blocked");
    }
    expect(net.requests).toEqual([]);
  });

  it("DNS con varias direcciones y una sola privada: blocked", async () => {
    const net = fakeNet({}, { "mixto.ejemplo.com": [PUBLIC, "10.0.0.1"] });
    expect(await codeOf(fetchFavicon("http://mixto.ejemplo.com/", { transport: net.transport, resolve: net.resolve }))).toBe("blocked");
    expect(net.requests).toEqual([]);
  });

  it("redirección a un nombre que resuelve a privada: blocked", async () => {
    const net = fakeNet(
      { "http://ejemplo.com/apple-touch-icon.png": { status: 307, headers: { location: "http://rebind.ejemplo.net/x.png" } } },
      { "ejemplo.com": [PUBLIC], "rebind.ejemplo.net": ["127.0.0.1"] },
    );
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve }))).toBe("blocked");
    expect(net.requests.map((r) => r.url)).toEqual(["http://ejemplo.com/apple-touch-icon.png"]);
  });

  it("redirección a otro esquema (ftp, file): bad_url", async () => {
    const net = fakeNet(
      { "http://ejemplo.com/apple-touch-icon.png": { status: 302, headers: { location: "file:///C:/Windows/win.ini" } } },
      { "ejemplo.com": [PUBLIC] },
    );
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve }))).toBe("bad_url");
  });
});

describe("favicon: redirecciones, tamaño y plazo", () => {
  it(`hasta ${FAVICON_MAX_REDIRECTS} redirecciones pasan (también relativas); una más da too_many_redirects`, async () => {
    expect(FAVICON_MAX_REDIRECTS).toBe(3);
    const dns = { "ejemplo.com": [PUBLIC], "cdn.ejemplo.com": [PUBLIC] };
    const ok = fakeNet(
      {
        "http://ejemplo.com/apple-touch-icon.png": { status: 301, headers: { location: "/a" } },
        "http://ejemplo.com/a": { status: 302, headers: { location: "https://cdn.ejemplo.com/b" } },
        "https://cdn.ejemplo.com/b": { status: 308, headers: { location: "c.png" } },
        "https://cdn.ejemplo.com/c.png": { status: 200, body: PNG },
      },
      dns,
    );
    const bytes = await fetchFavicon("http://ejemplo.com/", { transport: ok.transport, resolve: ok.resolve });
    expect(bytes.equals(PNG)).toBe(true);

    const tooMany = fakeNet(
      {
        "http://ejemplo.com/apple-touch-icon.png": { status: 301, headers: { location: "/1" } },
        "http://ejemplo.com/1": { status: 301, headers: { location: "/2" } },
        "http://ejemplo.com/2": { status: 301, headers: { location: "/3" } },
        "http://ejemplo.com/3": { status: 301, headers: { location: "/4" } },
        "http://ejemplo.com/4": { status: 200, body: PNG },
      },
      dns,
    );
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: tooMany.transport, resolve: tooMany.resolve }))).toBe(
      "too_many_redirects",
    );
    expect(tooMany.requests.map((r) => r.url)).not.toContain("http://ejemplo.com/4");
  });

  it("respuesta de 10 MB sin Content-Length: se corta en 256 KB, se destruye y da too_large", async () => {
    expect(FAVICON_MAX_BYTES).toBe(256 * 1024);
    let sent = 0;
    const tenMegas = async function* () {
      for (let i = 0; i < 160; i++) {
        sent += 64 * 1024;
        yield Buffer.alloc(64 * 1024, 7);
      }
    };
    const net = fakeNet({ "http://ejemplo.com/apple-touch-icon.png": { status: 200, body: tenMegas } }, { "ejemplo.com": [PUBLIC] });
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve }))).toBe("too_large");
    expect(sent).toBeLessThanOrEqual(FAVICON_MAX_BYTES + 64 * 1024);
    expect(net.destroyed).toContain("http://ejemplo.com/apple-touch-icon.png");
  });

  it("Content-Length de 10 MB: too_large sin leer el cuerpo", async () => {
    let read = 0;
    const body = async function* () {
      read++;
      yield Buffer.alloc(10);
    };
    const net = fakeNet(
      { "http://ejemplo.com/apple-touch-icon.png": { status: 200, headers: { "content-length": String(10 * 1024 * 1024) }, body } },
      { "ejemplo.com": [PUBLIC] },
    );
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve }))).toBe("too_large");
    expect(read).toBe(0);
    expect(net.destroyed).toContain("http://ejemplo.com/apple-touch-icon.png");
  });

  it(`plazo total de ${FAVICON_TIMEOUT_MS} ms: a los 4999 sigue, a los 5000 aborta con timeout`, async () => {
    expect(FAVICON_TIMEOUT_MS).toBe(5000);
    vi.useFakeTimers();
    const net = fakeNet({ "http://ejemplo.com/apple-touch-icon.png": { status: 200, hang: true } }, { "ejemplo.com": [PUBLIC] });
    let settled: string | null = null;
    const done = codeOf(fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve })).then((code) => {
      settled = code;
    });
    await vi.advanceTimersByTimeAsync(4999);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(settled).toBe("timeout");
  });

  it("sin cookies ni credenciales: ningún pedido lleva Cookie ni Authorization, ni siquiera tras un Set-Cookie", async () => {
    const net = fakeNet(
      {
        "http://ejemplo.com/apple-touch-icon.png": {
          status: 302,
          headers: { location: "/icono.png", "set-cookie": "sesion=abc; Path=/" },
        },
        "http://ejemplo.com/icono.png": { status: 200, body: PNG },
      },
      { "ejemplo.com": [PUBLIC] },
    );
    await fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve });
    expect(net.requests).toHaveLength(2);
    for (const request of net.requests) {
      const names = Object.keys(request.headers).map((name) => name.toLowerCase());
      expect(names).not.toContain("cookie");
      expect(names).not.toContain("authorization");
      expect(names).not.toContain("proxy-authorization");
    }
    expect(net.requests[0]?.headers).toEqual(net.requests[1]?.headers);
  });

  it("si el primer candidato no es una imagen (HTML) o da 404, prueba /favicon.ico del mismo origen", async () => {
    const net = fakeNet(
      {
        "https://ejemplo.com/apple-touch-icon.png": { status: 200, body: HTML_BYTES },
        "https://ejemplo.com/favicon.ico": { status: 200, body: ICO_BYTES },
      },
      { "ejemplo.com": [PUBLIC] },
    );
    const bytes = await fetchFavicon("https://ejemplo.com/una/pagina?x=1#y", { transport: net.transport, resolve: net.resolve });
    expect(bytes.equals(ICO_BYTES)).toBe(true);
    expect(net.requests.map((r) => r.url)).toEqual(["https://ejemplo.com/apple-touch-icon.png", "https://ejemplo.com/favicon.ico"]);
  });

  it("ninguno de los dos existe: not_found", async () => {
    const net = fakeNet({}, { "ejemplo.com": [PUBLIC] });
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve }))).toBe("not_found");
  });
});

describe("lookup revisado", () => {
  it("rechaza con blocked si alguna dirección está bloqueada; si no, entrega solo las revisadas", async () => {
    const lookup = guardedLookup(async (host) =>
      host === "malo" ? [{ address: PUBLIC, family: 4 }, { address: "127.0.0.1", family: 4 }] : [{ address: PUBLIC, family: 4 }],
    );
    const call = (host: string, options: unknown) =>
      new Promise<{ err: unknown; address: unknown; family: unknown }>((done) =>
        lookup(host, options, (err, address, family) => done({ err, address, family })),
      );
    const bad = await call("malo", { all: true });
    expect(bad.err instanceof IconError && bad.err.code).toBe("blocked");
    const all = await call("bueno", { all: true });
    expect(all.err).toBeNull();
    expect(all.address).toEqual([{ address: PUBLIC, family: 4 }]);
    const one = await call("bueno", {});
    expect(one).toEqual({ err: null, address: PUBLIC, family: 4 });
  });

  it("el transporte real usa el lookup que recibe (sin DNS del sistema ni conexión)", async () => {
    const seen: string[] = [];
    const lookup = (host: string, _options: unknown, callback: (err: Error | null, address: string, family: number) => void) => {
      seen.push(host);
      callback(new IconError("blocked"), "", 4);
    };
    const controller = new AbortController();
    const failure = await nodeTransport(new URL("http://ejemplo.invalid/favicon.ico"), {
      lookup,
      signal: controller.signal,
      headers: { "user-agent": "MiniDeck" },
    }).then(
      () => null,
      (err: unknown) => err,
    );
    expect(seen).toEqual(["ejemplo.invalid"]);
    expect(failure instanceof IconError && failure.code).toBe("blocked");
  });
});

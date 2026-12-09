// Descarga del favicon: todo con transporte y DNS falsos, nunca red real.
// El transporte falso se porta como node: un host que no es IP literal pasa
// por el lookup que recibe (el revisado) antes de "conectar".
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FAVICON_MAX_BYTES,
  FAVICON_MAX_REDIRECTS,
  FAVICON_TIMEOUT_MS,
  fetchFavicon,
  findIconHref,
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

  it("respuesta de 10 MB sin Content-Length: se corta en 1 MB, se destruye y da too_large", async () => {
    expect(FAVICON_MAX_BYTES).toBe(1024 * 1024);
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

// ---------------------------------------------------------------- favicon desde la página

const html = (head: string): Buffer => Buffer.from(`<!doctype html><html><head><title>t</title>${head}</head><body>hola</body></html>`, "utf8");
const DNS = { "ejemplo.com": [PUBLIC], "www.ejemplo.com": [PUBLIC], "cdn.otro.net": ["1.1.1.1"], "interno.otro.net": ["10.0.0.7"] };

describe("findIconHref: extractor simple de <link>", () => {
  it("icon, shortcut icon y apple-touch-icon; prefiere apple-touch-icon; comillas dobles, simples o ninguna", () => {
    expect(findIconHref('<link rel="icon" href="/a.png">')).toBe("/a.png");
    expect(findIconHref("<LINK REL='Shortcut Icon' HREF='b.ico'>")).toBe("b.ico");
    expect(findIconHref("<link href=c.png rel=apple-touch-icon>")).toBe("c.png");
    expect(findIconHref('<link rel="icon" href="/a.png"><link rel="apple-touch-icon" href="/t.png">')).toBe("/t.png");
    expect(findIconHref('<link rel="icon" href="/1.png"><link rel="icon" href="/2.png">')).toBe("/1.png");
    expect(findIconHref('<link rel="apple-touch-icon-precomposed" href="/p.png"><link rel="icon" href="/i.png">')).toBe("/i.png");
  });

  it("ignora otros rel, href vacío, comentarios y cosas que no son <link>; decodifica &amp;", () => {
    expect(findIconHref('<link rel="stylesheet" href="/s.css">')).toBeNull();
    expect(findIconHref('<link rel="icon" href="">')).toBeNull();
    expect(findIconHref('<link rel="icon">')).toBeNull();
    expect(findIconHref('<!-- <link rel="icon" href="/viejo.png"> --><link rel="icon" href="/nuevo.png">')).toBe("/nuevo.png");
    expect(findIconHref('<linked rel="icon" href="/no.png"><a rel="icon" href="/no2.png">')).toBeNull();
    expect(findIconHref('<link rel="icon" href="/i.png?a=1&amp;b=2">')).toBe("/i.png?a=1&b=2");
    expect(findIconHref('<link rel="icon" data-href="/no.png" href=" /si.png ">')).toBe("/si.png");
    expect(findIconHref("")).toBeNull();
    expect(findIconHref("<link")).toBeNull();
    expect(findIconHref('<!-- sin cerrar <link rel="icon" href="/no.png">')).toBeNull();
    expect(findIconHref('<link rel="icon" <link rel="icon" href="/si.png">')).toBe("/si.png");
  });

  it("adversarial: 256 KB de '<link ' sin cerrar, de atributos o de comentarios se recorren en tiempo lineal", () => {
    for (const piece of ["<link ", '<link rel="icon" a=', "<!--<link ", "<link rel=icon href=x b ".repeat(3) + "\n"]) {
      const page = piece.repeat(Math.ceil(FAVICON_MAX_BYTES / piece.length)).slice(0, FAVICON_MAX_BYTES);
      const started = performance.now();
      findIconHref(page);
      expect(performance.now() - started, JSON.stringify(piece)).toBeLessThan(1000);
    }
  });
});

describe("favicon: si los dos candidatos fallan, se busca el <link> de la página", () => {
  it("href relativo: se resuelve contra la URL FINAL de la página (tras su redirección) y se descarga", async () => {
    const net = fakeNet(
      {
        "https://ejemplo.com/blog/post": { status: 301, headers: { location: "https://www.ejemplo.com/inicio/" } },
        "https://www.ejemplo.com/inicio/": { status: 200, body: html('<link rel="icon" href="img/i.png">') },
        "https://www.ejemplo.com/inicio/img/i.png": { status: 200, body: PNG },
      },
      DNS,
    );
    const bytes = await fetchFavicon("https://ejemplo.com/blog/post#seccion", { transport: net.transport, resolve: net.resolve });
    expect(bytes.equals(PNG)).toBe(true);
    expect(net.requests.map((r) => r.url)).toEqual([
      "https://ejemplo.com/apple-touch-icon.png",
      "https://ejemplo.com/favicon.ico",
      "https://ejemplo.com/blog/post",
      "https://www.ejemplo.com/inicio/",
      "https://www.ejemplo.com/inicio/img/i.png",
    ]);
  });

  it("href absoluto a otro dominio público: se descarga pasando por el lookup revisado", async () => {
    const net = fakeNet(
      {
        "https://ejemplo.com/": { status: 200, body: html('<link rel="shortcut icon" href="https://cdn.otro.net/fav.ico">') },
        "https://cdn.otro.net/fav.ico": { status: 200, body: ICO_BYTES },
      },
      DNS,
    );
    const bytes = await fetchFavicon("https://ejemplo.com/", { transport: net.transport, resolve: net.resolve });
    expect(bytes.equals(ICO_BYTES)).toBe(true);
    expect(net.lookups).toContain("cdn.otro.net");
    expect(net.requests.at(-1)?.url).toBe("https://cdn.otro.net/fav.ico");
  });

  it("href a 127.0.0.1 o a un dominio que resuelve a privada: blocked, sin pedirlo", async () => {
    for (const href of ["http://127.0.0.1/fav.ico", "http://[::1]/fav.ico", "http://interno.otro.net/fav.ico"]) {
      const net = fakeNet({ "http://ejemplo.com/": { status: 200, body: html(`<link rel="icon" href="${href}">`) } }, DNS);
      expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve })), href).toBe("blocked");
      expect(net.requests.map((r) => r.url), href).toEqual([
        "http://ejemplo.com/apple-touch-icon.png",
        "http://ejemplo.com/favicon.ico",
        "http://ejemplo.com/",
      ]);
    }
  });

  it("href data:, javascript:, file: o con usuario y clave: bad_url, sin pedirlo", async () => {
    for (const href of [
      "data:image/png;base64,iVBORw0KGgo=",
      "javascript:alert(1)",
      "file:///C:/Windows/win.ini",
      "ftp://cdn.otro.net/x.ico",
      "https://usuario:clave@cdn.otro.net/x.ico",
    ]) {
      const net = fakeNet({ "http://ejemplo.com/": { status: 200, body: html(`<link rel="icon" href="${href}">`) } }, DNS);
      expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve })), href).toBe("bad_url");
      expect(net.requests, href).toHaveLength(3);
      expect(net.lookups, href).not.toContain("cdn.otro.net");
    }
  });

  it("página de 10 MB: se corta en 1 MB, se destruye y no se pide nada más", async () => {
    let sent = 0;
    const tenMegas = async function* () {
      yield html('<link rel="stylesheet" href="/s.css">');
      for (let i = 0; i < 160; i++) {
        sent += 64 * 1024;
        yield Buffer.alloc(64 * 1024, 0x20);
      }
      yield Buffer.from('<link rel="icon" href="/tarde.png">');
    };
    const net = fakeNet({ "http://ejemplo.com/": { status: 200, body: tenMegas } }, DNS);
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve }))).toBe("too_large");
    expect(sent).toBeLessThanOrEqual(FAVICON_MAX_BYTES + 64 * 1024);
    expect(net.destroyed).toContain("http://ejemplo.com/");
    expect(net.requests).toHaveLength(3);
  });

  it("página sin <link> de ícono: not_found; el ícono del <link> que no es imagen: invalid_image", async () => {
    const none = fakeNet({ "http://ejemplo.com/": { status: 200, body: html('<link rel="stylesheet" href="/s.css">') } }, DNS);
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: none.transport, resolve: none.resolve }))).toBe("not_found");
    expect(none.requests).toHaveLength(3);
    const fake = fakeNet(
      {
        "http://ejemplo.com/": { status: 200, body: html('<link rel="icon" href="/i.png">') },
        "http://ejemplo.com/i.png": { status: 200, body: HTML_BYTES },
      },
      DNS,
    );
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: fake.transport, resolve: fake.resolve }))).toBe("invalid_image");
  });

  it("un candidato con error 500 conserva su error si la página tampoco da nada", async () => {
    const net = fakeNet({ "http://ejemplo.com/favicon.ico": { status: 500 } }, DNS);
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve }))).toBe("http_error");
    expect(net.requests).toHaveLength(3);
  });

  it("si un candidato es imagen, la página no se pide", async () => {
    const net = fakeNet({ "http://ejemplo.com/favicon.ico": { status: 200, body: ICO_BYTES } }, DNS);
    await fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve });
    expect(net.requests.map((r) => r.url)).toEqual(["http://ejemplo.com/apple-touch-icon.png", "http://ejemplo.com/favicon.ico"]);
  });

  it("el plazo de 5 s cubre también la página y su ícono", async () => {
    vi.useFakeTimers();
    const net = fakeNet(
      {
        "http://ejemplo.com/": { status: 200, body: html('<link rel="icon" href="/lento.png">') },
        "http://ejemplo.com/lento.png": { status: 200, hang: true },
      },
      DNS,
    );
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
});

// ---------------------------------------------------------------- pruebas faltantes de favicon

describe("favicon: credenciales, cookies y topes exactos", () => {
  it("URL con usuario o clave: bad_url sin ninguna petición ni DNS", async () => {
    for (const url of ["https://usuario:clave@ejemplo.com/", "https://usuario@ejemplo.com/", "https://:clave@ejemplo.com/", "http://u:p@1.1.1.1/"]) {
      const net = fakeNet({}, DNS);
      expect(await codeOf(fetchFavicon(url, { transport: net.transport, resolve: net.resolve })), url).toBe("bad_url");
      expect(net.requests, url).toEqual([]);
      expect(net.lookups, url).toEqual([]);
    }
  });

  it("redirección a una URL con usuario y clave: bad_url sin pedirla", async () => {
    const net = fakeNet(
      { "http://ejemplo.com/apple-touch-icon.png": { status: 302, headers: { location: "http://u:p@cdn.otro.net/x.png" } } },
      DNS,
    );
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve }))).toBe("bad_url");
    expect(net.requests).toHaveLength(1);
  });

  it("ninguna petición (candidatos, página, ícono del <link>) lleva Cookie ni Authorization; la Set-Cookie no viaja en la redirección", async () => {
    const net = fakeNet(
      {
        "http://ejemplo.com/apple-touch-icon.png": { status: 302, headers: { location: "/x", "set-cookie": "sesion=SECRETO1; Path=/" } },
        "http://ejemplo.com/x": { status: 404 },
        "http://ejemplo.com/pagina": { status: 302, headers: { location: "/pagina2", "set-cookie": "sesion=SECRETO2; Path=/" } },
        "http://ejemplo.com/pagina2": {
          status: 200,
          headers: { "set-cookie": "sesion=SECRETO3" },
          body: html('<link rel="icon" href="/i.png">'),
        },
        "http://ejemplo.com/i.png": { status: 200, body: PNG },
      },
      DNS,
    );
    expect((await fetchFavicon("http://ejemplo.com/pagina", { transport: net.transport, resolve: net.resolve })).equals(PNG)).toBe(true);
    expect(net.requests).toHaveLength(6);
    for (const request of net.requests) {
      const names = Object.keys(request.headers).map((name) => name.toLowerCase());
      expect(names, request.url).not.toContain("cookie");
      expect(names, request.url).not.toContain("authorization");
      expect(names, request.url).not.toContain("proxy-authorization");
      expect(Object.values(request.headers).join("\n"), request.url).not.toMatch(/SECRETO/);
    }
  });

  it("Content-Length 1048576 se acepta; 1048577 se rechaza antes de leer el cuerpo", async () => {
    const exact = Buffer.concat([PNG, Buffer.alloc(FAVICON_MAX_BYTES - PNG.length)]);
    expect(exact.length).toBe(1048576);
    const ok = fakeNet(
      { "http://ejemplo.com/apple-touch-icon.png": { status: 200, headers: { "content-length": "1048576" }, body: exact } },
      DNS,
    );
    expect((await fetchFavicon("http://ejemplo.com/", { transport: ok.transport, resolve: ok.resolve })).equals(exact)).toBe(true);

    let read = 0;
    const body = async function* () {
      read++;
      yield exact;
    };
    const big = fakeNet(
      { "http://ejemplo.com/apple-touch-icon.png": { status: 200, headers: { "content-length": "1048577" }, body } },
      DNS,
    );
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: big.transport, resolve: big.resolve }))).toBe("too_large");
    expect(read).toBe(0);
    expect(big.destroyed).toContain("http://ejemplo.com/apple-touch-icon.png");
  });

  it("cuerpo de 1 MB exacto pasa; 1 MB + 1 corta y destruye el socket", async () => {
    const exact = Buffer.concat([PNG, Buffer.alloc(FAVICON_MAX_BYTES - PNG.length)]);
    const okNet = fakeNet(
      {
        "http://ejemplo.com/apple-touch-icon.png": {
          status: 200,
          body: async function* () {
            yield exact.subarray(0, 1000);
            yield exact.subarray(1000);
          },
        },
      },
      DNS,
    );
    expect((await fetchFavicon("http://ejemplo.com/", { transport: okNet.transport, resolve: okNet.resolve })).equals(exact)).toBe(true);
    expect(okNet.destroyed).toEqual([]);

    let pulledAfter = false;
    const overNet = fakeNet(
      {
        "http://ejemplo.com/apple-touch-icon.png": {
          status: 200,
          body: async function* () {
            yield exact;
            yield Buffer.from([0]);
            pulledAfter = true;
            yield Buffer.alloc(1000);
          },
        },
      },
      DNS,
    );
    expect(await codeOf(fetchFavicon("http://ejemplo.com/", { transport: overNet.transport, resolve: overNet.resolve }))).toBe("too_large");
    expect(overNet.destroyed).toContain("http://ejemplo.com/apple-touch-icon.png");
    expect(pulledAfter).toBe(false);
  });
});

describe("descarga previa a la conversión: hasta 1 MB", () => {
  const MB = 1024 * 1024;
  const bigIcon = (bytes: number): Buffer => Buffer.concat([PNG, Buffer.alloc(bytes - PNG.length, 1)]);
  const fetchWith = (routes: Record<string, Route>) => {
    const net = fakeNet(routes, DNS);
    return fetchFavicon("http://ejemplo.com/", { transport: net.transport, resolve: net.resolve });
  };

  it("el tope de descarga es 1 MB", () => {
    expect(FAVICON_MAX_BYTES).toBe(MB);
  });

  it("un ícono de 300 KB se baja entero (después se convierte)", async () => {
    const icon = bigIcon(300 * 1024);
    const got = await fetchWith({ "http://ejemplo.com/apple-touch-icon.png": { status: 200, body: icon } });
    expect(got.equals(icon)).toBe(true);
  });

  it("una página de 900 KB con su <link> sirve para encontrar el ícono", async () => {
    const page = Buffer.concat([html('<link rel="icon" href="/i.png">'), Buffer.alloc(900 * 1024, 0x20)]);
    const icon = bigIcon(300 * 1024);
    const got = await fetchWith({
      "http://ejemplo.com/": { status: 200, body: page },
      "http://ejemplo.com/i.png": { status: 200, body: icon },
    });
    expect(got.equals(icon)).toBe(true);
  });

  it("una imagen de 2 MB se rechaza con too_large (por Content-Length o por cuerpo)", async () => {
    const two = bigIcon(2 * MB);
    const byBody = fetchWith({ "http://ejemplo.com/apple-touch-icon.png": { status: 200, body: two } });
    expect(await codeOf(byBody)).toBe("too_large");
    const byLength = fetchWith({ "http://ejemplo.com/apple-touch-icon.png": { status: 200, headers: { "content-length": String(2 * MB) }, body: two } });
    expect(await codeOf(byLength)).toBe("too_large");
  });
});

describe("README: los topes del favicon", () => {
  it("la línea de la web dice los mismos topes que el código (redirecciones, segundos y MB)", () => {
    const readme = readFileSync(join(import.meta.dirname, "..", "README.md"), "utf8");
    const line = readme.split(/\r?\n/).find((l) => l.includes("/apple-touch-icon.png") && l.includes("redirecciones"));
    expect(line).toBeDefined();
    const caps = /máximo (\d+) redirecciones, (\d+) s y (\d+) (KB|MB)/.exec(line!);
    expect(caps, line).not.toBeNull();
    const bytes = Number(caps![3]) * (caps![4] === "MB" ? 1024 * 1024 : 1024);
    expect([Number(caps![1]), Number(caps![2]) * 1000, bytes]).toEqual([FAVICON_MAX_REDIRECTS, FAVICON_TIMEOUT_MS, FAVICON_MAX_BYTES]);
  });
});

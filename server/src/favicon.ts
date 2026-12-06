// Descarga del favicon de un sitio, SOLO cuando la persona aprieta "Obtener
// ícono" en el panel. Nunca automático.
//
// Protecciones:
// - Solo http y https, sin usuario ni clave en la URL.
// - Cada destino se comprueba con la IP YA RESUELTA: el chequeo vive dentro
//   del lookup que usa el socket, así que se conecta exactamente a la IP
//   revisada (un DNS que cambia entre el chequeo y la conexión no lo esquiva).
//   Una IP literal en la URL se revisa antes (node no llama al lookup).
// - Redirecciones a mano, como mucho 3, y cada una pasa por lo mismo.
// - Plazo total de 5 s; como mucho 1 MB (se corta al pasarse). Es el tope de la
//   descarga previa a la conversión; lo que se guarda sigue siendo PNG ≤256×256 y ≤256 KB.
// - Si /apple-touch-icon.png y /favicon.ico no sirven, se baja la página (mismos
//   topes) y se busca su <link rel=icon|apple-touch-icon> con un extractor de
//   texto; el href se resuelve contra la URL final y se baja por el mismo camino.
// - Sin cookies ni credenciales: los únicos headers son los de abajo, sin
//   agente compartido (agent: false) y sin seguir Set-Cookie.
import dns from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { IconError } from "./icon-error.ts";
import { isBlockedAddress } from "./net-guard.ts";
import { sniffImage } from "./png.ts";

export const FAVICON_TIMEOUT_MS = 5000;
export const FAVICON_MAX_BYTES = 1024 * 1024;
export const FAVICON_MAX_REDIRECTS = 3;

/** Lo que se pide, en orden, en el origen de la página. */
const CANDIDATES = ["/apple-touch-icon.png", "/favicon.ico"] as const;
/** Los únicos headers que salen. identity: sin gzip, así el tope de bytes es el real. */
const HEADERS: Readonly<Record<string, string>> = {
  "user-agent": "MiniDeck",
  accept: "image/png,image/x-icon,image/*;q=0.8",
  "accept-encoding": "identity",
};
/** Para bajar la página (el último intento): mismos headers, otro Accept. */
const PAGE_HEADERS: Readonly<Record<string, string>> = { ...HEADERS, accept: "text/html,application/xhtml+xml;q=0.9" };
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** Estos cortan todo: no se prueba el siguiente candidato. */
const FATAL: ReadonlySet<string> = new Set(["blocked", "bad_url", "timeout"]);

export type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | { address: string; family: number }[],
  family?: number,
) => void;
/** La firma del `lookup` de node:net. */
export type GuardedLookup = (hostname: string, options: unknown, callback: LookupCallback) => void;

export interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Buffer>;
  destroy(): void;
}
export interface HttpRequestOptions {
  /** El socket resuelve el nombre SOLO con esto. */
  lookup: GuardedLookup;
  signal: AbortSignal;
  headers: Record<string, string>;
}
export type HttpTransport = (url: URL, options: HttpRequestOptions) => Promise<HttpResponse>;
export type Resolver = (hostname: string) => Promise<{ address: string; family: number }[]>;

export interface FaviconOptions {
  /** Solo las pruebas lo cambian. */
  transport?: HttpTransport;
  /** Solo las pruebas lo cambian. */
  resolve?: Resolver;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

/** Lo que usa el resto del servidor: URL de la página → bytes de una imagen. Rechaza con IconError. */
export type FaviconFetcher = (pageUrl: string) => Promise<Buffer>;

const systemResolve: Resolver = (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true });

/**
 * Lookup que resuelve con `resolve` y entrega solo direcciones revisadas. Si
 * ALGUNA está bloqueada, falla con IconError("blocked") y no se conecta a nada.
 */
export function guardedLookup(resolve: Resolver): GuardedLookup {
  return (hostname, options, callback) => {
    const all = typeof options === "object" && options !== null && (options as { all?: unknown }).all === true;
    resolve(hostname).then(
      (list) => {
        if (list.length === 0 || list.some((entry) => isBlockedAddress(entry.address))) {
          callback(new IconError("blocked") as unknown as NodeJS.ErrnoException, all ? [] : "", 4);
          return;
        }
        if (all) callback(null, list.map(({ address, family }) => ({ address, family })));
        else callback(null, list[0]!.address, list[0]!.family);
      },
      () => callback(new IconError("not_found") as unknown as NodeJS.ErrnoException, all ? [] : "", 4),
    );
  };
}

/** Transporte real: http/https de node, sin agente compartido y con el lookup revisado. */
export const nodeTransport: HttpTransport = (url, { lookup, signal, headers }) =>
  new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    try {
      const req = send(
        url,
        { method: "GET", headers, lookup: lookup as never, signal, agent: false, maxHeaderSize: 16 * 1024 },
        (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res, destroy: () => res.destroy() }),
      );
      req.on("error", reject);
      req.end();
    } catch (err) {
      reject(err);
    }
  });

// Sin "<" adentro: cada <link sin cerrar corta en el siguiente "<", así el recorrido es lineal.
const LINK_RE = /<link(?=[\s/>])([^<>]*)>/gi;
const ATTR_RE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const ENTITIES: Readonly<Record<string, string>> = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&apos;": "'", "&lt;": "<", "&gt;": ">" };

/**
 * El href del mejor <link> de ícono del HTML, sin interpretarlo ni ejecutar
 * nada: apple-touch-icon antes que icon / shortcut icon; a igual tipo, el
 * primero. Lo de adentro de comentarios no cuenta. null si no hay.
 */
export function findIconHref(html: string): string | null {
  const text = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  let best: { rank: number; href: string } | null = null;
  for (const link of text.matchAll(LINK_RE)) {
    const attrs = new Map<string, string>();
    for (const attr of link[1]!.matchAll(ATTR_RE)) {
      const name = attr[1]!.toLowerCase();
      if (!attrs.has(name)) attrs.set(name, attr[2] ?? attr[3] ?? attr[4] ?? "");
    }
    const rel = (attrs.get("rel") ?? "").toLowerCase().split(/\s+/);
    const rank = rel.includes("apple-touch-icon") ? 0 : rel.includes("icon") ? 1 : -1;
    const href = (attrs.get("href") ?? "").replace(/&(?:amp|quot|#39|apos|lt|gt);/g, (entity) => ENTITIES[entity]!).trim();
    if (rank < 0 || href === "") continue;
    if (best === null || rank < best.rank) best = { rank, href };
  }
  return best?.href ?? null;
}

/** La URL si es http/https sin credenciales; si no, IconError("bad_url"). */
function webUrl(text: string | URL): URL {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new IconError("bad_url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new IconError("bad_url");
  if (url.username !== "" || url.password !== "" || url.hostname === "") throw new IconError("bad_url");
  return url;
}

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** `promise`, o IconError("timeout") en cuanto se aborte (aunque el transporte no se entere). */
function untilAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new IconError("timeout"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new IconError("timeout"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function asIconError(err: unknown, signal: AbortSignal): IconError {
  if (signal.aborted) return new IconError("timeout");
  if (err instanceof IconError) return err;
  return new IconError("http_error");
}

interface Context {
  transport: HttpTransport;
  lookup: GuardedLookup;
  signal: AbortSignal;
  maxBytes: number;
  maxRedirects: number;
}

async function readCapped(res: HttpResponse, ctx: Context): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body) {
      if (ctx.signal.aborted) throw new IconError("timeout");
      size += chunk.length;
      if (size > ctx.maxBytes) throw new IconError("too_large");
      chunks.push(chunk);
    }
  } catch (err) {
    res.destroy();
    throw err;
  }
  return Buffer.concat(chunks);
}

/** Un pedido, siguiendo redirecciones: los bytes y la URL final (la que respondió 200). */
async function fetchOne(start: URL, ctx: Context, headers: Readonly<Record<string, string>> = HEADERS): Promise<{ bytes: Buffer; url: URL }> {
  let url = start;
  for (let redirects = 0; ; redirects++) {
    url = webUrl(url);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) !== 0 && isBlockedAddress(host)) throw new IconError("blocked");
    const res = await untilAbort(ctx.transport(url, { lookup: ctx.lookup, signal: ctx.signal, headers: { ...headers } }), ctx.signal);
    if (REDIRECTS.has(res.status)) {
      res.destroy();
      const location = header(res.headers.location);
      if (location === undefined || location === "") throw new IconError("http_error");
      if (redirects >= ctx.maxRedirects) throw new IconError("too_many_redirects");
      try {
        url = new URL(location, url);
      } catch {
        throw new IconError("bad_url");
      }
      continue;
    }
    if (res.status === 404 || res.status === 410) {
      res.destroy();
      throw new IconError("not_found");
    }
    if (res.status !== 200) {
      res.destroy();
      throw new IconError("http_error");
    }
    const length = Number(header(res.headers["content-length"]));
    if (Number.isFinite(length) && length > ctx.maxBytes) {
      res.destroy();
      throw new IconError("too_large");
    }
    return { bytes: await readCapped(res, ctx), url };
  }
}

/** El ícono que declara la página en su <link>, bajado por el mismo camino. Rechaza con IconError. */
async function fetchFromPage(page: URL, ctx: Context): Promise<Buffer> {
  const { bytes, url } = await fetchOne(page, ctx, PAGE_HEADERS);
  const href = findIconHref(bytes.toString("utf8"));
  if (href === null) throw new IconError("not_found");
  let icon: URL;
  try {
    icon = new URL(href, url);
  } catch {
    throw new IconError("bad_url");
  }
  return (await fetchOne(icon, ctx)).bytes;
}

/**
 * Bytes de una imagen (PNG, ICO, JPEG, GIF o BMP) del origen de `pageUrl`.
 * Rechaza con IconError; los mensajes nunca llevan la URL.
 */
export async function fetchFavicon(pageUrl: string, options: FaviconOptions = {}): Promise<Buffer> {
  const base = webUrl(pageUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? FAVICON_TIMEOUT_MS);
  const ctx: Context = {
    transport: options.transport ?? nodeTransport,
    lookup: guardedLookup(options.resolve ?? systemResolve),
    signal: controller.signal,
    maxBytes: options.maxBytes ?? FAVICON_MAX_BYTES,
    maxRedirects: options.maxRedirects ?? FAVICON_MAX_REDIRECTS,
  };
  try {
    let firstError: IconError | null = null;
    const page = new URL(base);
    page.hash = "";
    // Los dos de siempre en el origen y, si ninguno sirve, lo que declara la página.
    const attempts = [
      ...CANDIDATES.map((path) => async () => (await fetchOne(new URL(path, base.origin), ctx)).bytes),
      () => fetchFromPage(page, ctx),
    ];
    for (const attempt of attempts) {
      try {
        const bytes = await attempt();
        if (sniffImage(bytes) !== null) return bytes;
        firstError ??= new IconError("invalid_image");
      } catch (err) {
        const error = asIconError(err, controller.signal);
        if (FATAL.has(error.code)) throw error;
        if (error.code !== "not_found") firstError ??= error;
      }
    }
    throw firstError ?? new IconError("not_found");
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

// Panel de configuración: HTTP solo en 127.0.0.1. Lo puede abrir el navegador
// del propio equipo, y por eso mismo cualquier página web que ese navegador
// visite podría intentar hablarle. Cada pedido pasa por cuatro guardias antes
// de llegar a una ruta: socket local, Host, Origin/Sec-Fetch-Site y token de
// sesión. Si alguna falla, 403 sin decir cuál.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { ActionError, abortableSleep } from "../actions.ts";
import { tokensEqual } from "../auth.ts";
import { isFolder, parseDeck } from "../buttons.ts";
import type { Action, DeckDocument } from "../buttons.ts";
import { IconError } from "../icon-error.ts";
import { MAX_UPLOAD_BYTES } from "../icon-sources.ts";
import type { IconRequest } from "../icon-sources.ts";
import { ICON_HASH_RE } from "../icon-store.ts";
import { iconsForPanel } from "../icons.ts";
import { SaveError } from "./store.ts";
import type { DeckSnapshot } from "./store.ts";

/** Única interfaz donde escucha el panel. Nunca 0.0.0.0. */
export const PANEL_HOST = "127.0.0.1";
/** Tope del cuerpo de un POST: 256 botones caben de sobra. */
export const PANEL_MAX_BODY = 1024 * 1024;
/**
 * Probar algo que manda teclas espera esto EN EL SERVIDOR antes de ejecutar:
 * es el tiempo para cambiar a la ventana de destino (si no, las teclas caen
 * en el panel). El navegador solo muestra la cuenta.
 */
export const TEST_DELAY_MS = 3000;

export interface PanelStatus {
  /** iPads autenticados ahora. Solo la cantidad: nada de IPs. */
  clients: number;
  obs: { configured: boolean; connected: boolean; scenes: string[] };
  screen: { active: boolean; captures: number };
  /** gen sube con cada código del panel; end dice cómo terminó el último. */
  pairing: { active: boolean; remainingMs: number; gen: number; end: string | null };
}

/** Lo que el panel puede hacer. Nada de esto expone el token del iPad ni la clave de OBS. */
export interface PanelBackend {
  readonly allowShell: boolean;
  readonly platform: string;
  readDeck(): DeckSnapshot;
  /** Lanza SaveError. Devuelve la rev nueva y a cuántos iPads se avisó. */
  saveDeck(doc: unknown, rev: unknown): Promise<{ rev: string; notified: number }>;
  status(): PanelStatus;
  /** Código de emparejamiento nuevo. */
  newPairCode(): { code: string; ttlMs: number; gen: number };
  /** Ejecuta una acción ya validada (botón Probar). Lanza ActionError. */
  test(action: Action, signal: AbortSignal): Promise<void>;
  /** Diálogo del sistema para elegir un archivo. Ausente si no hay. */
  pickFile?: () => Promise<string | null>;
  /** El PNG (ya validado) de ese hash, para la vista previa. null si no hay. */
  iconImage?: (hash: string) => Buffer | null;
  /**
   * "Obtener ícono" y "Subir imagen": guarda la imagen y devuelve su hash.
   * Rechaza con IconError. Es lo ÚNICO que dispara PowerShell, Steam o la descarga.
   */
  obtainIcon?: (request: IconRequest) => Promise<string>;
  /** Qué fuentes hay en este sistema (el panel habilita los botones según esto). */
  iconSources?: readonly string[];
  /**
   * Cierre ordenado de todo MiniDeck (npm run autostart:stop). Se llama una
   * sola vez, después de mandar la respuesta. Ausente = "unsupported".
   */
  shutdown?: () => void;
}

/** Largo máximo de una ruta o URL pedida para "Obtener ícono". */
const MAX_ICON_TARGET = 2048;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Estado HTTP de cada error de imagen; los demás van con 200 y ok: false. */
const ICON_ERROR_STATUS: Readonly<Partial<Record<string, number>>> = {
  invalid_image: 400,
  bad_url: 400,
  bad_target: 400,
  too_large: 413,
  busy: 409,
};

/** Un pedido de "Obtener ícono" bien formado, o null. */
function iconFetchRequest(body: Record<string, unknown>): IconRequest | null {
  const { source } = body;
  const text = (value: unknown): value is string => typeof value === "string" && value.length >= 1 && value.length <= MAX_ICON_TARGET;
  if (source === "app") return text(body.target) && body.url === undefined ? { source, target: body.target } : null;
  if (source === "steam" || source === "web") return text(body.url) && body.target === undefined ? { source, url: body.url } : null;
  return null;
}

export interface PanelOptions {
  backend: PanelBackend;
  /** Token de sesión. Por defecto, 32 bytes aleatorios nuevos. */
  token?: string;
  log?: (line: string) => void;
  /** Espera de Probar con teclas. Solo las pruebas lo cambian. */
  testDelayMs?: number;
  /** Cómo se espera (rechaza si se aborta). Solo las pruebas lo cambian. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Cómo terminó la última prueba (solo códigos: nunca mensajes ni rutas). */
export interface TestResult {
  seq: number;
  ok: boolean;
  error?: string;
  step?: number;
  total?: number;
}

export interface PanelServer {
  readonly server: Server;
  readonly token: string;
  /** Escucha en 127.0.0.1 (y en ningún otro lado). Resuelve con la URL del panel. */
  listen(port: number): Promise<string>;
  close(): void;
}

interface Asset {
  type: string;
  body: Buffer;
}

/** GET <token>/api/icon-image/<hash>: vista previa de una imagen guardada. */
const ICON_IMAGE_PREFIX = "/api/icon-image/";

/** Lista cerrada: no hay forma de pedir otro archivo del disco. */
const ASSET_FILES: Readonly<Record<string, { file: string; type: string }>> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/panel.css": { file: "panel.css", type: "text/css; charset=utf-8" },
  "/panel.js": { file: "panel.js", type: "text/javascript; charset=utf-8" },
  "/model.js": { file: "model.js", type: "text/javascript; charset=utf-8" },
};

let assetCache: Map<string, Asset> | null = null;

function assets(): Map<string, Asset> {
  if (assetCache) return assetCache;
  const dir = join(import.meta.dirname, "public");
  assetCache = new Map(
    Object.entries(ASSET_FILES).map(([path, { file, type }]) => [path, { type, body: readFileSync(join(dir, file)) }]),
  );
  return assetCache;
}

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

function isLoopback(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::ffff:127.0.0.1";
}

/**
 * Las guardias. Devuelve la ruta dentro del panel (lo que sigue al token) o
 * null si el pedido no se atiende. Exportada para probarla sola.
 */
export function guard(req: IncomingMessage, port: number, token: string): string | null {
  if (!isLoopback(req.socket.remoteAddress)) return null;

  // DNS rebinding: un dominio ajeno que resuelve a 127.0.0.1 llega con su
  // propio nombre en Host. Solo valen los dos nombres locales con este puerto.
  const host = req.headers.host;
  if (host !== `${PANEL_HOST}:${port}` && host?.toLowerCase() !== `localhost:${port}`) return null;

  // Si viene Origin tiene que ser exactamente el propio. "null" (sandbox,
  // file://) tampoco vale. Un POST sin Origin no viene de este panel.
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${host}`) return null;
  if (req.method === "POST" && origin === undefined) return null;
  // Otra página del mismo equipo (localhost:otro puerto) es "same-site": tampoco.
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return null;

  // /<token>/resto. Nada de URLs absolutas ni rarezas: solo un path simple.
  const url = req.url ?? "";
  if (!url.startsWith("/")) return null;
  const path = url.split("?")[0] as string;
  const slash = path.indexOf("/", 1);
  const given = slash === -1 ? path.slice(1) : path.slice(1, slash);
  if (!tokensEqual(given, token)) return null;
  return slash === -1 ? "" : path.slice(slash);
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const type = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") {
      reject(new HttpError(403, "forbidden"));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on("data", (chunk: Buffer) => {
      if (failed) return;
      size += chunk.length;
      if (size > PANEL_MAX_BODY) {
        failed = true;
        reject(new HttpError(413, "too_large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (failed) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "bad_json"));
      }
    });
    req.on("error", () => {
      failed = true;
      reject(new HttpError(400, "bad_request"));
    });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const KEY_ACTIONS: ReadonlySet<string> = new Set(["hotkey", "media", "text"]);

/** true si la acción manda teclas (hotkey, media o text), sola o como paso de una multi. */
export function sendsKeys(action: Action): boolean {
  if (action.type === "multi") return action.steps.some((step) => !("wait" in step) && KEY_ACTIONS.has(step.type));
  return KEY_ACTIONS.has(action.type);
}

function resultOf(seq: number, err: unknown): TestResult {
  const error = err instanceof ActionError ? err.code : "action_failed";
  const at = err instanceof ActionError && err.step !== undefined ? { step: err.step, total: err.total } : {};
  return { seq, ok: false, error, ...at };
}

/** Valida un botón suelto con el mismo validador de buttons.local.json. */
function testableAction(raw: unknown): Action {
  let profiles;
  try {
    // Probar no usa la imagen: su formato se valida, pero no se exige que exista.
    profiles = parseDeck({ version: 2, profiles: [{ id: "prueba", name: "Prueba", buttons: [raw] }] }, "strict", () => true);
  } catch (err) {
    throw new HttpError(400, "invalid", (err as Error).message.replace(/^perfil #1, /, ""));
  }
  const item = profiles[0]?.buttons[0];
  if (!item || isFolder(item)) throw new HttpError(400, "invalid", "una carpeta no se puede probar");
  return item.action;
}

export function createPanelServer(options: PanelOptions): PanelServer {
  const backend = options.backend;
  // base64url: no se confunde con el token del iPad (hex) ni con nada que lo parezca.
  const token = options.token ?? randomBytes(32).toString("base64url");
  const log = options.log ?? (() => {});
  const testDelayMs = options.testDelayMs ?? TEST_DELAY_MS;
  const sleep = options.sleep ?? abortableSleep;
  /**
   * La prueba pendiente (esperando sus 3 s) o en curso: una a la vez, y se
   * puede detener. Se toma y se suelta sin await de por medio entre mirar y
   * asignar, así dos pedidos juntos nunca entran los dos.
   */
  let testing: { controller: AbortController; seq: number } | null = null;
  let testSeq = 0;
  let lastTest: TestResult | null = null;
  let picking = false;
  /** Ya se pidió el cierre: un segundo pedido (doble clic, reintento) no lo repite. */
  let shuttingDown = false;

  // requireHostHeader: false para que un pedido sin Host reciba el mismo 403
  // que todos los malos (y no un 400 de Node).
  const server = createServer({ requireHostHeader: false }, (req, res) => {
    void handle(req, res);
  });
  server.on("clientError", (_err, socket) => socket.destroy());

  const port = (): number => (server.address() as AddressInfo | null)?.port ?? -1;

  function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
    if (res.headersSent) return;
    res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type });
    res.end(body);
  }

  function json(res: ServerResponse, status: number, value: unknown): void {
    send(res, status, "application/json; charset=utf-8", JSON.stringify(value));
  }

  function forbidden(res: ServerResponse): void {
    send(res, 403, "text/plain; charset=utf-8", "prohibido");
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = guard(req, port(), token);
    if (path === null) {
      forbidden(res);
      return;
    }
    try {
      if (req.method === "GET") {
        handleGet(path, res);
        return;
      }
      if (req.method === "POST") {
        await handlePost(path, await readBody(req), res);
        return;
      }
      // OPTIONS (preflight de CORS) y todo lo demás.
      forbidden(res);
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.status === 403) forbidden(res);
        else json(res, err.status, { ok: false, error: err.code, message: err.message });
        return;
      }
      log(`panel: error interno (${(err as Error).name})`);
      json(res, 500, { ok: false, error: "internal" });
    }
  }

  function handleGet(path: string, res: ServerResponse): void {
    if (path === "") {
      // /<token> sin barra: las rutas relativas del panel necesitan la barra.
      res.writeHead(302, { ...SECURITY_HEADERS, Location: `/${token}/` });
      res.end();
      return;
    }
    const asset = assets().get(path);
    if (asset) {
      send(res, 200, asset.type, asset.body);
      return;
    }
    switch (path) {
      case "/api/deck": {
        const snapshot = backend.readDeck();
        json(res, 200, {
          doc: snapshot.doc satisfies DeckDocument,
          rev: snapshot.rev,
          error: snapshot.error ?? null,
          allowShell: backend.allowShell,
          platform: backend.platform,
          canPickFile: backend.pickFile !== undefined,
          iconSources: backend.obtainIcon ? (backend.iconSources ?? []) : [],
        });
        return;
      }
      case "/api/icons":
        // Figuras ya validadas: el panel arma el SVG con createElementNS, nunca con el texto del archivo.
        json(res, 200, iconsForPanel());
        return;
      case "/api/status":
        json(res, 200, { ...backend.status(), test: { pending: testing !== null, seq: testSeq, last: lastTest } });
        return;
      default:
        if (path.startsWith(ICON_IMAGE_PREFIX)) {
          // Vista previa: solo un hash exacto y una imagen ya validada; nunca otra ruta del disco.
          const hash = path.slice(ICON_IMAGE_PREFIX.length);
          const png = ICON_HASH_RE.test(hash) ? (backend.iconImage?.(hash) ?? null) : null;
          if (png === null) send(res, 404, "text/plain; charset=utf-8", "no existe");
          else send(res, 200, "image/png", png);
          return;
        }
        // Un endpoint de cambios pedido por GET tampoco se atiende.
        forbidden(res);
    }
  }

  async function handlePost(path: string, body: unknown, res: ServerResponse): Promise<void> {
    if (!isRecord(body)) throw new HttpError(400, "bad_request");
    switch (path) {
      case "/api/save": {
        try {
          const saved = await backend.saveDeck(body.doc, body.rev);
          json(res, 200, { ok: true, ...saved });
        } catch (err) {
          if (!(err instanceof SaveError)) throw err;
          json(res, err.code === "conflict" ? 409 : err.code === "write_failed" ? 500 : 400, {
            ok: false,
            error: err.code,
            message: err.message,
          });
        }
        return;
      }
      case "/api/test": {
        const action = testableAction(body.button);
        if (testing) {
          json(res, 409, { ok: false, error: "busy" });
          return;
        }
        const current = { controller: new AbortController(), seq: ++testSeq };
        testing = current;
        if (sendsKeys(action)) {
          // Al tiro: el navegador muestra la cuenta mientras el servidor espera.
          json(res, 202, { ok: true, pending: true, seq: current.seq, delayMs: testDelayMs });
          void runTest(current, action, true);
          return;
        }
        const result = await runTest(current, action, false);
        // Lo que vale undefined no sale en el JSON.
        json(res, 200, { ok: result.ok, error: result.error, step: result.step, total: result.total });
        return;
      }
      case "/api/test/stop": {
        // Con seq, solo detiene esa prueba: un "Cancelar" viejo no corta la siguiente.
        if (testing && (body.seq === undefined || body.seq === testing.seq)) testing.controller.abort();
        json(res, 200, { ok: true });
        return;
      }
      case "/api/pair":
        json(res, 200, { ok: true, ...backend.newPairCode() });
        return;
      case "/api/apagar": {
        // Mismas barreras que todo POST (token, Host, Origin, JSON). Quien
        // tiene el token ya podía mucho más (atajos como Win+R).
        const shutdown = backend.shutdown;
        if (!shutdown) {
          json(res, 200, { ok: false, error: "unsupported" });
          return;
        }
        if (!shuttingDown) {
          shuttingDown = true;
          // Recién con la respuesta entregada (o con el cliente ya ido: "close"
          // llega siempre, "finish" no): el cierre sale del proceso.
          res.once("close", () => setImmediate(shutdown));
        }
        json(res, 200, { ok: true });
        return;
      }
      case "/api/pick-file": {
        if (!backend.pickFile) {
          json(res, 200, { ok: false, error: "unsupported" });
          return;
        }
        if (picking) {
          json(res, 200, { ok: false, error: "busy" });
          return;
        }
        picking = true;
        try {
          json(res, 200, { ok: true, path: await backend.pickFile() });
        } catch {
          json(res, 200, { ok: false, error: "picker_failed" });
        } finally {
          picking = false;
        }
        return;
      }
      case "/api/icon/fetch": {
        const request = iconFetchRequest(body);
        if (request === null) throw new HttpError(400, "bad_request");
        await obtainIcon(res, request);
        return;
      }
      case "/api/icon/upload": {
        const data = body.data;
        if (typeof data !== "string" || data.length === 0 || !BASE64_RE.test(data)) throw new HttpError(400, "bad_request");
        // Se mira el largo antes de decodificar: 4 caracteres son 3 bytes.
        if ((data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0) > MAX_UPLOAD_BYTES) {
          throw new HttpError(413, "too_large");
        }
        await obtainIcon(res, { source: "upload", data: Buffer.from(data, "base64") });
        return;
      }
      default:
        forbidden(res);
    }
  }

  /** Corre una fuente de imagen y responde { ok, hash } o el código del error (nunca rutas ni URLs). */
  async function obtainIcon(res: ServerResponse, request: IconRequest): Promise<void> {
    if (!backend.obtainIcon) {
      json(res, 200, { ok: false, error: "unsupported" });
      return;
    }
    try {
      json(res, 200, { ok: true, hash: await backend.obtainIcon(request) });
    } catch (err) {
      const code = err instanceof IconError ? err.code : "extract_failed";
      if (!(err instanceof IconError)) log(`panel: error al obtener una imagen (${(err as Error).name})`);
      json(res, ICON_ERROR_STATUS[code] ?? 200, { ok: false, error: code });
    }
  }

  /** Ejecuta la prueba (tras la espera si manda teclas). Nunca rechaza. */
  async function runTest(
    current: { controller: AbortController; seq: number },
    action: Action,
    delayed: boolean,
  ): Promise<TestResult> {
    const signal = current.controller.signal;
    let result: TestResult;
    try {
      if (delayed) await sleep(testDelayMs, signal);
      // Detenida o con el panel cerrado justo cuando terminó la espera: no corre.
      if (signal.aborted) throw new ActionError("cancelled", "prueba cancelada");
      await backend.test(action, signal);
      result = { seq: current.seq, ok: true };
    } catch (err) {
      result = resultOf(current.seq, err);
    }
    lastTest = result;
    if (testing === current) testing = null;
    return result;
  }

  return {
    server,
    token,
    listen(listenPort) {
      return new Promise((resolve, reject) => {
        const onError = (err: Error): void => reject(err);
        server.once("error", onError);
        server.listen(listenPort, PANEL_HOST, () => {
          server.off("error", onError);
          resolve(`http://${PANEL_HOST}:${port()}/${token}/`);
        });
      });
    },
    close() {
      testing?.controller.abort();
      server.close();
      server.closeAllConnections();
    },
  };
}

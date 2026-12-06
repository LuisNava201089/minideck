import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { FailureTracker, monotonicNow, tokensEqual } from "./auth.ts";
import { ActionError } from "./actions.ts";
import type { RunContext } from "./actions.ts";
import { isObsName, legacyButtons, pressableButtons, sceneFolders, toPublicProfile, usesMic } from "./buttons.ts";
import type { Action, Button, ImageCheck, Profile, PublicButton } from "./buttons.ts";
import { ICON_HASH_RE } from "./icon-store.ts";
import type { MicState } from "./mic.ts";
import type { ObsState } from "./obs.ts";
import { FRAME_H264, FRAME_JPEG, FRAME_JSON, FrameParser, MAX_PAYLOAD, encodeFrame, encodeJson } from "./framing.ts";
import { isPrivateIPv4, toIPv4 } from "./net.ts";
import type { PairingSession } from "./pairing.ts";
import type { Monitor } from "./platform/screen.ts";
import { inactiveScreen, parseScreenRequest, screenClock, screenErrorCode } from "./screen.ts";
import type { ScreenRequest, ScreenSink } from "./screen.ts";
import type { MetricsSink } from "./metrics.ts";

export const HELLO_TIMEOUT_MS = 3000;
/** Antes de autenticar no hay motivo para aceptar frames grandes. */
export const PRE_AUTH_MAX_PAYLOAD = 4096;
export const MAX_CONNECTIONS = 16;
/** Conexiones que todavía no autenticaron, por IP. */
export const MAX_UNAUTH_PER_IP = 2;
/**
 * Conexiones que todavía no autenticaron, en total. Cuenta cada socket hasta
 * que autentica o se cierra de verdad (también los que ya recibieron un error
 * y están terminando de cerrarse).
 */
export const MAX_UNAUTH_TOTAL = 6;
/**
 * Lo que queda para clientes autenticados. Así autenticadas + sin autenticar
 * nunca pasa de MAX_CONNECTIONS y Node nunca descarta una conexión en silencio.
 */
export const MAX_AUTHED = MAX_CONNECTIONS - MAX_UNAUTH_TOTAL;
/** Una conexión autenticada que no manda ningún frame en este tiempo se cierra. */
export const IDLE_TIMEOUT_MS = 30_000;
/** Keepalive de TCP: detecta al cliente que desapareció sin cerrar. */
export const KEEPALIVE_MS = 10_000;
/** Ventana del límite de pedidos de imágenes, por conexión. */
export const ICON_RATE_WINDOW_MS = 60_000;
/** Pedidos `iconImage` por conexión y ventana (256 botones + reconexiones caben). */
export const ICON_REQUESTS_PER_WINDOW = 300;
/** Bytes de imágenes por conexión y ventana. */
export const ICON_BYTES_PER_WINDOW = 32 * 1024 * 1024;

/** Las imágenes de los botones (IconStore). Sin esto no se manda ningún iconImage. */
export interface IconImageFeed {
  has(hash: string): boolean;
  /** El PNG ya validado, o null. */
  get(hash: string): Buffer | null;
}

/** De dónde sale el estado de OBS (ObsBridge). Sin esto no se manda obsState. */
export interface ObsFeed {
  current(): ObsState;
  /** Devuelve cómo desuscribirse. */
  subscribe(listener: (state: ObsState) => void): () => void;
}

/** De dónde sale el estado del micrófono (MicMonitor). Sin esto no se manda micState. */
export interface MicFeed {
  current(): MicState;
  /** Devuelve cómo desuscribirse. */
  subscribe(listener: (state: MicState) => void): () => void;
}

/**
 * El espejo de pantalla (ScreenHub). Sin esto, todo `screen` responde
 * `screen_disabled`.
 */
export interface ScreenFeed {
  list(refresh: boolean): Promise<Monitor[]>;
  /** Siempre responde con un sink.state(). */
  subscribe(sink: ScreenSink, request: ScreenRequest): void;
  /** Idempotente. Si era el último de ese monitor, mata la captura. */
  unsubscribe(sink: ScreenSink): void;
  /** El cliente perdió el hilo del H.264: no recibe nada hasta el próximo keyframe. */
  resync(sink: ScreenSink): void;
  /** Mata todas las capturas. Idempotente. */
  stop(): void;
}

/** Métricas del PC (MetricsHub). Sin esto, metrics_subscribe responde metrics_disabled. */
export interface MetricsFeed {
  /** Idempotente: el mismo sink dos veces cuenta una. */
  subscribe(sink: MetricsSink): void;
  /** Idempotente. Si era el último, deja de medir. */
  unsubscribe(sink: MetricsSink): void;
  /** Deja de medir y suelta a todos. Idempotente. */
  stop(): void;
}

/** Un mensaje de métricas no se encola si el socket ya tiene tanto sin escribir. */
export const METRICS_BACKLOG_MAX = 64 * 1024;

export interface DeckServerOptions {
  token: string;
  host: string;
  /** Atajo para un solo perfil "General"; se ignora si viene `profiles`. */
  buttons?: Button[];
  profiles?: Profile[];
  runAction: (action: Action, context: RunContext) => Promise<void>;
  helloTimeoutMs?: number;
  idleTimeoutMs?: number;
  tracker?: FailureTracker;
  /** Nunca recibe el token ni el contenido de los mensajes. */
  log?: (line: string) => void;
  /** Modo emparejamiento (npm run pair). Sin esto, todo `pair` falla con pairing_off. */
  pairing?: PairingSession;
  /** De dónde sale la dirección remota. Solo las pruebas lo cambian. */
  remoteAddressOf?: (socket: Socket) => string | undefined;
  /** Estado de OBS: se manda tras el welcome y en cada cambio. */
  obs?: ObsFeed;
  /** Estado del micrófono: se manda tras el welcome y en cada cambio. */
  mic?: MicFeed;
  /** Espejo de pantalla. El servidor lo detiene al cerrarse. */
  screen?: ScreenFeed;
  /** Métricas del PC. El servidor lo detiene al cerrarse. */
  metrics?: MetricsFeed;
  /**
   * Candado de "una multi a la vez". Se comparte con el botón Probar del
   * panel: dos multis mezclarían sus teclas aunque una venga del PC.
   */
  multiLock?: MultiLock;
  /** Imágenes de los botones: el welcome manda su hash y el cliente las pide por hash. */
  iconImages?: IconImageFeed;
}

/** Hay una multi corriendo (en todo el proceso). */
export interface MultiLock {
  running: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidHello(msg: Record<string, unknown>): msg is { token: string } {
  const { token, client, version } = msg;
  return (
    msg.type === "hello" &&
    typeof token === "string" &&
    typeof client === "string" &&
    client.length <= 64 &&
    typeof version === "string"
  );
}

/** Forma de un `pair`. El código se evalúa aparte, como intento de emparejamiento. */
function isValidPair(msg: Record<string, unknown>): boolean {
  const { client, version } = msg;
  return typeof client === "string" && client.length <= 64 && typeof version === "string";
}

/** Una conexión viva, vista desde los cupos globales. */
interface Conn {
  /** Ya se le mandó un error y está terminando de cerrarse. */
  closing: boolean;
  /** Momento del último frame completo (solo importa en las autenticadas). */
  lastFrameAt: number;
  /** Corta ya, sin responder, y devuelve todos sus cupos. */
  kill(): void;
  /**
   * La conexión está muerta aunque su "close" todavía no llegó: el socket ya
   * está destruido (Node emite "close" una o más vueltas del bucle después) o
   * el servidor ya leyó el FIN del cliente (readableEnded). Con readableEnded
   * ya se entregaron todos los "data" previos al FIN: lo que el cliente mandó
   * antes de cerrar (por ejemplo un hello) ya se procesó.
   */
  gone(): boolean;
  /**
   * Saca una conexión muerta (gone) de los cupos, en silencio. Si el socket
   * todavía tiene bytes por mandar (un welcome, un error), no los corta: los
   * deja salir y lo destruye a más tardar en REAP_FLUSH_MS.
   */
  reap(): void;
  /** Manda un mensaje si la conexión sigue viva (para avisos como obsState). */
  notify(message: unknown): void;
}

/** Cuánto se espera, como mucho, a que salga lo pendiente de una conexión cosechada. */
export const REAP_FLUSH_MS = 1000;

export interface DeckStats {
  /** Conexiones vivas que no autenticaron. */
  unauth: number;
  /** Conexiones vivas autenticadas. */
  authed: number;
}

/**
 * Los contadores internos tal cual, sin filtrar las conexiones muertas.
 * Expone IPs de clientes: nunca loguearlo ni mandarlo por la red.
 */
export interface DeckCounters {
  pending: number;
  authed: number;
  unauthByIp: Record<string, number>;
}

interface Introspection {
  stats(): DeckStats;
  counters(): DeckCounters;
  replace(profiles: Profile[]): number;
}

const introspectionByServer = new WeakMap<Server, Introspection>();

function introspect(server: Server, caller: string): Introspection {
  const found = introspectionByServer.get(server);
  if (!found) throw new Error(`${caller}: no es un servidor de MiniDeck`);
  return found;
}

/**
 * Cuántas conexiones tiene el servidor de cada clase. Para diagnóstico y
 * pruebas. No cuenta las conexiones muertas (mismo criterio que reapDead:
 * Conn.gone).
 */
export function deckStats(server: Server): DeckStats {
  return introspect(server, "deckStats").stats();
}

/**
 * Los contadores internos crudos, como copias: modificarlos no toca el
 * servidor. Solo para pruebas. Expone IPs de clientes: nunca loguearlo.
 */
export function deckCounters(server: Server): DeckCounters {
  return introspect(server, "deckCounters").counters();
}

/**
 * Cambia los botones en caliente (panel de configuración) y manda un welcome
 * nuevo a cada cliente autenticado, sin desconectarlo. Lo que ya estaba en
 * curso (una multi, una pulsación en cola) termina con la acción vieja.
 * Devuelve a cuántos clientes se avisó.
 */
export function replaceDeckProfiles(server: Server, profiles: Profile[]): number {
  return introspect(server, "replaceDeckProfiles").replace(profiles);
}

/** Lo que se deriva de los perfiles. Se reemplaza entero, de una vez. */
interface DeckView {
  buttons: Map<string, Button>;
  publicButtons: ReturnType<typeof legacyButtons>;
  publicProfiles: ReturnType<typeof toPublicProfile>[];
  /** Carpetas obs-scenes: se presionan con { press, id, scene }. */
  sceneFolderIds: Set<string>;
  /** micState solo va si algún botón usa el micrófono. */
  micInUse: boolean;
  /** Las imágenes que el welcome anunció: las únicas que se pueden pedir. */
  iconHashes: Set<string>;
}

function deckView(profiles: Profile[], hasImage?: ImageCheck): DeckView {
  const items = profiles.flatMap((profile) => profile.buttons);
  const publicProfiles = profiles.map((profile) => toPublicProfile(profile, hasImage));
  const iconHashes = new Set<string>();
  const collect = (buttons: PublicButton[]): void => {
    for (const button of buttons) {
      if (button.iconImage !== undefined) iconHashes.add(button.iconImage);
      if (button.buttons) collect(button.buttons);
    }
  };
  for (const profile of publicProfiles) collect(profile.buttons);
  return {
    buttons: new Map(pressableButtons(items).map((button) => [button.id, button])),
    publicButtons: legacyButtons(profiles),
    publicProfiles,
    sceneFolderIds: new Set(sceneFolders(items).map((folder) => folder.id)),
    micInUse: usesMic(items),
    iconHashes,
  };
}

export function createDeckServer(options: DeckServerOptions): Server {
  const tracker = options.tracker ?? new FailureTracker();
  const helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const remoteAddressOf = options.remoteAddressOf ?? ((socket: Socket) => socket.remoteAddress);
  const hasImage: ImageCheck | undefined = options.iconImages ? (hash) => options.iconImages!.has(hash) : undefined;
  let view = deckView(options.profiles ?? [{ id: "general", name: "General", buttons: options.buttons ?? [] }], hasImage);
  /** OBS y micrófono van fuera de la cola de la conexión: si tardan, no frenan los atajos. */
  const isOffQueue = (action: Action): boolean => action.type === "obs" || action.type === "mic";
  /** Solo una multi a la vez en todo el proceso: dos mezclarían sus teclas. */
  const multiLock: MultiLock = options.multiLock ?? { running: false };
  /** El welcome y los estados que lo siguen, con los botones vigentes. */
  const greeting = (): unknown[] => {
    const messages: unknown[] = [
      { type: "welcome", host: options.host, buttons: view.publicButtons, profiles: view.publicProfiles },
    ];
    if (options.obs) messages.push({ type: "obsState", ...options.obs.current() });
    if (options.mic && view.micInUse) messages.push({ type: "micState", ...options.mic.current() });
    return messages;
  };
  /** Cuántas conexiones sin autenticar tiene abiertas cada IP. */
  const unauthByIp = new Map<string, number>();
  /** Sin autenticar, de la más vieja a la más nueva. */
  const pending = new Set<Conn>();
  /** Autenticadas, de la más vieja a la más nueva. */
  const authedConns = new Set<Conn>();

  const server = createServer((socket) => handleConnection(socket));
  // Uno más que el tope real: con los 16 lugares ocupados, Node tiene que
  // entregar igual la conexión nueva para que aquí se desaloje a otra. Ese
  // lugar extra solo se usa dentro de handleConnection, que desaloja antes de
  // devolver el control; si Node cortara en 16, descartaría a la nueva en
  // silencio y el desalojo nunca llegaría a correr.
  server.maxConnections = MAX_CONNECTIONS + 1;
  /** A todas las autenticadas vivas. */
  const broadcast = (message: unknown): void => {
    for (const conn of authedConns) if (!conn.closing && !conn.gone()) conn.notify(message);
  };
  if (options.screen) {
    // "close" recién llega cuando se va el último cliente, y con un cliente
    // colgado puede no llegar nunca. La captura se corta al PEDIR el cierre:
    // así ningún ffmpeg sobrevive al servidor.
    const screen = options.screen;
    const close = server.close.bind(server);
    server.close = (callback?: (err?: Error) => void) => {
      screen.stop();
      return close(callback);
    };
    server.on("close", () => screen.stop());
  }
  if (options.metrics) {
    // Igual que la pantalla: el proceso de nvidia-smi se corta al PEDIR el cierre.
    const metrics = options.metrics;
    const close = server.close.bind(server);
    server.close = (callback?: (err?: Error) => void) => {
      metrics.stop();
      return close(callback);
    };
    server.on("close", () => metrics.stop());
  }
  if (options.mic) {
    const unsubscribe = options.mic.subscribe((state) => {
      if (view.micInUse) broadcast({ type: "micState", ...state });
    });
    server.on("close", unsubscribe);
  }
  if (options.obs) {
    // Cada cambio va a todas las autenticadas. Una que se esté reconectando
    // recibe el estado completo tras su welcome: nunca se pierde un cambio.
    const unsubscribe = options.obs.subscribe((state) => {
      broadcast({ type: "obsState", ...state });
    });
    server.on("close", unsubscribe);
  }
  const alive = (conns: Set<Conn>): number => {
    let count = 0;
    for (const conn of conns) if (!conn.gone()) count++;
    return count;
  };
  introspectionByServer.set(server, {
    stats: () => ({ unauth: alive(pending), authed: alive(authedConns) }),
    counters: () => ({
      pending: pending.size,
      authed: authedConns.size,
      unauthByIp: Object.fromEntries(unauthByIp),
    }),
    replace: (profiles) => {
      // Síncrono: ningún frame se evalúa con la mitad vieja y la mitad nueva.
      view = deckView(profiles, hasImage);
      let notified = 0;
      for (const conn of authedConns) {
        if (conn.closing || conn.gone()) continue;
        for (const message of greeting()) conn.notify(message);
        notified++;
      }
      return notified;
    },
  });
  return server;

  /**
   * Devuelve los cupos de las conexiones muertas (Conn.gone: destruidas o con
   * el FIN del cliente ya leído) cuyo "close" todavía no llegó. Sin esto, en
   * esa ventana ocuparían lugar y un desalojo podría llevarse a una conexión
   * viva en vez de a la muerta. Silencioso: no es un desalojo. El "close"
   * tardío después no descuenta nada (todo es idempotente).
   */
  function reapDead(): void {
    for (const conn of [...pending, ...authedConns]) if (conn.gone()) conn.reap();
  }

  /**
   * A quién se desaloja cuando el cupo está lleno: primero una que ya se
   * estaba cerrando; si no, la que da `fallback`.
   */
  function pickVictim(conns: Set<Conn>, fallback: (conns: Set<Conn>) => Conn): Conn {
    for (const conn of conns) if (conn.closing) return conn;
    return fallback(conns);
  }

  function oldest(conns: Set<Conn>): Conn {
    return conns.values().next().value as Conn;
  }

  /** La que lleva más tiempo sin mandar un frame; si empatan, la más vieja. */
  function mostIdle(conns: Set<Conn>): Conn {
    let found = oldest(conns);
    for (const conn of conns) if (conn.lastFrameAt < found.lastFrameAt) found = conn;
    return found;
  }

  function handleConnection(socket: Socket): void {
    // Sin esto, un reset del cliente tumbaría el proceso.
    socket.on("error", () => {});
    // Antes de mirar cualquier cupo (por IP o global).
    reapDead();

    const remote = toIPv4(remoteAddressOf(socket));
    if (remote === null || !isPrivateIPv4(remote)) {
      log("conexión rechazada: IP no privada");
      socket.destroy();
      return;
    }
    const ip: string = remote;
    if (tracker.isBlocked(ip)) {
      log(`conexión rechazada: ${ip} está bloqueada temporalmente`);
      socket.destroy();
      return;
    }
    const unauth = unauthByIp.get(ip) ?? 0;
    if (unauth >= MAX_UNAUTH_PER_IP) {
      // No es un intento de login: no cuenta como fallo.
      log(`conexión rechazada: ${ip} ya tiene ${MAX_UNAUTH_PER_IP} conexiones sin autenticar`);
      socket.destroy();
      return;
    }
    // Cupo global lleno: sale la más vieja, no la nueva. Si se rechazara a la
    // nueva, 3 IPs con conexiones mudas dejarían afuera a todos gratis.
    while (pending.size >= MAX_UNAUTH_TOTAL) {
      log("cupo de conexiones sin autenticar lleno: se desaloja la más vieja");
      pickVictim(pending, oldest).kill();
    }
    unauthByIp.set(ip, unauth + 1);

    socket.setNoDelay(true);
    socket.setKeepAlive(true, KEEPALIVE_MS);
    const parser = new FrameParser(PRE_AUTH_MAX_PAYLOAD);
    let authed = false;
    let closed = false;
    let holdsSlot = true;
    let gotBytes = false;
    /** Solo se permite un `pair` por conexión. */
    let pairTried = false;
    let idleTimer: NodeJS.Timeout | undefined;
    // Las pulsaciones se atienden en orden, una a la vez por conexión.
    let queue: Promise<void> = Promise.resolve();
    /** Se aborta al morir la conexión: una multi no sigue sin nadie mirando. */
    const gone = new AbortController();
    /** Límite de pedidos de imágenes: ventana fija por conexión. */
    const iconRate = { windowStart: monotonicNow(), requests: 0, bytes: 0 };

    /**
     * Devuelve el cupo de "sin autenticar". Se llama desde todas las salidas
     * (autenticó, se rechazó, se cortó, cerró el cliente) y solo la primera
     * descuenta: el contador no puede fugarse ni bajar dos veces.
     */
    const releaseSlot = (): void => {
      if (!holdsSlot) return;
      holdsSlot = false;
      const left = (unauthByIp.get(ip) ?? 1) - 1;
      if (left > 0) unauthByIp.set(ip, left);
      else unauthByIp.delete(ip);
    };

    /**
     * Todas las salidas de la conexión pasan por aquí (rechazo, desalojo,
     * cosecha, cierre): se cortan los timers y se deja de mirar la pantalla.
     */
    const stopTimers = (): void => {
      options.screen?.unsubscribe(screenSink);
      options.metrics?.unsubscribe(metricsSink);
      gone.abort();
      clearTimeout(helloTimer);
      clearTimeout(idleTimer);
    };

    /** Saca la conexión de los cupos globales. */
    const forget = (): void => {
      pending.delete(conn);
      authedConns.delete(conn);
    };

    const send = (message: unknown): void => {
      if (!closed && !socket.destroyed) socket.write(encodeJson(message));
    };

    /** Manda un error y corta. */
    const reject = (error: string, countsAsFailure: boolean, detail?: string): void => {
      if (closed) return;
      if (countsAsFailure) tracker.recordFailure(ip);
      stopTimers();
      socket.end(encodeJson(detail === undefined ? { type: "error", error } : { type: "error", error, detail }));
      closed = true;
      // Sigue ocupando su cupo global hasta que el socket se cierre de verdad.
      conn.closing = true;
      // El cupo se devuelve ya, sin esperar el evento "close": el cliente
      // puede reconectar antes de que el cierre termine de este lado.
      releaseSlot();
      // Por si el cliente no cierra su lado.
      setTimeout(() => socket.destroy(), 1000).unref();
    };

    /** Corta sin responder nada (IP bloqueada o desalojo). */
    const drop = (): void => {
      closed = true;
      stopTimers();
      releaseSlot();
      forget();
      socket.destroy();
    };

    /** Devuelve los cupos ya; el socket se destruye sin cortar lo que falta mandar. */
    const reap = (): void => {
      closed = true;
      stopTimers();
      releaseSlot();
      forget();
      if (socket.destroyed) return;
      if (socket.writableLength === 0) {
        socket.destroy();
        return;
      }
      socket.end();
      setTimeout(() => socket.destroy(), REAP_FLUSH_MS).unref();
    };

    /** Hay un JPEG de esta conexión que todavía no salió hacia el sistema. */
    let frameInFlight = false;
    /**
     * Lo que recibe esta conexión del espejo. Control de flujo: como mucho un
     * JPEG en espera por conexión. Mientras ese no salga (o haya cualquier otra
     * cosa pendiente en el socket), los que llegan se descartan: un cliente
     * lento ve menos fps, nunca imágenes viejas ni memoria que crece.
     *
     * El H.264 no admite descartar un cuadro suelto: aquí se manda todo lo que
     * llega, y el hub deja de mandar (hasta el próximo keyframe) cuando
     * backlog() pasa de su tope. Así lo pendiente tampoco crece sin límite.
     */
    const metricsSink: MetricsSink = {
      send: (message) => {
        if (closed || socket.destroyed || socket.writableLength > METRICS_BACKLOG_MAX) return;
        send(message);
      },
    };
    const screenSink: ScreenSink = {
      frame(jpeg) {
        if (closed || socket.destroyed || frameInFlight || socket.writableLength > 0) return;
        frameInFlight = true;
        socket.write(encodeFrame(FRAME_JPEG, jpeg), () => {
          frameInFlight = false;
        });
      },
      video(payload) {
        if (closed || socket.destroyed) return;
        socket.write(encodeFrame(FRAME_H264, payload));
      },
      // Una conexión muerta no acepta nada: que el hub no le mande.
      backlog: () => (closed || socket.destroyed ? Number.POSITIVE_INFINITY : socket.writableLength),
      state: (state) => send({ type: "screenState", ...state }),
    };

    const conn: Conn = {
      closing: false,
      lastFrameAt: 0,
      kill: drop,
      gone: () => socket.destroyed || socket.readableEnded,
      reap,
      notify: (message) => send(message),
    };
    pending.add(conn);

    const helloTimer = setTimeout(() => {
      if (authed) return;
      log(`${ip}: sin hello a tiempo, se corta`);
      // Una conexión muda no es un intento de login. Si mandó algo y no
      // llegó a completar el hello, sí: es un hello mal formado.
      reject("hello_timeout", gotBytes);
    }, helloTimeoutMs);

    const onIdle = (): void => {
      if (closed) return;
      log(`${ip}: conexión inactiva, se corta`);
      reject("idle_timeout", false);
    };

    // El FIN llega antes que el "close": la multi se corta ya, y la pantalla
    // también (nadie la está mirando).
    socket.on("end", () => {
      gone.abort();
      options.screen?.unsubscribe(screenSink);
      options.metrics?.unsubscribe(metricsSink);
    });

    socket.on("close", () => {
      closed = true;
      stopTimers();
      releaseSlot();
      forget();
    });

    socket.on("data", (chunk: Buffer) => {
      if (closed) return;
      gotBytes = true;
      parser.push(chunk);
      // De a un frame: cada uno se evalúa con el estado vigente en ese
      // momento (autenticado o no, tope de tamaño, IP bloqueada o no).
      for (;;) {
        if (closed) return;
        if (!authed && tracker.isBlocked(ip)) {
          // El bloqueo se consulta al evaluar, no solo al conectar: una
          // conexión abierta antes del bloqueo tampoco puede probar tokens.
          log(`${ip}: bloqueada temporalmente, se corta`);
          drop();
          return;
        }
        let frame;
        try {
          frame = parser.next();
        } catch {
          log(`${ip}: frame inválido, se corta`);
          reject("bad_frame", !authed);
          return;
        }
        if (frame === null) return;
        handleFrame(frame.type, frame.payload);
      }
    });

    function handleFrame(type: number, payload: Buffer): void {
      let msg: unknown = null;
      if (type === FRAME_JSON) {
        try {
          msg = JSON.parse(payload.toString("utf8"));
        } catch {
          msg = null;
        }
      }

      if (!authed) {
        if (isRecord(msg) && msg.type === "pair") {
          handlePair(msg);
          return;
        }
        // Mismo error para hello mal formado y token malo: no se da pistas.
        if (!isRecord(msg) || !isValidHello(msg) || !tokensEqual(msg.token, options.token)) {
          log(`${ip}: autenticación fallida`);
          reject("auth_failed", true);
          return;
        }
        authed = true;
        clearTimeout(helloTimer);
        releaseSlot();
        pending.delete(conn);
        // Solo un login correcto puede desalojar a una autenticada.
        reapDead();
        while (authedConns.size >= MAX_AUTHED) {
          log("cupo de conexiones autenticadas lleno: se desaloja la más inactiva");
          pickVictim(authedConns, mostIdle).kill();
        }
        conn.lastFrameAt = monotonicNow();
        authedConns.add(conn);
        idleTimer = setTimeout(onIdle, idleTimeoutMs);
        tracker.recordSuccess(ip);
        parser.setMaxPayload(MAX_PAYLOAD);
        log(`${ip}: cliente autenticado`);
        for (const message of greeting()) send(message);
        return;
      }

      // Cualquier frame completo cuenta como actividad.
      conn.lastFrameAt = monotonicNow();
      idleTimer?.refresh();

      if (!isRecord(msg) || typeof msg.type !== "string") {
        send({ type: "error", error: "bad_message" });
        return;
      }

      switch (msg.type) {
        case "ping":
          // `t`: el mismo reloj de los frames de vídeo, para que el cliente estime la latencia.
          send({ type: "pong", t: screenClock() });
          return;
        case "press":
          handlePress(msg.id, msg.scene);
          return;
        case "screen":
          handleScreen(msg);
          return;
        case "metrics_subscribe":
        case "metrics_unsubscribe":
          if (!options.metrics) send({ type: "error", error: "metrics_disabled" });
          else if (msg.type === "metrics_subscribe") options.metrics.subscribe(metricsSink);
          else options.metrics.unsubscribe(metricsSink);
          return;
        case "iconImage":
          handleIconImage(msg.hash);
          return;
        default:
          send({ type: "error", error: "unknown_type" });
      }
    }

    /**
     * Una imagen por hash (solo autenticados: antes de autenticar todo lo que
     * no es hello o pair corta la conexión). Solo las que anunció el welcome
     * vigente: no se puede sondear la carpeta. Un hash mal formado no se repite
     * en la respuesta (y no lee nada). Todo pedido con un hash bien formado
     * cuenta para el límite, también los que dan not_found.
     */
    function handleIconImage(hash: unknown): void {
      if (typeof hash !== "string" || !ICON_HASH_RE.test(hash)) {
        send({ type: "iconImage", hash: null, error: "bad_request" });
        return;
      }
      const now = monotonicNow();
      if (now - iconRate.windowStart >= ICON_RATE_WINDOW_MS) {
        iconRate.windowStart = now;
        iconRate.requests = 0;
        iconRate.bytes = 0;
      }
      if (iconRate.requests >= ICON_REQUESTS_PER_WINDOW) {
        send({ type: "iconImage", hash, error: "rate_limited" });
        return;
      }
      iconRate.requests++;
      const png = view.iconHashes.has(hash) ? options.iconImages?.get(hash) ?? null : null;
      if (png === null) {
        send({ type: "iconImage", hash, error: "not_found" });
        return;
      }
      if (iconRate.bytes + png.length > ICON_BYTES_PER_WINDOW) {
        send({ type: "iconImage", hash, error: "rate_limited" });
        return;
      }
      iconRate.bytes += png.length;
      send({ type: "iconImage", hash, png: png.toString("base64") });
    }

    /**
     * Emparejamiento: un código correcto devuelve el token y la conexión sigue
     * sin autenticar (mismos topes y timer), esperando el `hello`. Cualquier
     * otro resultado es un login fallido.
     */
    function handlePair(msg: Record<string, unknown>): void {
      if (pairTried || !isValidPair(msg)) {
        log(`${ip}: emparejamiento fallido`);
        reject("auth_failed", true);
        return;
      }
      pairTried = true;
      // Síncrono: entre evaluar el código y responder no corre nada más, así
      // que no puede vencer ni consumirlo otro cliente en el medio.
      const outcome = options.pairing ? options.pairing.tryConsume(msg.code) : "off";
      if (outcome === "off") {
        log(`${ip}: emparejamiento fallido (no está en modo emparejamiento)`);
        reject("auth_failed", true, "pairing_off");
        return;
      }
      if (outcome === "invalid") {
        log(`${ip}: emparejamiento fallido`);
        reject("auth_failed", true);
        return;
      }
      log(`${ip}: emparejamiento correcto`);
      send({ type: "paired", token: options.token, host: options.host });
    }

    /**
     * Espejo de pantalla. `list` responde `screenList`; `start` y `stop`
     * responden `screenState`; `resync` no responde. Las imágenes solo van a
     * quien mandó `start`.
     */
    function handleScreen(msg: Record<string, unknown>): void {
      const screen = options.screen;
      if (!screen) {
        if (msg.action === "list") send({ type: "screenList", monitors: [], error: "screen_disabled" });
        else send({ type: "screenState", ...inactiveScreen("screen_disabled") });
        return;
      }
      switch (msg.action) {
        case "list":
          // Solo `refresh: true` vuelve a sondear; sin él sale la lista recordada.
          screen.list(msg.refresh === true).then(
            (monitors) => send({ type: "screenList", monitors }),
            (err: unknown) => {
              const error = screenErrorCode(err);
              log(`${ip}: no se pudo listar los monitores (${error})`);
              send({ type: "screenList", monitors: [], error });
            },
          );
          return;
        case "start": {
          const request = parseScreenRequest(msg);
          if (!request) {
            send({ type: "screenState", ...inactiveScreen("bad_request") });
            return;
          }
          // Una conexión que ya se está yendo no arranca nada.
          if (conn.gone()) return;
          screen.subscribe(screenSink, request);
          return;
        }
        case "resync":
          screen.resync(screenSink);
          return;
        case "stop":
          screen.unsubscribe(screenSink);
          send({ type: "screenState", ...inactiveScreen() });
          return;
        default:
          send({ type: "screenState", ...inactiveScreen("bad_request") });
      }
    }

    function handlePress(rawId: unknown, rawScene: unknown): void {
      // El id solo se usa como clave del mapa: nunca llega a un comando.
      if (typeof rawId !== "string" || rawId.length > 64) {
        send({ type: "result", id: null, ok: false, error: "bad_request" });
        return;
      }
      const id = rawId;
      if (rawScene !== undefined) {
        pressScene(id, rawScene);
        return;
      }
      const button = view.buttons.get(id);
      if (!button) {
        send({ type: "result", id, ok: false, error: "unknown_button" });
        return;
      }
      if (isOffQueue(button.action)) {
        void execute(button.id, button.action, {});
        return;
      }
      if (button.action.type !== "multi") {
        queue = queue.then(() => execute(button.id, button.action, {}));
        return;
      }
      // La multi corre fuera de la cola: los demás botones no esperan por ella.
      if (multiLock.running) {
        send({ type: "result", id, ok: false, error: "busy" });
        return;
      }
      multiLock.running = true;
      void execute(button.id, button.action, {
        signal: gone.signal,
        onProgress: (progress) => send({ type: "progress", id, ...progress }),
      }).finally(() => {
        multiLock.running = false;
      });
    }

    /** Una escena de una carpeta obs-scenes. El nombre se valida antes de compararlo. */
    function pressScene(id: string, rawScene: unknown): void {
      if (!view.sceneFolderIds.has(id)) {
        send({ type: "result", id, ok: false, error: view.buttons.has(id) ? "bad_request" : "unknown_button" });
        return;
      }
      if (!isObsName(rawScene)) {
        send({ type: "result", id, ok: false, error: "bad_request" });
        return;
      }
      void execute(id, { type: "obs", op: "scene", name: rawScene }, {}, { scene: rawScene });
    }

    /** Ejecuta un botón y responde. Nunca rechaza. */
    async function execute(
      id: string,
      action: Action,
      context: RunContext,
      echo: Record<string, unknown> = {},
    ): Promise<void> {
      try {
        await options.runAction(action, {
          ...context,
          // Solo id e IP: la ruta que se abre puede llevar el nombre de usuario.
          onElevate: () => log(`botón "${id}": pide elevación (admin), cliente ${ip}`),
        });
        send({ type: "result", id, ...echo, ok: true });
      } catch (err) {
        const failure = err instanceof ActionError ? err : null;
        const code = failure?.code ?? "action_failed";
        // Sin el nombre de la escena ni del input: solo id y código.
        log(`botón "${id}" falló: ${code}`);
        const at = failure?.step === undefined ? {} : { step: failure.step, total: failure.total };
        send({ type: "result", id, ...echo, ok: false, error: code, ...at });
      }
    }
  }
}

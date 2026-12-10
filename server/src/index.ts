import { existsSync, lstatSync } from "node:fs";
import type { AddressInfo, Server } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { ActionError, runAction } from "./actions.ts";
import type { MicRunner, RunContext, SpawnFn } from "./actions.ts";
import type { FailureTracker } from "./auth.ts";
import {
  BUTTONS_FILE,
  iconImageHashes,
  loadButtons,
  missingIconImageIds,
  obsInputs,
  pressableButtons,
  usesMic,
  usesObs,
} from "./buttons.ts";
import type { Action, Profile } from "./buttons.ts";
import { CONFIG_FILE, DEFAULT_PORT, MIGRATION_PENDING, loadOrCreateConfig } from "./config.ts";
import { ICON_IMAGES_DIR, LOGS_DIR, PANEL_URL_FILE, PID_FILE, migrationPending } from "./data-files.ts";
import { EXIT_ALREADY_RUNNING, defaultProbeDeps, runModeOf, runningInstance, runningMessage } from "./instance.ts";
import type { RunMode } from "./instance.ts";
import { createFileLogger } from "./logger.ts";
import type { FileLogger } from "./logger.ts";
import { removePanelUrl, removePidFile, writePanelUrl, writePidFile } from "./runtime-files.ts";
import { fetchFavicon } from "./favicon.ts";
import type { FaviconFetcher } from "./favicon.ts";
import { createIconSources } from "./icon-sources.ts";
import { createIconStore } from "./icon-store.ts";
import { dataDirState, eraseDataFiles } from "./erase-data.ts";
import type { EraseFs } from "./erase-data.ts";
import { EXIT_MIGRATE_ERROR, EXIT_SOURCE_RUNNING, MIGRATE_FLAG, migrate, migrateIfStopped } from "./migrate.ts";
import type { MigrateFs, MigrateResult } from "./migrate.ts";
import { createInterface } from "node:readline";
import { MetricsHub } from "./metrics.ts";
import { MicMonitor } from "./mic.ts";
import type { MicState } from "./mic.ts";
import { isPrivateIPv4 } from "./net.ts";
import { OBS_FILE, ObsBridge, loadObsConfig } from "./obs.ts";
import type { ObsBridgeOptions, ObsConfig } from "./obs.ts";
import { PAIR_CODE_TTL_MS, PAIR_MAX_FAILURES, PairingSession } from "./pairing.ts";
import type { PairEnd } from "./pairing.ts";
import { canonicalPath } from "./platform/data-dir.ts";
import { currentPlatform } from "./platform/index.ts";
import type { Platform } from "./platform/index.ts";
import { createPanelServer, sendsKeys } from "./panel/http.ts";
import type { PanelServer } from "./panel/http.ts";
import { DeckStore } from "./panel/store.ts";
import { errorCode, safeMessage } from "./errors.ts";
import { iconSet } from "./icons.ts";
import { ScreenHub } from "./screen.ts";
import { createDeckServer, deckStats, replaceDeckProfiles } from "./server.ts";
import type { MicFeed, MultiLock } from "./server.ts";

function lanAddresses(): string[] {
  const found: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === "IPv4" && !item.internal && isPrivateIPv4(item.address)) {
        found.push(item.address);
      }
    }
  }
  return found;
}

export interface StartOptions {
  /**
   * Carpeta de datos: config.local.json, buttons.local.json, obs.local.json,
   * respaldos *.bak.json y temporales del panel.
   */
  dir: string;
  /** Carpeta del programa, de donde sale buttons.example.json. Default: `dir` (modo repo). */
  appDir?: string;
  platform: Platform;
  print?: (line: string) => void;
  printError?: (line: string) => void;
  /** Reemplaza el puerto de la config (las pruebas usan 0 = efímero). */
  port?: number;
  /** Interfaz donde escuchar. Default: todas las IPv4. */
  listenHost?: string;
  /** Nombre que se manda al cliente en el welcome. Default: el del equipo. */
  hostName?: string;
  exit?: (code: number) => void;
  /** Modo emparejamiento (npm run pair): muestra un código de 6 dígitos. */
  pair?: boolean;
  /**
   * De dónde se lee Enter para generar otro código (solo si es TTY). Con
   * `bandeja`, su fin o cierre detiene MiniDeck (lo que llegue se descarta).
   */
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean };
  /** Opciones del emparejamiento (las pruebas cambian el reloj y el generador). */
  pairing?: ConstructorParameters<typeof PairingSession>[0];
  /** Ajustes del puente con OBS (las pruebas acortan los plazos). */
  obs?: Partial<Omit<ObsBridgeOptions, "config" | "inputs" | "log">>;
  /** npm run panel: abre el navegador en el panel al arrancar. */
  openPanel?: boolean;
  /** Reemplaza el puerto del panel (las pruebas usan 0 = efímero). */
  panelPort?: number;
  /** Cómo se abre el navegador. Default: el programa asociado del sistema. */
  openBrowser?: (url: string) => Promise<void>;
  /** Cómo se lanzan los procesos de las acciones. Solo por código (pruebas): nunca desde config ni panel. */
  spawn?: SpawnFn;
  /** Contador de fallos por IP del deck. Solo por código (pruebas): nunca desde config ni panel. */
  tracker?: FailureTracker;
  /** Espera de Probar antes de mandar teclas. Solo por código (pruebas): nunca desde config ni panel. */
  testDelayMs?: number;
  /** Descargador de favicons ("Obtener ícono"). Solo por código (pruebas): nunca desde config ni panel. */
  fetchFavicon?: FaviconFetcher;
  /**
   * Arrancado por la tarea programada (--autostart): sin consola a la vista.
   * Ni el token del primer arranque ni la URL del panel se imprimen; se
   * empareja y se abre el panel con npm run abrir-panel.
   */
  autostart?: boolean;
  /**
   * Lanzado por la bandeja del instalador (--bandeja): sin consola, como
   * autostart, pero los avisos apuntan al ícono de la bandeja (nunca a npm) y
   * cerrar `stdin` es el mismo cierre ordenado que /api/apagar.
   */
  bandeja?: boolean;
  /**
   * Escribe el archivo de PID y el de la URL del panel en la carpeta de datos
   * (una sola instancia, abrir-panel, autostart:stop). Los borra al cerrar.
   * Lo pone main(); las pruebas de start() suelto no lo usan.
   */
  runtimeFiles?: boolean;
  /** Avisa de un valor que nunca debe llegar al log (tokens, códigos). */
  secret?: (value: string) => void;
  /**
   * Cierre ordenado pedido por el panel (POST /api/apagar, npm run
   * autostart:stop). Sin esto la ruta responde "unsupported". run() lo pone.
   */
  onShutdown?: () => void;
}

/** El panel de un servidor arrancado con start(). Para pruebas y para run(). */
export interface PanelHandle {
  panel: PanelServer;
  /** Resuelve con la URL cuando escucha; null si no se pudo abrir. */
  ready: Promise<string | null>;
}

const panels = new WeakMap<Server, PanelHandle>();

/** El panel del servidor, o undefined si está apagado ("panel": false). */
export function panelOf(server: Server): PanelHandle | undefined {
  return panels.get(server);
}

/**
 * El micrófono se crea recién cuando hace falta: al arrancar si hay botones
 * mic, o cuando el panel guarda el primero (o lo prueba). Sin botones mic no
 * se abre ningún proceso auxiliar.
 */
function lazyMic(create: () => MicMonitor): MicFeed & MicRunner & { start(): void; stop(): void } {
  let monitor: MicMonitor | undefined;
  let stopped = false;
  const listeners = new Set<(state: MicState) => void>();
  const ensure = (): MicMonitor | undefined => {
    if (!monitor && !stopped) {
      monitor = create();
      monitor.subscribe((state) => {
        for (const listener of [...listeners]) listener(state);
      });
    }
    return monitor;
  };
  return {
    current: () => monitor?.current() ?? { muted: null },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    run(op) {
      const found = ensure();
      if (!found) return Promise.reject(new ActionError("mic_unsupported", "el servidor se está cerrando"));
      return found.run(op);
    },
    start: () => ensure()?.start(),
    stop() {
      stopped = true;
      monitor?.stop();
    },
  };
}

/** Lo que se muestra cuando el código deja de valer. */
function pairEndMessage(why: PairEnd, canRenew: boolean, panel: boolean): string | null {
  const next = canRenew
    ? " Enter = nuevo código."
    : panel
      ? " Genera otro desde el panel."
      : " Reinicia con npm run pair para otro.";
  switch (why) {
    case "used":
      return `Equipo emparejado. El código ya no vale.${next}`;
    case "expired":
      return `El código de emparejamiento venció.${next}`;
    case "annulled":
      return `Código anulado tras ${PAIR_MAX_FAILURES} intentos fallidos.${next}`;
    case "replaced":
      return null;
  }
}

/** Puerto ocupado: lo más probable es que haya dos MiniDeck a la vez. */
const ANOTHER_MINIDECK = "Puede haber otro MiniDeck abierto (el instalado o el del repo): deja uno solo.";

/** --bandeja con un puerto que no es el de la regla de firewall que crea el instalador. */
export const FIREWALL_PORT_NOTICE =
  `La regla del firewall del instalador es para el puerto ${DEFAULT_PORT}; con otro puerto el iPad no conectará.`;

/**
 * Llama a `onClosed` una sola vez cuando `stream` termina, se cierra o falla
 * (también si ya estaba así; siempre en otro tick). Lo que llegue se descarta.
 * Devuelve cómo dejar de mirar. Un error nunca queda sin atrapar.
 */
export function watchClosed(stream: NodeJS.ReadableStream, onClosed: () => void): () => void {
  let done = false;
  const fire = (): void => {
    if (done) return;
    done = true;
    stop();
    onClosed();
  };
  const stop = (): void => {
    done = true;
    stream.off("end", fire);
    stream.off("close", fire);
    stream.off("error", fire);
  };
  // Queda siempre: un error de stdin después de dejar de mirar no tumba el proceso.
  stream.on("error", () => {});
  stream.on("end", fire);
  stream.on("close", fire);
  stream.on("error", fire);
  const state = stream as { readableEnded?: boolean; destroyed?: boolean };
  if (state.readableEnded === true || state.destroyed === true) process.nextTick(fire);
  // Sin leer, "end" no llega nunca.
  stream.resume();
  return stop;
}

/** Cuánto hay para confirmar con un segundo Ctrl+C. */
export const INTERRUPT_WINDOW_MS = 2000;

/**
 * Ctrl+C dos veces para salir: uno solo puede venir de un botón "Copiar" con la
 * consola enfocada.
 */
export function createInterruptHandler(deps: {
  print: (line: string) => void;
  stop: () => void;
  now?: () => number;
}): () => void {
  const now = deps.now ?? (() => performance.now());
  let armedAt: number | null = null;
  return () => {
    const at = now();
    if (armedAt !== null && at - armedAt <= INTERRUPT_WINDOW_MS) {
      deps.stop();
      return;
    }
    armedAt = at;
    deps.print("presiona Ctrl+C otra vez para salir");
  };
}

/** Carga la config y los botones y deja el servidor escuchando. */
export function start(options: StartOptions): Server {
  const print = options.print ?? ((line: string) => console.log(line));
  const printError = options.printError ?? ((line: string) => console.error(line));
  const exit = options.exit ?? ((code: number) => process.exit(code));

  const { config, created } = loadOrCreateConfig(options.dir, options.platform, print);
  // Antes que los botones: un set de íconos roto o con algo que no es trazo simple no arranca.
  iconSet();
  const loaded = loadButtons(options.dir, options.appDir ?? options.dir);
  const port = options.port ?? config.port;

  options.secret?.(config.token);
  const tray = options.bandeja === true;
  if (created && tray) {
    // Sin consola y sin npm: se empareja desde el menú de la bandeja.
    print(
      `Primer arranque: se creó ${CONFIG_FILE} con un token nuevo. ` +
        "Empareja el iPad desde el ícono de MiniDeck en la bandeja: Emparejar iPad.",
    );
  } else if (created && options.autostart) {
    // Sin consola a la vista (y el log nunca lleva el token): se empareja por código.
    print(
      `Primer arranque: se creó ${CONFIG_FILE} con un token nuevo. ` +
        "Empareja el iPad desde el panel: npm run abrir-panel, botón Emparejar iPad.",
    );
  } else if (created) {
    // ÚNICA vez que el token sale por consola. Después solo vive en el archivo.
    print("================================================================");
    print(`Primer arranque: se creó ${CONFIG_FILE} con un token nuevo.`);
    print("Cópialo ahora en la app; no se vuelve a mostrar:");
    print("");
    print(`  ${config.token}`);
    print("");
    print("================================================================");
  }
  if (tray && config.port !== DEFAULT_PORT) print(FIREWALL_PORT_NOTICE);
  if (loaded.created) {
    print(`Se creó ${BUTTONS_FILE} a partir del ejemplo. Edítalo y reinicia.`);
  }
  if (loaded.backup) {
    print(`${BUTTONS_FILE} se migró a la versión 2. El original quedó en ${loaded.backup}.`);
  }
  for (const id of new Set(loaded.unknownIcons)) {
    print(`Aviso: el botón "${id}" tiene un ícono que no está en el set; se usa el de por defecto. Corrígelo en el panel.`);
  }

  // Imágenes de los botones (carpeta de datos, nunca el repo). Al arrancar se
  // borran temporales e imágenes que ningún botón usa; solo se lee y borra
  // dentro de iconos/: nada de PowerShell, Steam ni red.
  const iconStore = createIconStore(options.dir);
  iconStore.cleanup(iconImageHashes(loaded.profiles));
  const hasIconImage = (hash: string): boolean => iconStore.has(hash);
  for (const id of new Set(missingIconImageIds(loaded.profiles, hasIconImage))) {
    print(
      `Aviso: el botón "${id}" tiene una imagen que no está en ${ICON_IMAGES_DIR}/; se usa su ícono. ` +
        'Vuelve a usar "Obtener ícono" o "Subir imagen" en el panel.',
    );
  }

  // Enter = nuevo código, solo con una consola de verdad: sin TTY se ignora.
  const stdin = options.stdin;
  const canRenew = options.pair === true && stdin?.isTTY === true;
  // Siempre existe: el panel puede pedir un código sin reiniciar. Sin código
  // vigente, todo `pair` responde pairing_off, igual que antes.
  /** Para el panel: cuántos códigos generó y cómo terminó el último. */
  const pairState: { gen: number; end: PairEnd | null } = { gen: 0, end: null };
  const pairing = new PairingSession({
    ...options.pairing,
    onEnd: (why) => {
      if (why !== "replaced") pairState.end = why;
      // En la bandeja los códigos salen solo del panel: se apunta al panel, nunca a npm.
      const line = pairEndMessage(why, canRenew, config.panel || tray);
      if (line !== null) print(line);
    },
  });
  /** Muestra un código nuevo. El token nunca pasa por aquí. */
  const showNewCode = (): void => {
    if (!options.pair) return;
    const code = pairing.newCode();
    options.secret?.(code);
    // El panel que muestre otro código ve que este lo reemplazó.
    pairState.gen++;
    pairState.end = null;
    print("----------------------------------------------------------------");
    print(`Código de emparejamiento: ${code}`);
    print(
      `Escríbelo en la app (Agregar equipo). Vale ${Math.round(PAIR_CODE_TTL_MS / 1000)} s y un solo uso.` +
        (canRenew ? " Enter = nuevo código." : ""),
    );
    print("----------------------------------------------------------------");
  };

  // OBS: opcional. Sin obs.local.json queda apagado; con uno inválido, también,
  // con un aviso que nunca incluye valores del archivo.
  const allItems = loaded.profiles.flatMap((profile) => profile.buttons);
  let obsConfig: ObsConfig | null = null;
  try {
    obsConfig = loadObsConfig(options.dir);
  } catch (err) {
    printError(`OBS apagado: ${safeMessage(err)}`);
  }
  const obs = obsConfig
    ? new ObsBridge({
        ...options.obs,
        config: obsConfig,
        inputs: obsInputs(allItems),
        log: (line) => print(`[${new Date().toISOString()}] ${line}`),
      })
    : undefined;
  if (!obs && usesObs(allItems)) {
    print(`Hay botones de OBS pero el módulo está apagado: crea ${OBS_FILE} (ver obs.example.json).`);
  }

  // Micrófono: se abre solo si algún botón lo usa (ahora o al guardar desde el panel).
  const mic = lazyMic(
    () =>
      new MicMonitor({
        mic: options.platform.createMic(),
        log: (line) => print(`[${new Date().toISOString()}] ${line}`),
      }),
  );

  // Espejo de pantalla: no lanza nada hasta que un cliente lo pide.
  const screen = config.allowScreen
    ? new ScreenHub({
        backend: options.platform.createScreen({ ffmpegPath: config.screen.ffmpegPath }),
        fps: config.screen.fps,
        quality: config.screen.quality,
        h264: config.screen.h264,
        log: (line) => print(`[${new Date().toISOString()}] ${line}`),
      })
    : undefined;

  // Métricas del PC: nvidia-smi solo corre mientras haya un iPad suscrito.
  const metrics = new MetricsHub({
    ...options.platform.createMetrics(),
    host: options.hostName ?? hostname(),
    mirror: screen ? () => screen.mirrorState() : null,
  });

  const keyboard = options.platform.createKeyboard();
  const run = (action: Action, context: RunContext): Promise<void> =>
    runAction(
      action,
      { keyboard, allowShell: config.allowShell, platform: options.platform, obs, mic, spawn: options.spawn },
      context,
    );
  /** Una multi a la vez en todo el proceso: las del iPad y las de Probar. */
  const multiLock: MultiLock = { running: false };
  /** Los botones en uso (cambian al guardar desde el panel). */
  let profiles: Profile[] = loaded.profiles;
  const server = createDeckServer({
    token: config.token,
    tracker: options.tracker,
    host: options.hostName ?? hostname(),
    profiles,
    runAction: run,
    log: (line) => print(`[${new Date().toISOString()}] ${line}`),
    pairing,
    obs,
    mic,
    screen,
    metrics,
    multiLock,
    iconImages: iconStore,
  });
  if (screen) {
    // El servidor ya corta la captura al cerrarse. Esto cubre las salidas que
    // no pasan por server.close(): process.exit() y un error fatal. "exit" es
    // síncrono y matar un proceso también, así que ffmpeg nunca queda huérfano.
    const killCaptures = (): void => screen.stop();
    process.on("exit", killCaptures);
    server.on("close", () => process.off("exit", killCaptures));
  }
  server.on("close", () => mic.stop());
  // Como la captura: una salida sin server.close() tampoco deja nvidia-smi huérfano.
  const killMetrics = (): void => metrics.stop();
  process.on("exit", killMetrics);
  server.on("close", () => process.off("exit", killMetrics));
  if (obs) {
    server.on("close", () => void obs.stop());
    obs.start();
  }

  if (canRenew && stdin) {
    // terminal: false para no tocar el modo de la consola (Ctrl+C sigue igual).
    const lines = createInterface({ input: stdin, terminal: false });
    lines.on("line", () => {
      if (server.listening) showNewCode();
    });
    lines.on("error", () => {});
    server.on("close", () => {
      lines.close();
      pairing?.stop();
    });
  } else {
    server.on("close", () => pairing.stop());
  }

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      printError(
        `El puerto ${port} ya está en uso. Cierra el otro proceso o cambia "port" en ${CONFIG_FILE}.`,
      );
      printError(ANOTHER_MINIDECK);
      if (tray) {
        printError("Cuando el puerto quede libre, elige Reiniciar en el ícono de MiniDeck en la bandeja.");
      }
      if (options.pair) {
        printError("Si es MiniDeck que ya está corriendo, ciérralo y vuelve a correr npm run pair.");
      }
      if (options.openPanel && config.panel) {
        printError("Si es MiniDeck que ya está corriendo, abre su panel con npm run abrir-panel.");
      }
    } else if (err.code === "EACCES") {
      printError(`Sin permiso para escuchar en el puerto ${port}. Prueba otro puerto.`);
    } else {
      printError(`Error del servidor: ${safeMessage(err)}`);
    }
    exit(1);
  });

  // Solo IPv4: las direcciones IPv6 no pasan el filtro de red privada.
  server.listen(port, options.listenHost ?? "0.0.0.0", () => {
    const addresses = lanAddresses();
    // Con puerto 0 el sistema elige uno: se muestra el real, no el pedido.
    const realPort = (server.address() as AddressInfo).port;
    print(`MiniDeck escuchando en el puerto ${realPort} (TCP).`);
    print(`Direcciones en la LAN: ${addresses.length > 0 ? addresses.join(", ") : "ninguna"}`);
    print(
      `Perfiles: ${loaded.profiles.length}. Botones: ${loaded.profiles.flatMap((p) => pressableButtons(p.buttons)).length}. ` +
        `Acciones shell: ${config.allowShell ? "HABILITADAS" : "deshabilitadas"}. ` +
        `Espejo de pantalla: ${config.allowScreen ? "habilitado" : "deshabilitado"}.`,
    );
    showNewCode();
    // Recién con el puerto abierto: si el arranque falla no queda un auxiliar.
    if (usesMic(allItems)) mic.start();
    // Recién escuchando: un arranque que falla nunca deja un PID que parezca vivo.
    if (options.runtimeFiles && !closed) {
      try {
        writePidFile(options.dir, {
          pid: process.pid,
          startedAt: Date.now(),
          autostart: options.autostart === true,
          // La hora de inicio del proceso, no la de ahora: es la que da el sistema para este PID (C8).
          processStart: Math.round(Date.now() - process.uptime() * 1000),
        });
      } catch (err) {
        printError(`Aviso: no se pudo escribir ${PID_FILE} (${errorCode(err) ?? "error"}).`);
      }
    }
  });

  /** true desde que el servidor se cerró: no se vuelve a escribir ningún archivo de ejecución. */
  let closed = false;
  /** La URL del panel ya escrita en su archivo (para borrarla al cerrar solo si sigue siendo esta). */
  let writtenUrl: string | undefined;
  if (options.runtimeFiles) {
    const cleanRuntimeFiles = (): void => {
      try {
        removePidFile(options.dir, process.pid);
        if (writtenUrl !== undefined) removePanelUrl(options.dir, writtenUrl);
      } catch {
        // Al salir no hay a quién avisar: el siguiente arranque los reconoce como viejos.
      }
    };
    // Como las capturas: una salida sin server.close() también limpia.
    process.on("exit", cleanRuntimeFiles);
    server.on("close", () => {
      closed = true;
      process.off("exit", cleanRuntimeFiles);
      cleanRuntimeFiles();
    });
  } else {
    server.on("close", () => {
      closed = true;
    });
  }

  /**
   * Cierre ordenado pedido desde el panel (/api/apagar) o, en la bandeja,
   * cerrando stdin: primero los procesos auxiliares (nvidia-smi, el PowerShell
   * de red, el micrófono, ffmpeg), después run() cierra el servidor y sale con
   * 0. Una sola vez aunque lleguen los dos pedidos.
   */
  const onShutdown = options.onShutdown;
  let shuttingDown = false;
  const orderlyShutdown = (why: string): void => {
    if (shuttingDown || !onShutdown) return;
    shuttingDown = true;
    print(`[${new Date().toISOString()}] cierre ordenado pedido (${why})`);
    metrics.stop();
    screen?.stop();
    mic.stop();
    onShutdown();
  };
  const shutdown = onShutdown
    ? (): void => orderlyShutdown(tray ? "desde el panel" : "npm run autostart:stop")
    : undefined;
  if (tray && stdin && onShutdown) {
    // La bandeja es dueña de stdin: si lo cierra (o muere y el pipe se corta),
    // se detiene. Antes de escuchar también: run() cierra sin dejar PID ni URL.
    const unwatch = watchClosed(stdin, () => orderlyShutdown("la bandeja cerró stdin"));
    server.on("close", unwatch);
  }

  if (config.panel) {
    const store = new DeckStore({ dir: options.dir, inUse: () => profiles, hasIconImage });
    // Fuentes de imagen: solo corren cuando el panel lo pide (Obtener ícono, Subir imagen).
    const iconSources = createIconSources({
      store: iconStore,
      tools: options.platform.imageTools,
      fetchFavicon: options.fetchFavicon ?? ((url) => fetchFavicon(url)),
    });
    let testRunning = false;
    const panel = createPanelServer({
      testDelayMs: options.testDelayMs,
      log: (line) => print(`[${new Date().toISOString()}] ${line}`),
      backend: {
        allowShell: config.allowShell,
        platform: options.platform.name,
        readDeck: () => store.read(),
        async saveDeck(doc, rev) {
          const saved = await store.save(doc, rev, config.allowShell);
          profiles = saved.profiles;
          const items = profiles.flatMap((profile) => profile.buttons);
          // Antes del welcome nuevo: así su obsState ya sigue los inputs nuevos.
          obs?.setInputs(obsInputs(items));
          if (usesMic(items)) mic.start();
          if (!obs && usesObs(items)) {
            print(`Hay botones de OBS pero el módulo está apagado: crea ${OBS_FILE} (ver obs.example.json).`);
          }
          const notified = replaceDeckProfiles(server, profiles);
          print(
            `[${new Date().toISOString()}] panel: botones guardados (${pressableButtons(items).length}); ` +
              `avisado a ${notified} equipo(s)`,
          );
          return { rev: saved.rev, notified };
        },
        status: () => ({
          clients: server.listening ? deckStats(server).authed : 0,
          obs: { configured: obs !== undefined, connected: obs?.connected ?? false, scenes: obs?.current().scenes ?? [] },
          screen: { active: (screen?.activeMonitors.length ?? 0) > 0, captures: screen?.activeMonitors.length ?? 0 },
          pairing: { active: pairing.isActive(), remainingMs: pairing.remainingMs(), ...pairState },
        }),
        newPairCode() {
          const code = pairing.newCode();
          options.secret?.(code);
          pairState.gen++;
          pairState.end = null;
          // El código se ve en el panel; en la consola solo el aviso.
          print(`Código de emparejamiento nuevo desde el panel. Vale ${Math.round(PAIR_CODE_TTL_MS / 1000)} s.`);
          return { code, ttlMs: pairing.remainingMs(), gen: pairState.gen };
        },
        async test(action, signal) {
          // Igual que desde el iPad: una multi a la vez en todo el proceso. Y
          // las teclas de una prueba nunca caen en medio de una multi: esto
          // corre después de la espera de Probar, así que se mira el candado
          // en el momento de ejecutar. De aquí a la tecla no hay ningún await
          // que ceda el turno: una multi no puede empezar entre medio.
          const isMulti = action.type === "multi";
          if (testRunning || ((isMulti || sendsKeys(action)) && multiLock.running)) {
            throw new ActionError("busy", "ya hay una prueba o una multi en curso");
          }
          testRunning = true;
          if (isMulti) multiLock.running = true;
          try {
            await run(action, {
              signal,
              onElevate: () => print(`[${new Date().toISOString()}] panel: un botón de prueba pide elevación (admin)`),
            });
          } finally {
            testRunning = false;
            if (isMulti) multiLock.running = false;
          }
        },
        shutdown,
        pickFile: options.platform.pickFile?.bind(options.platform),
        iconImage: (hash) => iconStore.get(hash),
        obtainIcon: (request) => iconSources.obtain(request),
        iconSources: options.platform.imageTools ? ["app", "steam", "web", "upload"] : ["web", "upload"],
      },
    });
    const panelPort = options.panelPort ?? config.panelPort;
    const ready = panel.listen(panelPort).then(
      (url) => {
        options.secret?.(panel.token);
        if (options.runtimeFiles && !closed) {
          try {
            writePanelUrl(options.dir, url, options.platform, printError);
            writtenUrl = url;
          } catch (err) {
            printError(
              `Aviso: no se pudo escribir ${PANEL_URL_FILE} (${errorCode(err) ?? "error"}): ` +
                (tray ? "el ícono de la bandeja no podrá abrir el panel." : "npm run abrir-panel no lo encontrará."),
            );
          }
        }
        if (tray) {
          // Igual que autostart: la URL nunca se imprime (ni va al log).
          print("Panel listo: ábrelo desde el ícono de MiniDeck en la bandeja.");
        } else if (options.autostart) {
          // Sin consola a la vista: la URL nunca se imprime (ni va al log).
          print("Panel listo: ábrelo con npm run abrir-panel.");
        } else {
          print("----------------------------------------------------------------");
          print("Panel de configuración (solo en este equipo; no compartas la URL):");
          print(`  ${url}`);
          print("----------------------------------------------------------------");
        }
        if (options.openPanel) {
          const open = options.openBrowser ?? ((target: string) => run({ type: "url", url: target }, {}));
          // Recién con el deck escuchando: si su puerto está ocupado el proceso termina y no hay nada que abrir.
          const go = (): void => {
            open(url).catch(() => printError("No se pudo abrir el navegador: abre la URL de arriba a mano."));
          };
          if (server.listening) go();
          else server.once("listening", go);
        }
        return url;
      },
      (err: NodeJS.ErrnoException) => {
        printError(
          err.code === "EADDRINUSE"
            ? `El panel no pudo usar el puerto ${panelPort} (ocupado). ${ANOTHER_MINIDECK} ` +
              `Si no, cambia "panelPort" en ${CONFIG_FILE}. MiniDeck sigue funcionando sin panel.`
            : `El panel no pudo arrancar (${err.code ?? "error"}). MiniDeck sigue funcionando sin panel.`,
        );
        return null;
      },
    );
    server.on("close", () => panel.close());
    panels.set(server, { panel, ready });
  }

  return server;
}

/**
 * Arranca y engancha las señales del proceso: doble Ctrl+C, SIGTERM y el
 * cierre de la consola (SIGHUP). Todas cierran el servidor antes de salir.
 */
export function run(options: StartOptions): Server {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  // Sale con 0: para el lanzador de la tarea (y la bandeja) es "detenido en orden", no una caída que relanzar.
  const stop = (): void => {
    server.close();
    exit(0);
  };
  const server = start({ ...options, onShutdown: options.onShutdown ?? stop });
  const print = options.print ?? ((line: string) => console.log(line));
  process.on("SIGINT", createInterruptHandler({ print, stop }));
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
  return server;
}

/** Carpeta del programa (server/ en el repo): ejemplos y assets del panel. */
export const APP_DIR = resolve(import.meta.dirname, "..");

const DATA_DIR_FLAG = "--data-dir";
const TRAY_FLAG = "--bandeja";
/** Borra los datos de MiniDeck de --data-dir y sale (lo corre el desinstalador). */
const ERASE_FLAG = "--borrar-datos";
/** Cualquier modo: el deck escucha solo en 127.0.0.1 (prueba de humo del build, sin aviso de firewall). */
const SOLO_LOCAL_FLAG = "--solo-local";

export { EXIT_ALREADY_RUNNING };

/** Sin consola a la vista: todo va al log y un error fatal sale con 1 (lo relanza el lanzador o la bandeja). */
export function quietMode(mode: RunMode): boolean {
  return mode === "autostart" || mode === "bandeja";
}

export interface Dirs {
  appDir: string;
  dataDir: string;
  /** true solo con --data-dir: carpeta de datos aparte y protegida. */
  installed: boolean;
}

/**
 * Elige la carpeta de datos a partir de los argumentos.
 *
 * - Sin --data-dir (npm start, pair, panel): modo repo, datos = programa, y
 *   no se toca ni la carpeta ni sus permisos (como siempre).
 * - Con --data-dir <ruta absoluta>: modo instalado. La ruta no puede ser la
 *   carpeta del programa ni estar dentro (se compara la ruta real). Se crea
 *   si falta y queda accesible solo para el usuario actual.
 *
 * Todo error se lanza antes de crear o proteger nada. Ninguna variable de
 * entorno elige el modo ni la ruta.
 */
export function resolveDirs(argv: string[], platform: Platform, appDir: string, warn: (line: string) => void): Dirs {
  const value = dataDirArg(argv, platform, appDir);
  if (value === null) return { appDir, dataDir: appDir, installed: false };
  const dataDir = resolve(value);
  // Migración a medias: ni se protege ni se crea nada (y nunca un token nuevo).
  if (migrationPending(dataDir, lstatSync, join)) throw new Error(MIGRATION_PENDING);
  platform.preparePrivateDir(dataDir, warn);
  return { appDir, dataDir, installed: true };
}

/**
 * El valor de --data-dir ya validado (absoluta, fuera de appDir), o null en
 * modo repo. No crea ni protege nada.
 */
export function dataDirArg(argv: string[], platform: Platform, appDir: string): string | null {
  if (argv.some((arg) => arg.startsWith(`${DATA_DIR_FLAG}=`))) {
    throw new Error(`Usa ${DATA_DIR_FLAG} <ruta>, con un espacio (sin "=").`);
  }
  const at = argv.flatMap((arg, i) => (arg === DATA_DIR_FLAG ? [i] : []));
  if (at.length === 0) return null;
  if (at.length > 1) throw new Error(`${DATA_DIR_FLAG} va una sola vez.`);

  const value = argv[at[0]! + 1];
  if (value === undefined || value.trim() === "" || value.startsWith("--")) {
    throw new Error(`${DATA_DIR_FLAG} necesita una ruta.`);
  }
  // Nunca se resuelve contra la carpeta actual: una ruta relativa es un error.
  if (platform.localPath(value) === null) {
    throw new Error(`${DATA_DIR_FLAG} necesita una ruta absoluta local (en Windows, con letra de unidad).`);
  }
  if (platform.isSameOrInside(canonicalPath(value), canonicalPath(appDir))) {
    throw new Error(`${DATA_DIR_FLAG} no puede ser la carpeta del programa ni estar dentro de ella.`);
  }
  return value;
}

/** true si se pidió una migración (bien o mal escrita): entonces no se arranca el servidor. */
export function wantsMigration(argv: string[]): boolean {
  return argv.some((arg) => arg === MIGRATE_FLAG || arg.startsWith(`${MIGRATE_FLAG}=`));
}

/** El valor de --migrate-from. Lanza Error si falta o está mal escrito. */
function migrateFromArg(argv: string[]): string {
  if (argv.some((arg) => arg.startsWith(`${MIGRATE_FLAG}=`))) {
    throw new Error(`Usa ${MIGRATE_FLAG} <ruta>, con un espacio (sin "=").`);
  }
  const at = argv.flatMap((arg, i) => (arg === MIGRATE_FLAG ? [i] : []));
  if (at.length !== 1) throw new Error(`${MIGRATE_FLAG} va una sola vez.`);
  const value = argv[at[0]! + 1];
  if (value === undefined || value.trim() === "" || value.startsWith("--")) {
    throw new Error(`${MIGRATE_FLAG} necesita una ruta.`);
  }
  return value;
}

/** Origen y destino de --migrate-from ya validados como texto. Lanza Error si faltan o están mal escritos. */
function migrateArgs(argv: string[], platform: Platform, appDir: string): { from: string; to: string } {
  const from = migrateFromArg(argv);
  const to = dataDirArg(argv, platform, appDir);
  if (to === null) throw new Error(`${MIGRATE_FLAG} necesita ${DATA_DIR_FLAG} <carpeta de datos de destino>.`);
  return { from, to };
}

/** Una línea con el resultado: a la salida de error si no es éxito (0 o 3). */
function reportMigration(result: MigrateResult, print: (line: string) => void, printError: (line: string) => void): number {
  const failed = result.code === EXIT_MIGRATE_ERROR || result.code === EXIT_SOURCE_RUNNING;
  (failed ? printError : print)(result.message);
  return result.code;
}

/**
 * node src/index.ts --data-dir <destino> --migrate-from <origen>: migra y
 * devuelve el código de salida (ver src/migrate.ts). Nunca arranca el servidor.
 * No mira si el origen está corriendo: eso lo hace runMigrateChecked.
 */
export function runMigrate(
  argv: string[],
  platform: Platform,
  appDir: string,
  print: (line: string) => void,
  printError: (line: string) => void,
  fs?: MigrateFs,
): number {
  try {
    const { from, to } = migrateArgs(argv, platform, appDir);
    return reportMigration(migrate({ from, to, platform, warn: printError, fs }), print, printError);
  } catch (err) {
    printError(`No se pudo migrar: ${safeMessage(err)}`);
    return EXIT_MIGRATE_ERROR;
  }
}

/**
 * Como runMigrate, pero antes de tocar nada mira si el MiniDeck del origen
 * está corriendo (`isRunning` con la carpeta del origen): si lo está, 5.
 */
export async function runMigrateChecked(
  argv: string[],
  platform: Platform,
  appDir: string,
  print: (line: string) => void,
  printError: (line: string) => void,
  isRunning: (from: string) => Promise<boolean>,
  fs?: MigrateFs,
): Promise<number> {
  let args: { from: string; to: string };
  try {
    args = migrateArgs(argv, platform, appDir);
  } catch (err) {
    printError(`No se pudo migrar: ${safeMessage(err)}`);
    return EXIT_MIGRATE_ERROR;
  }
  const result = await migrateIfStopped({ ...args, platform, warn: printError, fs }, isRunning);
  return reportMigration(result, print, printError);
}

/** true si se pidió borrar los datos (bien o mal escrito): entonces no se arranca el servidor. */
export function wantsErase(argv: string[]): boolean {
  return argv.some((arg) => arg === ERASE_FLAG || arg.startsWith(`${ERASE_FLAG}=`));
}

/**
 * node src/index.ts --data-dir <carpeta> --borrar-datos: borra los archivos de
 * MiniDeck de esa carpeta (ver src/erase-data.ts) y devuelve el código de
 * salida: 0 = borrado, no había datos, o quedaron cosas ajenas (sin tocar);
 * 4 = hay un MiniDeck corriendo con esa carpeta (no se borró nada); 1 = error.
 * Nunca crea ni protege la carpeta (sin icacls) ni arranca el servidor.
 * `isRunning` es obligatorio: sin poder mirarlo no se borra nada.
 */
export async function runErase(
  argv: string[],
  platform: Platform,
  appDir: string,
  print: (line: string) => void,
  printError: (line: string) => void,
  isRunning: ((dataDir: string) => Promise<boolean>) | undefined,
  fs?: EraseFs,
): Promise<number> {
  const fail = (why: string): number => {
    printError(`No se borraron los datos de MiniDeck: ${why}`);
    return 1;
  };
  let dir: string;
  try {
    if (argv.some((arg) => arg.startsWith(`${ERASE_FLAG}=`))) throw new Error(`${ERASE_FLAG} va sin valor.`);
    if (wantsMigration(argv)) throw new Error(`${ERASE_FLAG} no va junto con ${MIGRATE_FLAG}.`);
    const value = dataDirArg(argv, platform, appDir);
    if (value === null) throw new Error(`${ERASE_FLAG} necesita ${DATA_DIR_FLAG} <carpeta de datos>.`);
    dir = resolve(value);
    if (dataDirState(dir, fs) === "absent") {
      print("No había datos de MiniDeck: no se borró nada.");
      return 0;
    }
  } catch (err) {
    return fail(safeMessage(err));
  }
  if (!isRunning) return fail("no se puede comprobar si MiniDeck está corriendo.");
  let running: boolean;
  try {
    running = await isRunning(dir);
  } catch {
    return fail("no se pudo comprobar si MiniDeck está corriendo.");
  }
  if (running) {
    printError("MiniDeck está corriendo con esta carpeta de datos: detenlo y vuelve a intentar. No se borró nada.");
    return EXIT_ALREADY_RUNNING;
  }
  try {
    const { foreignLeft } = eraseDataFiles(dir, (name) => platform.fileNameKey(name), fs);
    print(
      foreignLeft
        ? "Se borraron los datos de MiniDeck. Quedaron archivos que no son de MiniDeck; no se tocaron."
        : "Datos de MiniDeck borrados.",
    );
    return 0;
  } catch (err) {
    return fail(safeMessage(err));
  }
}

/**
 * Modo repo: una línea si la instalación (carpeta de datos por defecto) tiene
 * su propia config. Solo mira si existe: ni la lee, ni la protege, ni escribe.
 */
export function otherInstallNotice(platform: Platform): string | null {
  let dir: string;
  try {
    dir = platform.defaultDataDir();
  } catch {
    return null;
  }
  if (!existsSync(join(dir, CONFIG_FILE))) return null;
  return "Aviso: hay una instalación de MiniDeck con su propia configuración; los cambios hechos aquí (repo) no se aplican allá.";
}

export interface MainDeps {
  platform: Platform;
  appDir: string;
  print: (line: string) => void;
  printError: (line: string) => void;
  exit: (code: number) => void;
  /** Arranca el servidor. Las pruebas pasan un espía. */
  run: (options: StartOptions) => unknown;
  stdin?: StartOptions["stdin"];
  /** Solo las pruebas lo cambian (para inyectar fallos en la migración). */
  migrateFs?: MigrateFs;
  /** Solo las pruebas lo cambian (para inyectar fallos en --borrar-datos). */
  eraseFs?: EraseFs;
  /**
   * true si ya hay otro MiniDeck con esa carpeta de datos (PID vivo o puerto
   * ocupado). Con esto, además, el servidor escribe sus archivos de ejecución,
   * y --migrate-from lo usa con la carpeta del origen (el server/ del repo, su
   * carpeta de datos en modo repo): si está corriendo, sale con 5.
   * Sin esto (pruebas viejas) se arranca o se migra directo, como antes.
   */
  findRunning?: (dataDir: string) => Promise<boolean>;
  /** Log a archivo en la carpeta de datos. Sin esto, no hay log. */
  createLogger?: (dataDir: string) => FileLogger;
}

/**
 * Decide entre migrar (y salir) y arrancar el servidor. Ningún error sale con
 * rutas. Resuelve cuando ya arrancó o ya decidió no hacerlo.
 */
export function main(argv: string[], deps: MainDeps): Promise<void> {
  const { platform, appDir: programDir, exit } = deps;
  let print = deps.print;
  let printError = deps.printError;
  try {
    // Antes que todo lo demás: ni arranca el servidor, ni crea ni protege la carpeta.
    if (wantsErase(argv)) {
      return runErase(argv, platform, programDir, print, printError, deps.findRunning, deps.eraseFs).then(exit, () => {
        printError("No se borraron los datos de MiniDeck: error inesperado.");
        exit(1);
      });
    }
    if (wantsMigration(argv)) {
      // Con findRunning (el arranque real) se mira antes si el MiniDeck del
      // origen está corriendo; sin él (pruebas viejas), se migra directo.
      if (deps.findRunning) {
        return runMigrateChecked(argv, platform, programDir, print, printError, deps.findRunning, deps.migrateFs).then(
          exit,
          (err: unknown) => {
            printError(`No se pudo migrar: ${safeMessage(err)}`);
            exit(EXIT_MIGRATE_ERROR);
          },
        );
      }
      exit(runMigrate(argv, platform, programDir, print, printError, deps.migrateFs));
      return Promise.resolve();
    }
    const mode = runModeOf(argv);
    const autostart = mode === "autostart";
    const tray = mode === "bandeja";
    // La bandeja siempre usa la carpeta de datos del instalador: sin ella no
    // se toca nada (ni log, ni config, ni la carpeta del programa).
    if (tray && dataDirArg(argv, platform, programDir) === null) {
      printError(`${TRAY_FLAG} necesita ${DATA_DIR_FLAG} <carpeta de datos>.`);
      exit(1);
      return Promise.resolve();
    }
    const { appDir, dataDir, installed } = resolveDirs(argv, platform, programDir, printError);
    const logger = deps.createLogger?.(dataDir);
    if (logger) {
      // --autostart y --bandeja: no hay consola a la vista, todo va al log. Si
      // no, la consola queda igual que siempre y el log recibe una copia redactada.
      const quiet = quietMode(mode);
      const toConsole = { print, printError };
      print = quiet ? (line) => logger.write(line) : (line) => (toConsole.print(line), logger.write(line));
      printError = quiet ? (line) => logger.write(line) : (line) => (toConsole.printError(line), logger.write(line));
    }
    if (!installed) {
      const notice = otherInstallNotice(platform);
      if (notice) printError(notice);
    }
    // --bandeja: cerrar stdin = detener. Se mira desde ya: si se cierra mientras
    // se comprueba si hay otro MiniDeck, no se arranca nada.
    let stdinClosed = false;
    const unwatch = tray && deps.stdin ? watchClosed(deps.stdin, () => (stdinClosed = true)) : () => {};
    const launch = (): void => {
      // De aquí en adelante mira start() (con el cierre ordenado).
      unwatch();
      if (stdinClosed) {
        print("La bandeja cerró stdin antes de arrancar: MiniDeck no arranca.");
        exit(0);
        return;
      }
      try {
        deps.run({
          dir: dataDir,
          appDir,
          platform,
          pair: mode === "pair",
          openPanel: mode === "panel",
          // Sin consola no hay Enter que leer. La bandeja, en cambio, detiene cerrándolo.
          stdin: autostart ? undefined : deps.stdin,
          autostart,
          bandeja: tray,
          exit,
          runtimeFiles: deps.findRunning !== undefined,
          ...(argv.includes(SOLO_LOCAL_FLAG) ? { listenHost: "127.0.0.1" } : {}),
          ...(logger ? { print, printError, secret: (value: string) => logger.secret(value) } : {}),
        });
      } catch (err) {
        printError(`No se pudo arrancar: ${safeMessage(err)}`);
        exit(1);
      }
    };
    if (!deps.findRunning) {
      launch();
      return Promise.resolve();
    }
    return deps.findRunning(dataDir).then(
      (running) => {
        if (!running) return launch();
        unwatch();
        // Con 0: no es un error (y npm no agrega su "Lifecycle script failed"),
        // y el lanzador de la tarea no lo toma como una caída que relanzar.
        // La bandeja necesita distinguirlo de un cierre pedido: 4.
        print(runningMessage(mode));
        exit(tray ? EXIT_ALREADY_RUNNING : 0);
      },
      // Si no se pudo mirar, se arranca: el puerto ocupado igual lo frena con su mensaje.
      () => launch(),
    );
  } catch (err) {
    printError(`No se pudo arrancar: ${safeMessage(err)}`);
    exit(1);
    return Promise.resolve();
  }
}

// Solo cuando se ejecuta directo (npm start / npm run pair); al importarlo no arranca nada.
if (import.meta.main) {
  const platform = currentPlatform();
  const probe = defaultProbeDeps(platform);
  let fileLogger: FileLogger | undefined;
  void main(process.argv.slice(2), {
    platform,
    appDir: APP_DIR,
    print: (line) => console.log(line),
    printError: (line) => console.error(line),
    exit: (code) => process.exit(code),
    run,
    stdin: process.stdin,
    findRunning: async (dir) => (await runningInstance(dir, probe)) !== null,
    createLogger: (dir) => (fileLogger = createFileLogger({ dir: join(dir, LOGS_DIR) })),
  });
  if (quietMode(runModeOf(process.argv.slice(2)))) {
    // Sin consola a la vista: un error fatal queda en el log (sin rutas) y sale
    // con 1, que el lanzador de la tarea (o la bandeja) toma como caída y relanza (ver MiniDeckOculto.cs).
    process.on("uncaughtException", (err) => {
      fileLogger?.write(`Error fatal: ${safeMessage(err)}`);
      process.exit(1);
    });
  }
}

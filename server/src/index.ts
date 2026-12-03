import type { AddressInfo, Server } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { runAction } from "./actions.ts";
import { BUTTONS_FILE, loadButtons, obsInputs, pressableButtons, usesMic, usesObs } from "./buttons.ts";
import { CONFIG_FILE, loadOrCreateConfig } from "./config.ts";
import { createInterface } from "node:readline";
import { MicMonitor } from "./mic.ts";
import { isPrivateIPv4 } from "./net.ts";
import { OBS_FILE, ObsBridge, loadObsConfig } from "./obs.ts";
import type { ObsBridgeOptions, ObsConfig } from "./obs.ts";
import { PAIR_CODE_TTL_MS, PAIR_MAX_FAILURES, PairingSession } from "./pairing.ts";
import type { PairEnd } from "./pairing.ts";
import { currentPlatform } from "./platform/index.ts";
import type { Platform } from "./platform/index.ts";
import { ScreenHub } from "./screen.ts";
import { createDeckServer } from "./server.ts";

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
  /** Carpeta con config.local.json y los archivos de botones. */
  dir: string;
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
  /** De dónde se lee Enter para generar otro código. Solo se usa si es TTY. */
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean };
  /** Opciones del emparejamiento (las pruebas cambian el reloj y el generador). */
  pairing?: ConstructorParameters<typeof PairingSession>[0];
  /** Ajustes del puente con OBS (las pruebas acortan los plazos). */
  obs?: Partial<Omit<ObsBridgeOptions, "config" | "inputs" | "log">>;
}

/** Lo que se muestra cuando el código deja de valer. */
function pairEndMessage(why: PairEnd, canRenew: boolean): string | null {
  const next = canRenew ? " Enter = nuevo código." : " Reinicia con npm run pair para otro.";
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
  const loaded = loadButtons(options.dir);
  const port = options.port ?? config.port;

  if (created) {
    // ÚNICA vez que el token sale por consola. Después solo vive en el archivo.
    print("================================================================");
    print(`Primer arranque: se creó ${CONFIG_FILE} con un token nuevo.`);
    print("Cópialo ahora en la app; no se vuelve a mostrar:");
    print("");
    print(`  ${config.token}`);
    print("");
    print("================================================================");
  }
  if (loaded.created) {
    print(`Se creó ${BUTTONS_FILE} a partir del ejemplo. Edítalo y reinicia.`);
  }
  if (loaded.backup) {
    print(`${BUTTONS_FILE} se migró a la versión 2. El original quedó en ${loaded.backup}.`);
  }

  // Enter = nuevo código, solo con una consola de verdad: sin TTY se ignora.
  const stdin = options.stdin;
  const canRenew = options.pair === true && stdin?.isTTY === true;
  const pairing = options.pair
    ? new PairingSession({
        ...options.pairing,
        onEnd: (why) => {
          const line = pairEndMessage(why, canRenew);
          if (line !== null) print(line);
        },
      })
    : undefined;
  /** Muestra un código nuevo. El token nunca pasa por aquí. */
  const showNewCode = (): void => {
    if (!pairing) return;
    const code = pairing.newCode();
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
    printError(`OBS apagado: ${(err as Error).message}`);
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

  // Micrófono: solo si algún botón lo usa.
  const mic = usesMic(allItems)
    ? new MicMonitor({
        mic: options.platform.createMic(),
        log: (line) => print(`[${new Date().toISOString()}] ${line}`),
      })
    : undefined;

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

  const keyboard = options.platform.createKeyboard();
  const server = createDeckServer({
    token: config.token,
    host: options.hostName ?? hostname(),
    profiles: loaded.profiles,
    runAction: (action, context) =>
      runAction(action, { keyboard, allowShell: config.allowShell, platform: options.platform, obs, mic }, context),
    log: (line) => print(`[${new Date().toISOString()}] ${line}`),
    pairing,
    obs,
    mic,
    screen,
  });
  if (screen) {
    // El servidor ya corta la captura al cerrarse. Esto cubre las salidas que
    // no pasan por server.close(): process.exit() y un error fatal. "exit" es
    // síncrono y matar un proceso también, así que ffmpeg nunca queda huérfano.
    const killCaptures = (): void => screen.stop();
    process.on("exit", killCaptures);
    server.on("close", () => process.off("exit", killCaptures));
  }
  if (mic) server.on("close", () => mic.stop());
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
  } else if (pairing) {
    server.on("close", () => pairing.stop());
  }

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      printError(
        `El puerto ${port} ya está en uso. Cierra el otro proceso o cambia "port" en ${CONFIG_FILE}.`,
      );
      if (options.pair) {
        printError("Si es MiniDeck que ya está corriendo, ciérralo y vuelve a correr npm run pair.");
      }
    } else if (err.code === "EACCES") {
      printError(`Sin permiso para escuchar en el puerto ${port}. Prueba otro puerto.`);
    } else {
      printError(`Error del servidor: ${err.code ?? err.message}`);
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
    mic?.start();
  });

  return server;
}

/**
 * Arranca y engancha las señales del proceso: doble Ctrl+C, SIGTERM y el
 * cierre de la consola (SIGHUP). Todas cierran el servidor antes de salir.
 */
export function run(options: StartOptions): Server {
  const server = start(options);
  const print = options.print ?? ((line: string) => console.log(line));
  const stop = (): void => {
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", createInterruptHandler({ print, stop }));
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
  return server;
}

// Solo cuando se ejecuta directo (npm start / npm run pair); al importarlo no arranca nada.
if (import.meta.main) {
  try {
    run({
      dir: resolve(import.meta.dirname, ".."),
      platform: currentPlatform(),
      pair: process.argv.includes("--pair"),
      stdin: process.stdin,
    });
  } catch (err) {
    console.error(`No se pudo arrancar: ${(err as Error).message}`);
    process.exit(1);
  }
}

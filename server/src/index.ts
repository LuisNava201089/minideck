import type { AddressInfo, Server } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { runAction } from "./actions.ts";
import { BUTTONS_FILE, loadButtons } from "./buttons.ts";
import { CONFIG_FILE, loadOrCreateConfig } from "./config.ts";
import { isPrivateIPv4 } from "./net.ts";
import { currentPlatform } from "./platform/index.ts";
import type { Platform } from "./platform/index.ts";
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

  const keyboard = options.platform.createKeyboard();
  const server = createDeckServer({
    token: config.token,
    host: options.hostName ?? hostname(),
    buttons: loaded.buttons,
    runAction: (action) =>
      runAction(action, { keyboard, allowShell: config.allowShell, platform: options.platform }),
    log: (line) => print(`[${new Date().toISOString()}] ${line}`),
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      printError(
        `El puerto ${port} ya está en uso. Cierra el otro proceso o cambia "port" en ${CONFIG_FILE}.`,
      );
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
      `Botones: ${loaded.buttons.length}. Acciones shell: ${config.allowShell ? "HABILITADAS" : "deshabilitadas"}.`,
    );
  });

  return server;
}

// Solo cuando se ejecuta directo (npm start); al importarlo no arranca nada.
if (import.meta.main) {
  try {
    const server = start({
      dir: resolve(import.meta.dirname, ".."),
      platform: currentPlatform(),
    });
    const stop = (): void => {
      server.close();
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  } catch (err) {
    console.error(`No se pudo arrancar: ${(err as Error).message}`);
    process.exit(1);
  }
}

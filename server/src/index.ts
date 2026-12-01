import { hostname, networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { runAction } from "./actions.ts";
import { BUTTONS_FILE, loadButtons } from "./buttons.ts";
import { CONFIG_FILE, loadOrCreateConfig } from "./config.ts";
import { createKeyboard } from "./keyboard.ts";
import { isPrivateIPv4 } from "./net.ts";
import { createDeckServer } from "./server.ts";

const serverDir = resolve(import.meta.dirname, "..");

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

function main(): void {
  const { config, created } = loadOrCreateConfig(serverDir);
  const loaded = loadButtons(serverDir);

  if (created) {
    // ÚNICA vez que el token sale por consola. Después solo vive en el archivo.
    console.log("================================================================");
    console.log(`Primer arranque: se creó ${CONFIG_FILE} con un token nuevo.`);
    console.log("Cópialo ahora en la app; no se vuelve a mostrar:");
    console.log("");
    console.log(`  ${config.token}`);
    console.log("");
    console.log("================================================================");
  }
  if (loaded.created) {
    console.log(`Se creó ${BUTTONS_FILE} a partir del ejemplo. Edítalo y reinicia.`);
  }

  const keyboard = createKeyboard();
  const server = createDeckServer({
    token: config.token,
    host: hostname(),
    buttons: loaded.buttons,
    runAction: (action) => runAction(action, { keyboard, allowShell: config.allowShell }),
    log: (line) => console.log(`[${new Date().toISOString()}] ${line}`),
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `El puerto ${config.port} ya está en uso. Cierra el otro proceso o cambia "port" en ${CONFIG_FILE}.`,
      );
    } else if (err.code === "EACCES") {
      console.error(`Sin permiso para escuchar en el puerto ${config.port}. Prueba otro puerto.`);
    } else {
      console.error(`Error del servidor: ${err.code ?? err.message}`);
    }
    process.exit(1);
  });

  // Solo IPv4: las direcciones IPv6 no pasan el filtro de red privada.
  server.listen(config.port, "0.0.0.0", () => {
    const addresses = lanAddresses();
    console.log(`MiniDeck escuchando en el puerto ${config.port} (TCP).`);
    console.log(`Direcciones en la LAN: ${addresses.length > 0 ? addresses.join(", ") : "ninguna"}`);
    console.log(
      `Botones: ${loaded.buttons.length}. Acciones shell: ${config.allowShell ? "HABILITADAS" : "deshabilitadas"}.`,
    );
  });

  const stop = (): void => {
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

try {
  main();
} catch (err) {
  console.error(`No se pudo arrancar: ${(err as Error).message}`);
  process.exit(1);
}

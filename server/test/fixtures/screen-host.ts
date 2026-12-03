// Proceso anfitrión de pruebas: arranca MiniDeck (run de src/index.ts) en una
// carpeta temporal, con una plataforma de prueba y el ffmpeg falso como
// captura. Uso: node screen-host.ts <carpeta>
//
// Por stdout sale una línea JSON {"port":N} cuando escucha. Por stdin acepta
// órdenes, una por línea:
//   sigint2  doble Ctrl+C        sigint1  un solo Ctrl+C
//   sigterm  SIGTERM             throw    error fatal sin atrapar
//   close    cierra el servidor (sin terminar el proceso)
import { createInterface } from "node:readline";
import { run } from "../../src/index.ts";
import { createWindowsPlatform } from "../../src/platform/windows.ts";
import { fakeBackend } from "../screen-helpers.ts";

const dir = process.argv[2];
if (!dir) throw new Error("falta la carpeta");

const base = createWindowsPlatform({
  account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
  runSync: () => ({ status: 0 }),
  loadRobot: () => {
    throw new Error("las pruebas no usan el teclado real");
  },
});
const backend = fakeBackend({ pidDir: dir });

const server = run({
  dir,
  platform: { ...base, createScreen: () => backend },
  // Nada de lo que imprime start (incluido el token del primer arranque) sale por stdout.
  print: (line) => {
    const found = /escuchando en el puerto (\d+)/.exec(line);
    if (found) process.stdout.write(JSON.stringify({ port: Number(found[1]) }) + "\n");
  },
  printError: () => {},
  port: 0,
  listenHost: "127.0.0.1",
  panelPort: 0,
  hostName: "equipo-de-prueba",
});

const lines = createInterface({ input: process.stdin, terminal: false });
lines.on("line", (line) => {
  switch (line.trim()) {
    case "sigint2":
      process.emit("SIGINT");
      process.emit("SIGINT");
      break;
    case "sigint1":
      process.emit("SIGINT");
      break;
    case "sigterm":
      process.emit("SIGTERM");
      break;
    case "throw":
      setTimeout(() => {
        throw new Error("fatal de prueba");
      });
      break;
    case "close":
      server.close();
      break;
  }
});

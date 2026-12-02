// Cliente de prueba: se autentica, lista los botones y opcionalmente presiona uno.
//
//   node tools/test-client.ts                 lista los botones
//   node tools/test-client.ts press <id>      presiona el botón <id>
//   opciones: --host <ip> (default 127.0.0.1)  --port <n> (default: el de la config)
//
// El token se toma de la variable MINIDECK_TOKEN o de config.local.json.
// A propósito NO se acepta como argumento: quedaría en el historial de la terminal.

import { existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { FrameParser, encodeJson } from "../src/framing.ts";

interface LocalConfig {
  token?: unknown;
  port?: unknown;
}

function readLocalConfig(): LocalConfig {
  const file = resolve(import.meta.dirname, "..", "config.local.json");
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, "utf8")) as LocalConfig;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values, positionals } = parseArgs({
  options: { host: { type: "string" }, port: { type: "string" } },
  allowPositionals: true,
});

const local = readLocalConfig();
const token = process.env.MINIDECK_TOKEN ?? local.token;
if (typeof token !== "string" || token.length === 0) {
  fail("No hay token: arranca el servidor una vez o define MINIDECK_TOKEN.");
}
const host = values.host ?? "127.0.0.1";
const port = Number(values.port ?? local.port ?? 47800);
if (!Number.isInteger(port) || port < 1 || port > 65535) fail("Puerto inválido.");

const [command, pressId] = positionals;
if (command !== undefined && command !== "list" && command !== "press") {
  fail("Uso: node tools/test-client.ts [list | press <id>] [--host <ip>] [--port <n>]");
}
if (command === "press" && !pressId) fail("Falta el id: press <id>");

interface Listed {
  id: string;
  label: string;
  color: string;
  buttons?: Listed[];
}

function list(buttons: Listed[], indent: string): void {
  for (const button of buttons) {
    console.log(`${indent}${button.id.padEnd(20)} ${button.color}  ${button.label}`);
    if (button.buttons) list(button.buttons, `${indent}  `);
  }
}

const socket = connect({ host, port });
const parser = new FrameParser();
let done = false;

const finish = (code: number): void => {
  done = true;
  clearTimeout(timer);
  socket.end();
  process.exitCode = code;
};

const timer = setTimeout(() => {
  console.error("Sin respuesta del servidor (timeout).");
  socket.destroy();
  process.exitCode = 1;
}, 10_000);

socket.on("connect", () => {
  socket.write(encodeJson({ type: "hello", token, client: "test-client", version: "0.2.0" }));
});

socket.on("data", (chunk: Buffer) => {
  parser.push(chunk);
  for (let frame = parser.next(); frame !== null; frame = parser.next()) {
    const msg = JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>;
    switch (msg.type) {
      case "welcome": {
        const profiles = msg.profiles as { name: string; buttons: Listed[] }[];
        console.log(`Conectado a "${String(msg.host)}".`);
        for (const profile of profiles) {
          console.log(`Perfil ${profile.name}:`);
          list(profile.buttons, "  ");
        }
        if (command === "press") {
          console.log(`Presionando "${pressId}"...`);
          socket.write(encodeJson({ type: "press", id: pressId }));
        } else {
          finish(0);
        }
        break;
      }
      case "progress":
        console.log(`  paso ${String(msg.step)}/${String(msg.total)}`);
        // Una multi puede durar más que el plazo general.
        timer.refresh();
        break;
      case "result":
        if (msg.ok === true) {
          console.log(`OK: "${String(msg.id)}" ejecutado.`);
          finish(0);
        } else {
          console.error(`FALLÓ: "${String(msg.id)}" → ${String(msg.error)}`);
          finish(1);
        }
        break;
      case "error":
        console.error(`El servidor respondió error: ${String(msg.error)}`);
        finish(1);
        break;
    }
  }
});

socket.on("error", (err: NodeJS.ErrnoException) => {
  clearTimeout(timer);
  console.error(`No se pudo conectar a ${host}:${port} (${err.code ?? err.message}).`);
  process.exitCode = 1;
});

socket.on("close", () => {
  clearTimeout(timer);
  if (!done && process.exitCode === undefined) {
    console.error("El servidor cerró la conexión sin responder (¿IP bloqueada o no privada?).");
    process.exitCode = 1;
  }
});

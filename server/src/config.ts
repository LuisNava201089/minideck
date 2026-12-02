import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Platform } from "./platform/index.ts";

export const DEFAULT_PORT = 47800;
export const CONFIG_FILE = "config.local.json";

export interface Config {
  port: number;
  token: string;
  allowShell: boolean;
}

export interface LoadedConfig {
  config: Config;
  /** true solo cuando el archivo (y el token) se acaban de crear. */
  created: boolean;
}

function isValidPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

/**
 * Lee config.local.json o lo crea con un token nuevo de 32 bytes aleatorios.
 * El archivo está ignorado por git (*.local.json) y se crea legible solo por
 * el usuario actual; `warn` recibe un aviso (sin el token) si eso no se pudo.
 */
export function loadOrCreateConfig(
  dir: string,
  platform: Platform,
  warn: (line: string) => void = () => {},
): LoadedConfig {
  const file = join(dir, CONFIG_FILE);

  if (!existsSync(file)) {
    const config: Config = {
      port: DEFAULT_PORT,
      token: randomBytes(32).toString("hex"),
      allowShell: false,
    };
    platform.writePrivateFile(file, JSON.stringify(config, null, 2) + "\n", warn);
    return { config, created: true };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${CONFIG_FILE} no es JSON válido`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${CONFIG_FILE} debe ser un objeto`);
  }
  const obj = raw as Record<string, unknown>;

  const token = obj.token;
  if (typeof token !== "string" || token.length < 32) {
    throw new Error(
      `${CONFIG_FILE}: falta "token" o es muy corto. Borra el archivo para generar uno nuevo.`,
    );
  }

  const port = obj.port === undefined ? DEFAULT_PORT : obj.port;
  if (!isValidPort(port)) {
    throw new Error(`${CONFIG_FILE}: "port" debe ser un entero entre 1 y 65535`);
  }

  // Estricto: solo el booleano true habilita shell. "true", 1, etc. no cuentan.
  const allowShell = obj.allowShell === true;

  return { config: { port, token, allowShell }, created: false };
}

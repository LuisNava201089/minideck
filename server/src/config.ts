import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Platform } from "./platform/index.ts";
import { SCREEN_DEFAULT_FPS, SCREEN_DEFAULT_QUALITY, SCREEN_MAX_FPS } from "./screen.ts";

export const DEFAULT_PORT = 47800;
export const CONFIG_FILE = "config.local.json";

/** Ajustes del espejo de pantalla (`screen` en el archivo). */
export interface ScreenConfig {
  /** Cuadros por segundo que se piden a la captura. */
  fps: number;
  /** Calidad del JPEG, de 1 a 100. */
  quality: number;
  /** Ejecutable de ffmpeg: un nombre del PATH o una ruta. Nunca se loguea. */
  ffmpegPath: string;
}

export const DEFAULT_SCREEN: ScreenConfig = {
  fps: SCREEN_DEFAULT_FPS,
  quality: SCREEN_DEFAULT_QUALITY,
  ffmpegPath: "ffmpeg",
};

export interface Config {
  port: number;
  token: string;
  allowShell: boolean;
  /** Con false, nadie puede pedir el espejo de pantalla. */
  allowScreen: boolean;
  screen: ScreenConfig;
}

export interface LoadedConfig {
  config: Config;
  /** true solo cuando el archivo (y el token) se acaban de crear. */
  created: boolean;
}

function isIntBetween(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/** Valida `screen`. Los errores nombran el campo, nunca su contenido. */
function parseScreen(raw: unknown): ScreenConfig {
  if (raw === undefined) return { ...DEFAULT_SCREEN };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${CONFIG_FILE}: "screen" debe ser un objeto`);
  }
  const { fps = DEFAULT_SCREEN.fps, quality = DEFAULT_SCREEN.quality, ffmpegPath = DEFAULT_SCREEN.ffmpegPath } =
    raw as Record<string, unknown>;
  if (!isIntBetween(fps, 1, SCREEN_MAX_FPS)) {
    throw new Error(`${CONFIG_FILE}: "screen.fps" debe ser un entero entre 1 y ${SCREEN_MAX_FPS}`);
  }
  if (!isIntBetween(quality, 1, 100)) {
    throw new Error(`${CONFIG_FILE}: "screen.quality" debe ser un entero entre 1 y 100`);
  }
  if (typeof ffmpegPath !== "string" || ffmpegPath.length === 0 || ffmpegPath.length > 1024) {
    throw new Error(`${CONFIG_FILE}: "screen.ffmpegPath" debe ser un texto (nombre o ruta de ffmpeg)`);
  }
  return { fps, quality, ffmpegPath };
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
      allowScreen: true,
      screen: { ...DEFAULT_SCREEN },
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

  // Por defecto habilitado; solo el booleano false lo apaga. Otro tipo es un
  // error: un "false" entre comillas no debe dejarlo encendido sin avisar.
  const allowScreen = obj.allowScreen === undefined ? true : obj.allowScreen;
  if (typeof allowScreen !== "boolean") {
    throw new Error(`${CONFIG_FILE}: "allowScreen" debe ser true o false`);
  }

  return { config: { port, token, allowShell, allowScreen, screen: parseScreen(obj.screen) }, created: false };
}

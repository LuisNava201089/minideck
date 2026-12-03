import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_FILE, migrationPending } from "./data-files.ts";
import { fileStep } from "./errors.ts";
import type { Platform } from "./platform/index.ts";
import {
  SCREEN_DEFAULT_FPS,
  SCREEN_DEFAULT_QUALITY,
  SCREEN_H264_FPS,
  SCREEN_H264_HEIGHT,
  SCREEN_H264_MAX_FPS,
  SCREEN_H264_MAX_KBPS,
  SCREEN_H264_MAX_SIDE,
  SCREEN_H264_MIN_KBPS,
  SCREEN_H264_MIN_SIDE,
  SCREEN_H264_WIDTH,
  SCREEN_MAX_FPS,
} from "./screen.ts";
import type { H264Settings } from "./screen.ts";

export const DEFAULT_PORT = 47800;
/** Panel de configuración: solo en 127.0.0.1. */
export const DEFAULT_PANEL_PORT = 47801;
export { CONFIG_FILE };

/** Ajustes del espejo de pantalla (`screen` en el archivo). */
export interface ScreenConfig {
  /** Cuadros por segundo del JPEG. */
  fps: number;
  /** Calidad del JPEG, de 1 a 100. */
  quality: number;
  /** Ejecutable de ffmpeg: un nombre del PATH o una ruta. Nunca se loguea. */
  ffmpegPath: string;
  /** Espejo en H.264: caja de salida, fps y bitrate (sin él, 8000 kbit/s hasta 30 fps y 12000 por encima). */
  h264: H264Settings;
}

export const DEFAULT_H264: H264Settings = {
  width: SCREEN_H264_WIDTH,
  height: SCREEN_H264_HEIGHT,
  fps: SCREEN_H264_FPS,
};

export const DEFAULT_SCREEN: ScreenConfig = {
  fps: SCREEN_DEFAULT_FPS,
  quality: SCREEN_DEFAULT_QUALITY,
  ffmpegPath: "ffmpeg",
  h264: { ...DEFAULT_H264 },
};

export interface Config {
  port: number;
  token: string;
  allowShell: boolean;
  /** Con false, nadie puede pedir el espejo de pantalla. */
  allowScreen: boolean;
  screen: ScreenConfig;
  /** Con false no se abre el panel de configuración. */
  panel: boolean;
  /** Puerto del panel (siempre en 127.0.0.1). */
  panelPort: number;
}

export interface LoadedConfig {
  config: Config;
  /** true solo cuando el archivo (y el token) se acaban de crear. */
  created: boolean;
}

function isIntBetween(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/** Valida `screen.h264`. */
function parseH264(raw: unknown): H264Settings {
  if (raw === undefined) return { ...DEFAULT_H264 };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${CONFIG_FILE}: "screen.h264" debe ser un objeto`);
  }
  const { width = DEFAULT_H264.width, height = DEFAULT_H264.height, fps = DEFAULT_H264.fps, bitrateKbps } =
    raw as Record<string, unknown>;
  for (const [name, side] of [["width", width], ["height", height]] as const) {
    if (!isIntBetween(side, SCREEN_H264_MIN_SIDE, SCREEN_H264_MAX_SIDE) || side % 2 !== 0) {
      throw new Error(
        `${CONFIG_FILE}: "screen.h264.${name}" debe ser un entero par entre ${SCREEN_H264_MIN_SIDE} y ${SCREEN_H264_MAX_SIDE}`,
      );
    }
  }
  if (!isIntBetween(fps, 1, SCREEN_H264_MAX_FPS)) {
    throw new Error(`${CONFIG_FILE}: "screen.h264.fps" debe ser un entero entre 1 y ${SCREEN_H264_MAX_FPS}`);
  }
  const settings: H264Settings = { width: width as number, height: height as number, fps };
  if (bitrateKbps !== undefined) {
    if (!isIntBetween(bitrateKbps, SCREEN_H264_MIN_KBPS, SCREEN_H264_MAX_KBPS)) {
      throw new Error(
        `${CONFIG_FILE}: "screen.h264.bitrateKbps" debe ser un entero entre ${SCREEN_H264_MIN_KBPS} y ${SCREEN_H264_MAX_KBPS}`,
      );
    }
    settings.bitrateKbps = bitrateKbps;
  }
  return settings;
}

/** Valida `screen`. Los errores nombran el campo, nunca su contenido. */
function parseScreen(raw: unknown): ScreenConfig {
  if (raw === undefined) return { ...DEFAULT_SCREEN, h264: { ...DEFAULT_H264 } };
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
  return { fps, quality, ffmpegPath, h264: parseH264((raw as Record<string, unknown>).h264) };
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

  // Una migración a medias: nunca se genera un token (dejaría al iPad desemparejado).
  if (migrationPending(dir, lstatSync, join)) {
    throw new Error(MIGRATION_PENDING);
  }

  if (!existsSync(file)) {
    const config: Config = {
      port: DEFAULT_PORT,
      token: randomBytes(32).toString("hex"),
      allowShell: false,
      allowScreen: true,
      screen: { ...DEFAULT_SCREEN, h264: { ...DEFAULT_H264 } },
      panel: true,
      panelPort: DEFAULT_PANEL_PORT,
    };
    fileStep("crear", CONFIG_FILE, () => platform.writePrivateFile(file, JSON.stringify(config, null, 2) + "\n", warn));
    return { config, created: true };
  }

  const text = fileStep("leer", CONFIG_FILE, () => readFileSync(file, "utf8"));
  return { config: parseConfig(text), created: false };
}

/** Qué decir si hay una migración a medias en la carpeta de datos. */
export const MIGRATION_PENDING =
  "Hay una migración a medias en la carpeta de datos: no se arranca ni se crea ningún token. " +
  "Vuelve a correr la migración (--data-dir <destino> --migrate-from <carpeta server del repo>) y después arranca MiniDeck.";

/**
 * Valida el texto de config.local.json sin tocar el disco. Los errores
 * nombran el campo, nunca su contenido.
 */
export function parseConfig(text: string): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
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

  // Igual que allowScreen: encendido salvo el booleano false.
  const panel = obj.panel === undefined ? true : obj.panel;
  if (typeof panel !== "boolean") {
    throw new Error(`${CONFIG_FILE}: "panel" debe ser true o false`);
  }
  // Sin panelPort, uno que no choque con "port" (alguien pudo elegir el 47801 para el deck).
  const fallbackPanelPort = port === DEFAULT_PANEL_PORT ? DEFAULT_PANEL_PORT + 1 : DEFAULT_PANEL_PORT;
  const panelPort = obj.panelPort === undefined ? fallbackPanelPort : obj.panelPort;
  if (!isValidPort(panelPort) || panelPort === port) {
    throw new Error(`${CONFIG_FILE}: "panelPort" debe ser un entero entre 1 y 65535, distinto de "port"`);
  }

  return { port, token, allowShell, allowScreen, screen: parseScreen(obj.screen), panel, panelPort };
}

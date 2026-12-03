// Contrato de la captura de pantalla. Cada plataforma entrega un ScreenBackend.

export type ScreenErrorCode =
  /** El sistema no tiene captura implementada. */
  | "screen_unsupported"
  /** No se encontró el ejecutable de ffmpeg. */
  | "ffmpeg_missing"
  /** ffmpeg no arrancó, murió o no pudo abrir la pantalla. */
  | "capture_failed"
  /** Ese monitor no está en la lista. */
  | "no_monitor"
  /** El servidor se está cerrando. */
  | "capture_stopped";

/** El mensaje nunca lleva rutas ni salida de ffmpeg: se puede loguear. */
export class ScreenError extends Error {
  code: ScreenErrorCode;

  constructor(code: ScreenErrorCode, message: string) {
    super(message);
    this.name = "ScreenError";
    this.code = code;
  }
}

export interface Monitor {
  /** El mismo índice que se manda en `screen {action:"start", monitor}`. */
  index: number;
  name: string;
  /** Resolución real del monitor, en píxeles. */
  width: number;
  height: number;
}

/** Cómo viaja la imagen: JPEGs sueltos o un stream H.264. */
export type ScreenCodec = "jpeg" | "h264";

export interface CaptureRequest {
  monitor: number;
  fps: number;
  /** 1 (peor) a 100 (mejor). Solo JPEG. */
  quality: number;
  /** Por defecto JPEG. */
  codec?: ScreenCodec;
  /** Bitrate del H.264, en kbit/s. */
  bitrateKbps?: number;
  /** La imagen se achica hasta caber aquí, sin deformarse. Nunca se agranda. */
  maxWidth: number;
  maxHeight: number;
}

/** Programa y argumentos. Nunca pasa por un shell. */
export interface CaptureCommand {
  command: string;
  args: string[];
}

export interface ScreenBackend {
  /** Sondea los monitores que se pueden capturar. Falla con ScreenError. */
  listMonitors(): Promise<Monitor[]>;
  /**
   * Cómo lanzar la captura. Con JPEG el programa debe escribir JPEGs
   * completos, uno tras otro, por su salida estándar. Con H.264, un stream
   * Annex-B con un AUD al principio de cada cuadro, sin B-frames, un IDR por
   * segundo y SPS/PPS en cada IDR. Lanza ScreenError si no se puede.
   */
  captureCommand(request: CaptureRequest): CaptureCommand;
}

export interface ScreenOptions {
  /** Ejecutable de ffmpeg: un nombre que esté en el PATH o una ruta. */
  ffmpegPath: string;
}

export function unsupportedScreen(system: string): ScreenBackend {
  const error = (): ScreenError =>
    new ScreenError("screen_unsupported", `el espejo de pantalla no está implementado en ${system}`);
  return {
    listMonitors: () => Promise.reject(error()),
    captureCommand: () => {
      throw error();
    },
  };
}

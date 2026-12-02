// Captura de pantalla en Windows: ffmpeg con ddagrab (Desktop Duplication API).
import { execFile } from "node:child_process";
import { ScreenError } from "./screen.ts";
import type { CaptureRequest, Monitor, ScreenBackend, ScreenOptions } from "./screen.ts";

/** Cuántas salidas se sondean como mucho. */
export const MAX_PROBED_MONITORS = 8;
/** Plazo de cada sondeo. */
export const PROBE_TIMEOUT_MS = 8000;

export interface ProbeResult {
  /** "missing": no existe el ejecutable. */
  outcome: "ok" | "failed" | "missing";
  /** Lo que ffmpeg escribió por stderr. Nunca se loguea ni sale del servidor. */
  stderr: string;
}

/** Ejecuta ffmpeg y espera a que termine. Siempre con array de argumentos. */
export type ProbeRunner = (command: string, args: string[]) => Promise<ProbeResult>;

export interface WindowsScreenDeps extends ScreenOptions {
  run?: ProbeRunner;
}

const defaultRun: ProbeRunner = (command, args) =>
  new Promise((resolve) => {
    execFile(
      command,
      args,
      { windowsHide: true, timeout: PROBE_TIMEOUT_MS, encoding: "utf8", maxBuffer: 256 * 1024 },
      (error, _stdout, stderr) => {
        if (!error) resolve({ outcome: "ok", stderr });
        else resolve({ outcome: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "failed", stderr });
      },
    );
  });

/** Calidad 1–100 a la escala de mjpeg: 31 (peor) a 2 (mejor). */
export function mjpegQscale(quality: number): number {
  const clamped = Math.min(100, Math.max(1, quality));
  return Math.round(31 - ((clamped - 1) * 29) / 99);
}

/** La resolución que ffmpeg informa para la entrada ("Stream #0:0: Video: …, 2560x1440"). */
export function parseProbe(stderr: string): { width: number; height: number } | null {
  const found = /Stream #0:0[^\n]*Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/.exec(stderr);
  if (!found) return null;
  return { width: Number(found[1]), height: Number(found[2]) };
}

export function createWindowsScreen(deps: WindowsScreenDeps): ScreenBackend {
  const run = deps.run ?? defaultRun;
  return {
    async listMonitors() {
      const monitors: Monitor[] = [];
      // ffmpeg no lista las salidas de ddagrab: se abre cada índice un frame.
      // Así el índice y la resolución son exactamente los que usará la captura.
      const probe = async (index: number): Promise<{ width: number; height: number } | null> => {
        const result = await run(deps.ffmpegPath, [
          "-hide_banner",
          "-nostdin",
          "-f",
          "lavfi",
          "-i",
          // 30 fps: el único cuadro que se pide sale enseguida (~0,3 s por monitor).
          `ddagrab=output_idx=${index}:framerate=30`,
          "-frames:v",
          "1",
          "-f",
          "null",
          "-",
        ]);
        if (result.outcome === "missing") {
          throw new ScreenError("ffmpeg_missing", "no se encontró ffmpeg");
        }
        return result.outcome === "ok" ? parseProbe(result.stderr) : null;
      };
      for (let index = 0; index < MAX_PROBED_MONITORS; index++) {
        let size = await probe(index);
        // La primera pantalla existe siempre: si falla, suele ser pasajero
        // (escritorio seguro, equipo muy ocupado). Se prueba una vez más.
        if (!size && index === 0) size = await probe(index);
        // El primer índice que falla marca el final de la lista.
        if (!size) break;
        monitors.push({ index, name: `Pantalla ${index + 1}`, ...size });
      }
      if (monitors.length === 0) {
        throw new ScreenError("capture_failed", "ffmpeg no pudo abrir ninguna pantalla");
      }
      return monitors;
    },
    captureCommand(request: CaptureRequest) {
      const { monitor, fps, maxWidth, maxHeight } = request;
      // min(): la imagen nunca se agranda. Lados pares: lo exige el JPEG 4:2:0.
      const scale =
        `scale=w='min(${maxWidth},iw)':h='min(${maxHeight},ih)'` +
        ":force_original_aspect_ratio=decrease:force_divisible_by=2";
      return {
        command: deps.ffmpegPath,
        args: [
          "-hide_banner",
          "-loglevel",
          "error",
          "-nostdin",
          "-f",
          "lavfi",
          "-i",
          `ddagrab=output_idx=${monitor}:framerate=${fps}`,
          "-vf",
          `hwdownload,format=bgra,${scale},format=yuvj420p`,
          "-c:v",
          "mjpeg",
          "-q:v",
          String(mjpegQscale(request.quality)),
          "-f",
          "image2pipe",
          "-",
        ],
      };
    },
  };
}

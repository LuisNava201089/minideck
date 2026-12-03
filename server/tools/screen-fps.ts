// Mide el espejo de pantalla en este equipo, sin servidor ni red: lista los
// monitores y cuenta los cuadros que entrega la captura real durante unos segundos.
//
//   node tools/screen-fps.ts                    monitor 0, 5 segundos, JPEG
//   node tools/screen-fps.ts --monitor 1 --seconds 10 --fps 15 --quality 80
//   node tools/screen-fps.ts --codec h264       H.264 a 1440x1080, 30 fps
//   node tools/screen-fps.ts --codec h264 --fps 60 --width 1280 --height 960 --kbps 12000
//
// No guarda ni muestra ninguna imagen: solo cuenta cuadros y bytes.

import { parseArgs } from "node:util";
import { currentPlatform } from "../src/platform/index.ts";
import {
  H264_FLAG_KEYFRAME,
  H264_HEADER_SIZE,
  SCREEN_DEFAULT_FPS,
  SCREEN_DEFAULT_QUALITY,
  SCREEN_H264_FPS,
  ScreenHub,
  screenErrorCode,
} from "../src/screen.ts";

const { values } = parseArgs({
  options: {
    monitor: { type: "string" },
    seconds: { type: "string" },
    fps: { type: "string" },
    quality: { type: "string" },
    ffmpeg: { type: "string" },
    codec: { type: "string" },
    width: { type: "string" },
    height: { type: "string" },
    kbps: { type: "string" },
  },
});
const h264 = values.codec === "h264";
const monitor = Number(values.monitor ?? 0);
const seconds = Number(values.seconds ?? 5);
const fps = Number(values.fps ?? (h264 ? SCREEN_H264_FPS : SCREEN_DEFAULT_FPS));
const quality = Number(values.quality ?? SCREEN_DEFAULT_QUALITY);

const hub = new ScreenHub({
  backend: currentPlatform().createScreen({ ffmpegPath: values.ffmpeg ?? "ffmpeg" }),
  fps,
  quality,
  h264: values.kbps === undefined ? {} : { bitrateKbps: Number(values.kbps) },
});
process.on("exit", () => hub.stop());

try {
  const monitors = await hub.list();
  console.log("Monitores:");
  for (const m of monitors) console.log(`  ${m.index}: ${m.name} (${m.width}x${m.height})`);
} catch (err) {
  console.error(`No se pudo listar los monitores: ${screenErrorCode(err)}`);
  process.exit(1);
}

let frames = 0;
let bytes = 0;
let biggest = 0;
let keyframes = 0;
let keyframeBytes = 0;
let size = "";
let format = "jpeg";
let firstAt = 0;
let lastAt = 0;
const startedAt = performance.now();

const count = (length: number): void => {
  lastAt = performance.now();
  if (frames === 0) firstAt = lastAt;
  frames++;
  bytes += length;
  biggest = Math.max(biggest, length);
};

hub.subscribe(
  {
    frame(jpeg) {
      count(jpeg.length);
    },
    video(payload) {
      count(payload.length - H264_HEADER_SIZE);
      if ((payload.readUInt8(0) & H264_FLAG_KEYFRAME) !== 0) {
        keyframes++;
        keyframeBytes += payload.length - H264_HEADER_SIZE;
      }
    },
    backlog: () => 0,
    state(state) {
      if (state.active) {
        if (state.width > 0) size = `${state.width}x${state.height}`;
        format = state.codec ?? "jpeg";
        if (state.fallback) console.log(`H.264 no disponible (${state.fallback}): se mide el JPEG de respaldo`);
        return;
      }
      if (state.error && state.error !== "capture_stopped") {
        console.error(`La captura falló: ${state.error}`);
        process.exit(1);
      }
    },
  },
  h264
    ? {
        monitor,
        codec: "h264",
        fps,
        ...(values.width === undefined ? {} : { width: Number(values.width) }),
        ...(values.height === undefined ? {} : { height: Number(values.height) }),
      }
    : { monitor },
);

setTimeout(() => {
  hub.stop();
  if (frames < 2) {
    console.error("No llegaron cuadros.");
    process.exit(1);
  }
  const span = (lastAt - firstAt) / 1000;
  const kb = (n: number): string => (n / 1024).toFixed(0);
  if (format === "h264") {
    console.log(`Monitor ${monitor}, H.264, pedido ${fps} fps, caja ${size}`);
  } else {
    console.log(`Monitor ${monitor}, JPEG, pedido ${fps} fps, calidad ${quality}, imagen ${size}`);
  }
  console.log(`  primer cuadro a los ${Math.round(firstAt - startedAt)} ms`);
  console.log(`  ${frames} cuadros en ${span.toFixed(1)} s = ${((frames - 1) / span).toFixed(1)} fps`);
  console.log(`  ${kb(bytes / frames)} KB por cuadro (máx ${kb(biggest)} KB), ${kb(bytes / span)} KB/s`);
  if (format === "h264") {
    console.log(`  ${Math.round((bytes * 8) / span / 1000)} kbit/s medidos`);
    if (keyframes > 0) console.log(`  ${keyframes} keyframes, ${kb(keyframeBytes / keyframes)} KB cada uno en promedio`);
  }
  process.exit(0);
}, seconds * 1000);

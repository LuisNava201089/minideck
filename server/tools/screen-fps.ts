// Mide el espejo de pantalla en este equipo, sin servidor ni red: lista los
// monitores y cuenta los cuadros que entrega la captura real durante unos segundos.
//
//   node tools/screen-fps.ts                    monitor 0, 5 segundos
//   node tools/screen-fps.ts --monitor 1 --seconds 10 --fps 15 --quality 80
//
// No guarda ni muestra ninguna imagen: solo cuenta cuadros y bytes.

import { parseArgs } from "node:util";
import { currentPlatform } from "../src/platform/index.ts";
import { SCREEN_DEFAULT_FPS, SCREEN_DEFAULT_QUALITY, ScreenHub, screenErrorCode } from "../src/screen.ts";

const { values } = parseArgs({
  options: {
    monitor: { type: "string" },
    seconds: { type: "string" },
    fps: { type: "string" },
    quality: { type: "string" },
    ffmpeg: { type: "string" },
  },
});
const monitor = Number(values.monitor ?? 0);
const seconds = Number(values.seconds ?? 5);
const fps = Number(values.fps ?? SCREEN_DEFAULT_FPS);
const quality = Number(values.quality ?? SCREEN_DEFAULT_QUALITY);

const hub = new ScreenHub({
  backend: currentPlatform().createScreen({ ffmpegPath: values.ffmpeg ?? "ffmpeg" }),
  fps,
  quality,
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
let size = "";
let firstAt = 0;
let lastAt = 0;
const startedAt = performance.now();

hub.subscribe(
  {
    frame(jpeg) {
      lastAt = performance.now();
      if (frames === 0) firstAt = lastAt;
      frames++;
      bytes += jpeg.length;
      biggest = Math.max(biggest, jpeg.length);
    },
    state(state) {
      if (state.active) {
        if (state.width > 0) size = `${state.width}x${state.height}`;
        return;
      }
      if (state.error && state.error !== "capture_stopped") {
        console.error(`La captura falló: ${state.error}`);
        process.exit(1);
      }
    },
  },
  { monitor },
);

setTimeout(() => {
  hub.stop();
  if (frames < 2) {
    console.error("No llegaron cuadros.");
    process.exit(1);
  }
  const span = (lastAt - firstAt) / 1000;
  const kb = (n: number): string => (n / 1024).toFixed(0);
  console.log(`Monitor ${monitor}, pedido ${fps} fps, calidad ${quality}, imagen ${size}`);
  console.log(`  primer cuadro a los ${Math.round(firstAt - startedAt)} ms`);
  console.log(`  ${frames} cuadros en ${span.toFixed(1)} s = ${((frames - 1) / span).toFixed(1)} fps`);
  console.log(`  ${kb(bytes / frames)} KB por cuadro (máx ${kb(biggest)} KB), ${kb(bytes / span)} KB/s`);
  process.exit(0);
}, seconds * 1000);

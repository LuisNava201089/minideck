// ffmpeg de mentira para las pruebas del espejo. Escribe por stdout lo que le
// pida --mode, igual que haría ffmpeg con image2pipe:
//
//   frames   JPEGs falsos seguidos, a --fps (default)
//   die      --die-after cuadros y termina con código 1
//   silent   no escribe nada y sigue vivo
//   garbage  solo bytes sin forma de JPEG, sin parar
//   mixed    basura, un JPEG válido, basura, otro… (los válidos deben llegar)
//   giant    un "JPEG" de --giant bytes (pasa el tope) y después cuadros normales
//   split    cada JPEG partido en trozos de 7 bytes (marcadores cortados al medio)
//
// Con --codec h264 (lo que pide el hub para el espejo H.264) escribe el stream
// de test/fixtures/sample.h264 (30 unidades de acceso, IDR en 0, 10 y 20) unidad
// por unidad, a --fps y en bucle:
//
//   play     (default) las 30 unidades, una y otra vez
//   die      termina enseguida con código 1 sin escribir nada (NVENC ocupado)
//   crash    escribe --die-after unidades y termina con código 1
//   nokey    solo las unidades que no son IDR: nunca hay keyframe
//   silent   no escribe nada y sigue vivo
//
// --bloat <bytes>: a cada unidad le agrega un NAL de relleno (tipo 12) de ese
// tamaño, para llenar los buffers del socket sin un bitrate real.
//
// --pidfile <ruta>: escribe ahí su pid al arrancar (para comprobar que murió).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AnnexBSplitter, analyzeUnit } from "../../src/h264.ts";
import { fakeJpeg } from "./fake-jpeg.ts";

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && at + 1 < process.argv.length ? (process.argv[at + 1] as string) : fallback;
}

const mode = arg("mode", "frames");
const monitor = Number(arg("monitor", "0"));
const fps = Number(arg("fps", "15"));
const size = Number(arg("size", "2048"));
const width = Number(arg("width", "640"));
const height = Number(arg("height", "360"));
const dieAfter = Number(arg("die-after", "3"));
const giant = Number(arg("giant", String(3 * 1024 * 1024)));
const pidfile = arg("pidfile", "");
const codec = arg("codec", "jpeg");
const bloat = Number(arg("bloat", "0"));

if (pidfile) writeFileSync(pidfile, String(process.pid));

// Si quien lee se va, este proceso también (igual que ffmpeg con el pipe roto).
process.stdout.on("error", () => process.exit(0));

let seq = 0;
const next = (): Buffer => fakeJpeg({ monitor, seq: seq++, width, height }, size);
/** Bytes que nunca forman un inicio de JPEG (no hay ningún FF). */
const junk = (bytes: number): Buffer => Buffer.alloc(bytes, 0x55);

function tick(): void {
  switch (mode) {
    case "silent":
      return;
    case "garbage":
      process.stdout.write(junk(4096));
      return;
    case "mixed":
      process.stdout.write(junk(777));
      // Un inicio de JPEG seguido de basura con fin: tiene marcadores pero no cabecera.
      process.stdout.write(Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x11, 0x22, 0xff, 0xd9]));
      process.stdout.write(next());
      return;
    case "giant":
      if (seq === 0) {
        process.stdout.write(fakeJpeg({ monitor, seq: seq++, width, height }, giant));
        return;
      }
      process.stdout.write(next());
      return;
    case "split": {
      const jpeg = next();
      for (let at = 0; at < jpeg.length; at += 7) process.stdout.write(jpeg.subarray(at, at + 7));
      return;
    }
    case "die":
      if (seq >= dieAfter) process.exit(1);
      process.stdout.write(next());
      return;
    default:
      process.stdout.write(next());
  }
}

/** Las unidades de acceso de sample.h264, cada una con su AUD al principio. */
function sampleUnits(): Buffer[] {
  const units: Buffer[] = [];
  const splitter = new AnnexBSplitter(Number.MAX_SAFE_INTEGER, (unit) => units.push(unit.data));
  splitter.push(readFileSync(join(import.meta.dirname, "sample.h264")));
  // La última unidad sale cuando empieza otra: un AUD suelto la completa.
  splitter.push(Buffer.from([0, 0, 0, 1, 0x09, 0x10]));
  return units;
}

function runH264(): void {
  if (mode === "die") process.exit(1);
  let units = sampleUnits();
  if (mode === "nokey") units = units.filter((unit) => !analyzeUnit(unit).idr);
  const filler = bloat > 0 ? Buffer.concat([Buffer.from([0, 0, 0, 1, 0x0c]), Buffer.alloc(bloat, 0x55)]) : null;
  let written = 0;
  const tickH264 = (): void => {
    if (mode === "silent") return;
    if (mode === "crash" && written >= dieAfter) process.exit(1);
    const unit = units[written % units.length] as Buffer;
    written++;
    process.stdout.write(filler ? Buffer.concat([unit, filler]) : unit);
  };
  setInterval(tickH264, Math.max(1, Math.round(1000 / fps)));
  tickH264();
}

if (codec === "h264") runH264();
else {
  setInterval(tick, Math.max(1, Math.round(1000 / fps)));
  tick();
}

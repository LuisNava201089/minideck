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
// --pidfile <ruta>: escribe ahí su pid al arrancar (para comprobar que murió).
import { writeFileSync } from "node:fs";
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

setInterval(tick, Math.max(1, Math.round(1000 / fps)));
tick();

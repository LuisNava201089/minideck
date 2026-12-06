// PNG de prueba armados a mano (firma, IHDR, IDAT, IEND con su CRC) y firmas
// de otros formatos. Fuera de test/fixtures: ahí solo va lo que se ejecuta.
import { crc32, deflateSync } from "node:zlib";

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function chunk(type: string, data: Buffer, crc?: number): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc ?? crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

export interface PngSpec {
  width?: number;
  height?: number;
  bitDepth?: number;
  colorType?: number;
  /** Bytes del IHDR tal cual (para un IHDR de largo falso). */
  ihdrData?: Buffer;
  /** CRC del IHDR a la fuerza. */
  ihdrCrc?: number;
  /** Sin IEND. */
  noEnd?: boolean;
  /** Bytes de relleno en un chunk tEXt (crece el archivo). */
  noise?: number;
}

/** PNG RGBA (por defecto) de `width`×`height`, válido salvo que el spec diga otra cosa. */
export function makePng(spec: PngSpec = {}): Buffer {
  const width = spec.width ?? 16;
  const height = spec.height ?? 16;
  const bitDepth = spec.bitDepth ?? 8;
  const colorType = spec.colorType ?? 6;
  const ihdr = spec.ihdrData ?? Buffer.alloc(13);
  if (!spec.ihdrData) {
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = bitDepth;
    ihdr[9] = colorType;
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  // Para tamaños falsos enormes no se arma la imagen entera: basta con unas filas.
  const rows = Math.min(height, 4);
  const raw = Buffer.alloc(rows * (1 + Math.min(width, 64) * channels));
  const parts = [PNG_SIGNATURE, chunk("IHDR", ihdr, spec.ihdrCrc), chunk("IDAT", deflateSync(raw))];
  if (spec.noise) parts.push(chunk("tEXt", Buffer.alloc(spec.noise, 0x61)));
  if (!spec.noEnd) parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

export const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);
export const ICO_BYTES = Buffer.concat([Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]), Buffer.alloc(60, 2)]);
export const GIF_BYTES = Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.alloc(60, 3)]);
export const BMP_BYTES = Buffer.concat([Buffer.from("BM", "latin1"), Buffer.alloc(60, 4)]);
export const HTML_BYTES = Buffer.from("<!doctype html><title>no es una imagen</title>", "utf8");

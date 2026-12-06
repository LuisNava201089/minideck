// Validación de las imágenes de los botones. Al iPad solo llega un PNG que
// pasa checkPng con ok: true: firma, IHDR primero (13 bytes, CRC correcto,
// valores válidos), todos los chunks completos y con CRC, al menos un IDAT,
// IEND al final y nada después. Como mucho 256×256 y 256 KB.
// No decodifica la imagen: eso lo hace el iPad (UIImage) con un archivo ya acotado.
import { crc32 } from "node:zlib";

export const MAX_ICON_BYTES = 256 * 1024;
export const MAX_ICON_SIDE = 256;

export type ImageKind = "png" | "ico" | "jpeg" | "gif" | "bmp";

export type PngCheck = { ok: true; width: number; height: number } | { ok: false; reason: "invalid" | "too_large" };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return bytes.length >= prefix.length && prefix.every((value, i) => bytes[i] === value);
}

/** Formato por la firma de los primeros bytes. null si no es ninguno de los aceptados. */
export function sniffImage(bytes: Uint8Array): ImageKind | null {
  if (startsWith(bytes, PNG_SIGNATURE)) return "png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return "gif";
  if (startsWith(bytes, [0x42, 0x4d])) return "bmp";
  // ICO: reservado 0, tipo 1, y al menos una imagen.
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00]) && bytes.length >= 6 && (bytes[4]! | (bytes[5]! << 8)) > 0) return "ico";
  return null;
}

/** Profundidades válidas para cada tipo de color (PNG 1.2, tabla 11.1). */
const DEPTHS: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

const INVALID: PngCheck = { ok: false, reason: "invalid" };

/**
 * Valida la estructura del PNG. "too_large": bien formado pero más grande
 * que el tope (se puede convertir); "invalid": cualquier otra cosa.
 */
export function checkPng(bytes: Uint8Array): PngCheck {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!startsWith(buf, PNG_SIGNATURE)) return INVALID;
  let at = PNG_SIGNATURE.length;
  let first = true;
  let width = 0;
  let height = 0;
  let sawData = false;
  while (at + 12 <= buf.length) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString("latin1", at + 4, at + 8);
    const end = at + 12 + length;
    // Largo imposible (más allá del archivo o fuera del rango de PNG).
    if (length > 0x7fffffff || end > buf.length) return INVALID;
    if (!/^[A-Za-z]{4}$/.test(type)) return INVALID;
    const crc = buf.readUInt32BE(at + 8 + length);
    if (crc32(buf.subarray(at + 4, at + 8 + length)) !== crc) return INVALID;
    const data = buf.subarray(at + 8, at + 8 + length);
    if (first) {
      if (type !== "IHDR" || length !== 13) return INVALID;
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const depth = data[8]!;
      const colorType = data[9]!;
      if (width === 0 || height === 0 || width > 0x7fffffff || height > 0x7fffffff) return INVALID;
      if (!(DEPTHS[colorType] ?? []).includes(depth)) return INVALID;
      if (data[10] !== 0 || data[11] !== 0 || (data[12] !== 0 && data[12] !== 1)) return INVALID;
      first = false;
    } else if (type === "IHDR") {
      return INVALID;
    }
    if (type === "IDAT") sawData = true;
    at = end;
    if (type === "IEND") {
      // IEND vacío, después de algún IDAT, y nada detrás.
      if (length !== 0 || !sawData || at !== buf.length) return INVALID;
      if (buf.length > MAX_ICON_BYTES || width > MAX_ICON_SIDE || height > MAX_ICON_SIDE) {
        return { ok: false, reason: "too_large" };
      }
      return { ok: true, width, height };
    }
  }
  return INVALID;
}

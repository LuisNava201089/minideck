// Validación de PNG (firma + IHDR + chunks) y reconocimiento de formato por
// firma. Al iPad solo llega lo que pasa checkPng con ok: true.
import { describe, expect, it } from "vitest";
import { MAX_ICON_BYTES, checkPng, sniffImage } from "../src/png.ts";
import { BMP_BYTES, GIF_BYTES, HTML_BYTES, ICO_BYTES, JPEG_BYTES, PNG_SIGNATURE, chunk, makePng } from "./png-helpers.ts";

describe("checkPng", () => {
  it("un PNG válido pasa con su tamaño", () => {
    expect(checkPng(makePng({ width: 16, height: 16 }))).toEqual({ ok: true, width: 16, height: 16 });
    expect(checkPng(makePng({ width: 256, height: 128 }))).toEqual({ ok: true, width: 256, height: 128 });
    for (const [colorType, bitDepth] of [[0, 1], [0, 16], [2, 8], [3, 4], [4, 8], [6, 16]] as const) {
      expect(checkPng(makePng({ colorType, bitDepth })).ok, `${colorType}/${bitDepth}`).toBe(true);
    }
  });

  it("firma mala, vacío o truncado: inválido", () => {
    const good = makePng();
    const badSig = Buffer.from(good);
    badSig[1] = 0x51;
    for (const [label, bytes] of [
      ["firma", badSig],
      ["vacío", Buffer.alloc(0)],
      ["solo firma", PNG_SIGNATURE],
      ["truncado", good.subarray(0, good.length - 6)],
      ["jpeg", JPEG_BYTES],
      ["html", HTML_BYTES],
    ] as const) {
      expect(checkPng(bytes), label).toEqual({ ok: false, reason: "invalid" });
    }
  });

  it("IHDR falso: largo distinto de 13, CRC malo, ancho 0, tipo de color o profundidad inválidos", () => {
    const cases: [string, Buffer][] = [
      ["largo 12", makePng({ ihdrData: Buffer.alloc(12) })],
      ["largo 14", makePng({ ihdrData: Buffer.concat([makeIhdr(16, 16), Buffer.alloc(1)]) })],
      ["CRC", makePng({ ihdrCrc: 0x12345678 })],
      ["ancho 0", makePng({ width: 0 })],
      ["alto 0", makePng({ height: 0 })],
      ["tipo de color 5", makePng({ colorType: 5 })],
      ["rgb de 4 bits", makePng({ colorType: 2, bitDepth: 4 })],
      ["paleta de 16 bits", makePng({ colorType: 3, bitDepth: 16 })],
      ["compresión 1", makePng({ ihdrData: makeIhdr(16, 16, { compression: 1 }) })],
      ["entrelazado 2", makePng({ ihdrData: makeIhdr(16, 16, { interlace: 2 }) })],
      ["primer chunk no es IHDR", Buffer.concat([PNG_SIGNATURE, chunk("IDAT", Buffer.alloc(4)), chunk("IHDR", makeIhdr(16, 16))])],
    ];
    for (const [label, bytes] of cases) expect(checkPng(bytes), label).toEqual({ ok: false, reason: "invalid" });
  });

  it("sin IEND, sin IDAT, basura después de IEND o un chunk con CRC malo: inválido", () => {
    const noIdat = Buffer.concat([PNG_SIGNATURE, chunk("IHDR", makeIhdr(16, 16)), chunk("IEND", Buffer.alloc(0))]);
    const withTrailer = Buffer.concat([makePng(), Buffer.from("extra")]);
    const badChunk = Buffer.concat([PNG_SIGNATURE, chunk("IHDR", makeIhdr(16, 16)), chunk("IDAT", Buffer.alloc(8), 1), chunk("IEND", Buffer.alloc(0))]);
    const hugeLength = Buffer.concat([PNG_SIGNATURE, chunk("IHDR", makeIhdr(16, 16)), Buffer.from([0x7f, 0xff, 0xff, 0xff, 0x49, 0x44, 0x41, 0x54])]);
    for (const [label, bytes] of [
      ["sin IEND", makePng({ noEnd: true })],
      ["sin IDAT", noIdat],
      ["cola", withTrailer],
      ["CRC de IDAT", badChunk],
      ["largo de chunk enorme", hugeLength],
    ] as const) {
      expect(checkPng(bytes), label).toEqual({ ok: false, reason: "invalid" });
    }
  });

  it("PNG bien formado pero más de 256 de lado o más de 256 KB: too_large (se puede convertir)", () => {
    expect(checkPng(makePng({ width: 257, height: 16 }))).toEqual({ ok: false, reason: "too_large" });
    expect(checkPng(makePng({ width: 16, height: 4096 }))).toEqual({ ok: false, reason: "too_large" });
    const heavy = makePng({ noise: MAX_ICON_BYTES });
    expect(heavy.length).toBeGreaterThan(MAX_ICON_BYTES);
    expect(checkPng(heavy)).toEqual({ ok: false, reason: "too_large" });
  });

  it("justo en el tope de bytes pasa", () => {
    const base = makePng();
    const exact = makePng({ noise: MAX_ICON_BYTES - base.length - 12 });
    expect(exact.length).toBe(MAX_ICON_BYTES);
    expect(checkPng(exact).ok).toBe(true);
  });
});

describe("sniffImage", () => {
  it("reconoce PNG, ICO, JPEG, GIF y BMP por la firma; lo demás es null", () => {
    expect(sniffImage(makePng())).toBe("png");
    expect(sniffImage(ICO_BYTES)).toBe("ico");
    expect(sniffImage(JPEG_BYTES)).toBe("jpeg");
    expect(sniffImage(GIF_BYTES)).toBe("gif");
    expect(sniffImage(BMP_BYTES)).toBe("bmp");
    for (const bytes of [HTML_BYTES, Buffer.alloc(0), Buffer.from([0x89, 0x50]), Buffer.from([0, 0, 1, 0, 0, 0])]) {
      expect(sniffImage(bytes)).toBeNull();
    }
  });
});

function makeIhdr(width: number, height: number, extra: { compression?: number; interlace?: number } = {}): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = 8;
  data[9] = 6;
  data[10] = extra.compression ?? 0;
  data[11] = 0;
  data[12] = extra.interlace ?? 0;
  return data;
}

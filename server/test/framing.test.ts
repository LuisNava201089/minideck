import { describe, expect, it } from "vitest";
import {
  FRAME_JSON,
  FrameError,
  FrameParser,
  HEADER_SIZE,
  MAX_PAYLOAD,
  encodeFrame,
  encodeJson,
} from "../src/framing.ts";

function header(type: number, length: number): Buffer {
  const buf = Buffer.alloc(5);
  buf.writeUInt8(type, 0);
  buf.writeUInt32BE(length, 1);
  return buf;
}

function json(frame: { payload: Buffer }): unknown {
  return JSON.parse(frame.payload.toString("utf8"));
}

function catchFrameError(fn: () => unknown): FrameError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(FrameError);
    return err as FrameError;
  }
  throw new Error("se esperaba FrameError");
}

describe("encodeFrame", () => {
  it("escribe tipo, largo big-endian y payload", () => {
    const frame = encodeFrame(FRAME_JSON, Buffer.from("abc"));
    expect([...frame]).toEqual([0x01, 0, 0, 0, 3, 0x61, 0x62, 0x63]);
    expect(HEADER_SIZE).toBe(5);
  });

  it("codifica el largo en big-endian con más de un byte", () => {
    const frame = encodeFrame(FRAME_JSON, Buffer.alloc(0x010203));
    expect([...frame.subarray(0, 5)]).toEqual([0x01, 0x00, 0x01, 0x02, 0x03]);
  });

  it("encodeJson produce un frame JSON en UTF-8", () => {
    const frame = encodeJson({ a: "ñ" });
    expect(frame.readUInt8(0)).toBe(FRAME_JSON);
    const body = frame.subarray(5);
    expect(frame.readUInt32BE(1)).toBe(body.length);
    expect(body.toString("utf8")).toBe('{"a":"ñ"}');
  });

  it("acepta exactamente 1 MB y rechaza un byte más", () => {
    expect(MAX_PAYLOAD).toBe(1_048_576);
    expect(encodeFrame(FRAME_JSON, Buffer.alloc(MAX_PAYLOAD)).length).toBe(MAX_PAYLOAD + 5);
    const err = catchFrameError(() => encodeFrame(FRAME_JSON, Buffer.alloc(MAX_PAYLOAD + 1)));
    expect(err.code).toBe("oversize");
    expect(err.name).toBe("FrameError");
    expect(err.message).toBe("payload demasiado grande");
  });
});

describe("FrameParser", () => {
  it("lee un frame completo", () => {
    const parser = new FrameParser();
    const frames = parser.push(encodeJson({ type: "ping" }));
    expect(frames).toHaveLength(1);
    expect(frames[0]?.type).toBe(FRAME_JSON);
    expect(json(frames[0]!)).toEqual({ type: "ping" });
  });

  it("aguanta un frame partido byte a byte", () => {
    const parser = new FrameParser();
    const wire = encodeJson({ type: "press", id: "copiar" });
    const got = [];
    for (let i = 0; i < wire.length; i++) {
      const frames = parser.push(wire.subarray(i, i + 1));
      // Nada sale hasta el último byte.
      if (i < wire.length - 1) expect(frames).toHaveLength(0);
      got.push(...frames);
    }
    expect(got).toHaveLength(1);
    expect(json(got[0]!)).toEqual({ type: "press", id: "copiar" });
  });

  it("aguanta la cabecera partida en dos chunks", () => {
    const parser = new FrameParser();
    const wire = encodeJson({ n: 1 });
    expect(parser.push(wire.subarray(0, 3))).toHaveLength(0);
    expect(parser.push(wire.subarray(3, 5))).toHaveLength(0);
    const frames = parser.push(wire.subarray(5));
    expect(frames).toHaveLength(1);
    expect(json(frames[0]!)).toEqual({ n: 1 });
  });

  it("no entrega el frame si falta el último byte del payload", () => {
    const parser = new FrameParser();
    const wire = encodeJson({ n: 1 });
    expect(parser.push(wire.subarray(0, wire.length - 1))).toHaveLength(0);
    expect(parser.push(wire.subarray(wire.length - 1))).toHaveLength(1);
  });

  it("lee varios frames que llegan en un mismo chunk, en orden", () => {
    const parser = new FrameParser();
    const wire = Buffer.concat([encodeJson({ n: 1 }), encodeJson({ n: 2 }), encodeJson({ n: 3 })]);
    expect(parser.push(wire).map(json)).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  it("lee un frame y medio, y completa el segundo después", () => {
    const parser = new FrameParser();
    const a = encodeJson({ n: 1 });
    const b = encodeJson({ n: 2, texto: "hola" });
    const first = parser.push(Buffer.concat([a, b.subarray(0, 7)]));
    expect(first.map(json)).toEqual([{ n: 1 }]);
    const second = parser.push(Buffer.concat([b.subarray(7), encodeJson({ n: 3 })]));
    expect(second.map(json)).toEqual([{ n: 2, texto: "hola" }, { n: 3 }]);
  });

  it("acepta payload vacío", () => {
    const parser = new FrameParser();
    const frames = parser.push(Buffer.concat([header(FRAME_JSON, 0), encodeJson({ n: 1 })]));
    expect(frames).toHaveLength(2);
    expect(frames[0]?.payload.length).toBe(0);
    expect(json(frames[1]!)).toEqual({ n: 1 });
  });

  it("un chunk vacío no rompe nada", () => {
    const parser = new FrameParser();
    expect(parser.push(Buffer.alloc(0))).toEqual([]);
    expect(parser.push(encodeJson({ n: 1 }))).toHaveLength(1);
  });

  it("el payload entregado no comparte memoria con el chunk de red", () => {
    const parser = new FrameParser();
    const wire = Buffer.from(encodeJson({ n: 1 }));
    const frames = parser.push(wire);
    wire.fill(0);
    expect(json(frames[0]!)).toEqual({ n: 1 });
  });

  it("rechaza sobretamaño con solo la cabecera, sin esperar el payload", () => {
    const parser = new FrameParser();
    const err = catchFrameError(() => parser.push(header(FRAME_JSON, MAX_PAYLOAD + 1)));
    expect(err.code).toBe("oversize");
    expect(err.message).toBe("frame demasiado grande");
  });

  it("acepta exactamente 1 MB", () => {
    const parser = new FrameParser();
    expect(parser.push(header(FRAME_JSON, MAX_PAYLOAD))).toHaveLength(0);
    const frames = parser.push(Buffer.alloc(MAX_PAYLOAD, 0x20));
    expect(frames).toHaveLength(1);
    expect(frames[0]?.payload.length).toBe(MAX_PAYLOAD);
  });

  it("rechaza el largo máximo de 32 bits", () => {
    const parser = new FrameParser();
    const err = catchFrameError(() => parser.push(header(FRAME_JSON, 0xffffffff)));
    expect(err.code).toBe("oversize");
  });

  it("respeta un límite propio y setMaxPayload", () => {
    const parser = new FrameParser(4);
    expect(parser.push(encodeFrame(FRAME_JSON, Buffer.from("abcd")))).toHaveLength(1);
    expect(catchFrameError(() => parser.push(header(FRAME_JSON, 5))).code).toBe("oversize");

    const other = new FrameParser(4);
    other.setMaxPayload(5);
    expect(other.push(encodeFrame(FRAME_JSON, Buffer.from("abcde")))).toHaveLength(1);
    expect(catchFrameError(() => other.push(header(FRAME_JSON, 6))).code).toBe("oversize");
  });

  it("rechaza un tipo desconocido con solo el primer byte", () => {
    const parser = new FrameParser();
    const err = catchFrameError(() => parser.push(Buffer.from([0x02])));
    expect(err.code).toBe("bad_type");
    expect(err.message).toBe("tipo de frame desconocido");
  });

  it("rechaza un tipo desconocido después de un frame válido", () => {
    const parser = new FrameParser();
    const wire = Buffer.concat([encodeJson({ n: 1 }), header(0x00, 0)]);
    expect(catchFrameError(() => parser.push(wire)).code).toBe("bad_type");
  });

  it("queda inutilizable después de un error", () => {
    const parser = new FrameParser();
    const first = catchFrameError(() => parser.push(header(FRAME_JSON, MAX_PAYLOAD + 1)));
    // Un frame perfectamente válido ya no se acepta: hay que cortar la conexión.
    const second = catchFrameError(() => parser.push(encodeJson({ n: 1 })));
    expect(second).toBe(first);
  });
});

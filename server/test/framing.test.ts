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
import type { Frame } from "../src/framing.ts";

function header(type: number, length: number): Buffer {
  const buf = Buffer.alloc(5);
  buf.writeUInt8(type, 0);
  buf.writeUInt32BE(length, 1);
  return buf;
}

function json(frame: { payload: Buffer }): unknown {
  return JSON.parse(frame.payload.toString("utf8"));
}

/** Mete un chunk y saca todo lo que haya con next(), como hace el servidor. */
function feed(parser: FrameParser, chunk: Buffer): Frame[] {
  parser.push(chunk);
  const frames: Frame[] = [];
  for (let frame = parser.next(); frame !== null; frame = parser.next()) frames.push(frame);
  return frames;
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
    const frames = feed(parser, encodeJson({ type: "ping" }));
    expect(frames).toHaveLength(1);
    expect(frames[0]?.type).toBe(FRAME_JSON);
    expect(json(frames[0]!)).toEqual({ type: "ping" });
  });

  it("aguanta un frame partido byte a byte", () => {
    const parser = new FrameParser();
    const wire = encodeJson({ type: "press", id: "copiar" });
    const got = [];
    for (let i = 0; i < wire.length; i++) {
      const frames = feed(parser, wire.subarray(i, i + 1));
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
    expect(feed(parser, wire.subarray(0, 3))).toHaveLength(0);
    expect(feed(parser, wire.subarray(3, 5))).toHaveLength(0);
    const frames = feed(parser, wire.subarray(5));
    expect(frames).toHaveLength(1);
    expect(json(frames[0]!)).toEqual({ n: 1 });
  });

  it("no entrega el frame si falta el último byte del payload", () => {
    const parser = new FrameParser();
    const wire = encodeJson({ n: 1 });
    expect(feed(parser, wire.subarray(0, wire.length - 1))).toHaveLength(0);
    expect(feed(parser, wire.subarray(wire.length - 1))).toHaveLength(1);
  });

  it("lee varios frames que llegan en un mismo chunk, en orden", () => {
    const parser = new FrameParser();
    const wire = Buffer.concat([encodeJson({ n: 1 }), encodeJson({ n: 2 }), encodeJson({ n: 3 })]);
    expect(feed(parser, wire).map(json)).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  it("lee un frame y medio, y completa el segundo después", () => {
    const parser = new FrameParser();
    const a = encodeJson({ n: 1 });
    const b = encodeJson({ n: 2, texto: "hola" });
    const first = feed(parser, Buffer.concat([a, b.subarray(0, 7)]));
    expect(first.map(json)).toEqual([{ n: 1 }]);
    const second = feed(parser, Buffer.concat([b.subarray(7), encodeJson({ n: 3 })]));
    expect(second.map(json)).toEqual([{ n: 2, texto: "hola" }, { n: 3 }]);
  });

  it("acepta payload vacío", () => {
    const parser = new FrameParser();
    const frames = feed(parser, Buffer.concat([header(FRAME_JSON, 0), encodeJson({ n: 1 })]));
    expect(frames).toHaveLength(2);
    expect(frames[0]?.payload.length).toBe(0);
    expect(json(frames[1]!)).toEqual({ n: 1 });
  });

  it("un chunk vacío no rompe nada", () => {
    const parser = new FrameParser();
    expect(feed(parser, Buffer.alloc(0))).toEqual([]);
    expect(feed(parser, encodeJson({ n: 1 }))).toHaveLength(1);
  });

  it("el payload entregado no comparte memoria con el chunk de red", () => {
    const parser = new FrameParser();
    const wire = Buffer.from(encodeJson({ n: 1 }));
    const frames = feed(parser, wire);
    wire.fill(0);
    expect(json(frames[0]!)).toEqual({ n: 1 });
  });

  it("rechaza sobretamaño con solo la cabecera, sin esperar el payload", () => {
    const parser = new FrameParser();
    const err = catchFrameError(() => feed(parser, header(FRAME_JSON, MAX_PAYLOAD + 1)));
    expect(err.code).toBe("oversize");
    expect(err.message).toBe("frame demasiado grande");
  });

  it("acepta exactamente 1 MB", () => {
    const parser = new FrameParser();
    expect(feed(parser, header(FRAME_JSON, MAX_PAYLOAD))).toHaveLength(0);
    const frames = feed(parser, Buffer.alloc(MAX_PAYLOAD, 0x20));
    expect(frames).toHaveLength(1);
    expect(frames[0]?.payload.length).toBe(MAX_PAYLOAD);
  });

  it("rechaza el largo máximo de 32 bits", () => {
    const parser = new FrameParser();
    const err = catchFrameError(() => feed(parser, header(FRAME_JSON, 0xffffffff)));
    expect(err.code).toBe("oversize");
  });

  it("respeta un límite propio y setMaxPayload", () => {
    const parser = new FrameParser(4);
    expect(feed(parser, encodeFrame(FRAME_JSON, Buffer.from("abcd")))).toHaveLength(1);
    expect(catchFrameError(() => feed(parser, header(FRAME_JSON, 5))).code).toBe("oversize");

    const other = new FrameParser(4);
    other.setMaxPayload(5);
    expect(feed(other, encodeFrame(FRAME_JSON, Buffer.from("abcde")))).toHaveLength(1);
    expect(catchFrameError(() => feed(other, header(FRAME_JSON, 6))).code).toBe("oversize");
  });

  it("rechaza un tipo desconocido con solo el primer byte", () => {
    const parser = new FrameParser();
    const err = catchFrameError(() => feed(parser, Buffer.from([0x02])));
    expect(err.code).toBe("bad_type");
    expect(err.message).toBe("tipo de frame desconocido");
  });

  it("rechaza un tipo desconocido después de un frame válido", () => {
    const parser = new FrameParser();
    const wire = Buffer.concat([encodeJson({ n: 1 }), header(0x00, 0)]);
    expect(catchFrameError(() => feed(parser, wire)).code).toBe("bad_type");
  });

  it("push solo acumula: no entrega ni valida nada", () => {
    const parser = new FrameParser();
    expect(parser.push(encodeJson({ n: 1 }))).toBeUndefined();
    // Ni siquiera un tipo inválido salta en push(): salta en next().
    const bad = new FrameParser();
    expect(() => bad.push(Buffer.from([0x02]))).not.toThrow();
    expect(catchFrameError(() => bad.next()).code).toBe("bad_type");
  });

  it("next entrega de a un frame y null cuando no queda ninguno", () => {
    const parser = new FrameParser();
    expect(parser.next()).toBeNull();
    parser.push(Buffer.concat([encodeJson({ n: 1 }), encodeJson({ n: 2 })]));
    expect(json(parser.next()!)).toEqual({ n: 1 });
    expect(json(parser.next()!)).toEqual({ n: 2 });
    expect(parser.next()).toBeNull();
    expect(parser.next()).toBeNull();
  });

  it("el tope se puede cambiar entre dos frames del mismo chunk", () => {
    const small = encodeFrame(FRAME_JSON, Buffer.from("ab"));
    const big = encodeFrame(FRAME_JSON, Buffer.from("abcdef"));

    const parser = new FrameParser(4);
    parser.push(Buffer.concat([small, big]));
    expect(parser.next()?.payload.toString()).toBe("ab");
    parser.setMaxPayload(6);
    expect(parser.next()?.payload.toString()).toBe("abcdef");

    // Sin subir el tope, el primero sale igual y el segundo es el que falla.
    const strict = new FrameParser(4);
    strict.push(Buffer.concat([small, big]));
    expect(strict.next()?.payload.toString()).toBe("ab");
    expect(catchFrameError(() => strict.next()).code).toBe("oversize");
  });

  it("después de un error, push ya no acumula", () => {
    const parser = new FrameParser();
    parser.push(Buffer.from([0x02]));
    const first = catchFrameError(() => parser.next());
    parser.push(encodeJson({ n: 1 }));
    expect(catchFrameError(() => parser.next())).toBe(first);
  });

  it("queda inutilizable después de un error", () => {
    const parser = new FrameParser();
    const first = catchFrameError(() => feed(parser, header(FRAME_JSON, MAX_PAYLOAD + 1)));
    // Un frame perfectamente válido ya no se acepta: hay que cortar la conexión.
    const second = catchFrameError(() => feed(parser, encodeJson({ n: 1 })));
    expect(second).toBe(first);
  });
});

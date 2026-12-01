// Framing del protocolo: [1 byte tipo][4 bytes largo big-endian][payload].

export const FRAME_JSON = 0x01;
export const HEADER_SIZE = 5;
export const MAX_PAYLOAD = 1024 * 1024; // 1 MB

export type FrameErrorCode = "oversize" | "bad_type";

export class FrameError extends Error {
  code: FrameErrorCode;

  constructor(code: FrameErrorCode, message: string) {
    super(message);
    this.name = "FrameError";
    this.code = code;
  }
}

export interface Frame {
  type: number;
  payload: Buffer;
}

export function encodeFrame(type: number, payload: Buffer): Buffer {
  if (payload.length > MAX_PAYLOAD) {
    throw new FrameError("oversize", "payload demasiado grande");
  }
  const header = Buffer.alloc(HEADER_SIZE);
  header.writeUInt8(type, 0);
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

export function encodeJson(message: unknown): Buffer {
  return encodeFrame(FRAME_JSON, Buffer.from(JSON.stringify(message), "utf8"));
}

/**
 * Parser incremental. TCP no respeta los límites de los mensajes: un frame
 * puede llegar partido en varios chunks y un chunk puede traer varios frames.
 *
 * El tipo y el largo se validan apenas llegan, ANTES de acumular el payload,
 * así un cliente no puede hacernos reservar memoria con un largo falso.
 * Después de un error el parser queda inutilizable: hay que cortar la conexión.
 */
export class FrameParser {
  private pending: Buffer = Buffer.alloc(0);
  private maxPayload: number;
  private failure: FrameError | null = null;

  constructor(maxPayload: number = MAX_PAYLOAD) {
    this.maxPayload = maxPayload;
  }

  setMaxPayload(maxPayload: number): void {
    this.maxPayload = maxPayload;
  }

  /** Devuelve los frames completos. Lanza FrameError si el stream es inválido. */
  push(chunk: Buffer): Frame[] {
    if (this.failure) throw this.failure;

    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const frames: Frame[] = [];

    while (this.pending.length > 0) {
      const type = this.pending.readUInt8(0);
      if (type !== FRAME_JSON) {
        throw this.fail("bad_type", "tipo de frame desconocido");
      }
      if (this.pending.length < HEADER_SIZE) break;

      const length = this.pending.readUInt32BE(1);
      if (length > this.maxPayload) {
        throw this.fail("oversize", "frame demasiado grande");
      }

      const end = HEADER_SIZE + length;
      if (this.pending.length < end) break;

      // Copia: el frame no debe compartir memoria con el buffer de red.
      frames.push({ type, payload: Buffer.from(this.pending.subarray(HEADER_SIZE, end)) });
      this.pending = this.pending.subarray(end);
    }

    return frames;
  }

  private fail(code: FrameErrorCode, message: string): FrameError {
    this.failure = new FrameError(code, message);
    this.pending = Buffer.alloc(0);
    return this.failure;
  }
}

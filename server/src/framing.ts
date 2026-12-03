// Framing del protocolo: [1 byte tipo][4 bytes largo big-endian][payload].

export const FRAME_JSON = 0x01;
/** Una imagen JPEG completa (espejo de pantalla). Solo viaja del servidor al cliente. */
export const FRAME_JPEG = 0x02;
/**
 * Una unidad de acceso H.264 del espejo: [1 byte flags][4 bytes reloj del
 * servidor en ms, big-endian][Annex-B]. Solo viaja del servidor al cliente.
 */
export const FRAME_H264 = 0x03;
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
 * push() solo acumula bytes; next() entrega UN frame por llamada. Así quien
 * lo usa puede cambiar el tope (setMaxPayload) entre un frame y el siguiente
 * aunque hayan llegado en el mismo chunk.
 *
 * El tipo y el largo se validan con la cabecera, ANTES de esperar el payload.
 * Hay que llamar a next() hasta que devuelva null después de cada push().
 * Después de un error el parser queda inutilizable: hay que cortar la conexión.
 */
export class FrameParser {
  private pending: Buffer = Buffer.alloc(0);
  private maxPayload: number;
  private failure: FrameError | null = null;
  private readonly types: readonly number[];

  /**
   * `types`: tipos de frame que se aceptan. Por defecto solo JSON: el servidor
   * nunca recibe imágenes. Un cliente que pide el espejo suma FRAME_JPEG.
   */
  constructor(maxPayload: number = MAX_PAYLOAD, types: readonly number[] = [FRAME_JSON]) {
    this.maxPayload = maxPayload;
    this.types = types;
  }

  setMaxPayload(maxPayload: number): void {
    this.maxPayload = maxPayload;
  }

  /** Acumula bytes de la red. No valida ni entrega nada: eso lo hace next(). */
  push(chunk: Buffer): void {
    if (this.failure) return;
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
  }

  /**
   * Devuelve el siguiente frame completo, o null si todavía faltan bytes.
   * Lanza FrameError si el stream es inválido.
   */
  next(): Frame | null {
    if (this.failure) throw this.failure;
    if (this.pending.length === 0) return null;

    const type = this.pending.readUInt8(0);
    if (!this.types.includes(type)) {
      throw this.fail("bad_type", "tipo de frame desconocido");
    }
    if (this.pending.length < HEADER_SIZE) return null;

    const length = this.pending.readUInt32BE(1);
    if (length > this.maxPayload) {
      throw this.fail("oversize", "frame demasiado grande");
    }

    const end = HEADER_SIZE + length;
    if (this.pending.length < end) return null;

    // Copia: el frame no debe compartir memoria con el buffer de red.
    const payload = Buffer.from(this.pending.subarray(HEADER_SIZE, end));
    this.pending = this.pending.subarray(end);
    return { type, payload };
  }

  private fail(code: FrameErrorCode, message: string): FrameError {
    this.failure = new FrameError(code, message);
    this.pending = Buffer.alloc(0);
    return this.failure;
  }
}

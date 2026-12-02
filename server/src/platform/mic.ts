// Contrato del micrófono del sistema. Cada plataforma entrega un Mic.

export const MIC_OPS = ["toggle", "mute", "unmute"] as const;
export type MicOp = (typeof MIC_OPS)[number];

export type MicErrorCode = "no_mic" | "mic_failed" | "mic_timeout" | "mic_unsupported";

/** El mensaje nunca lleva rutas ni salida del sistema: se puede loguear. */
export class MicError extends Error {
  code: MicErrorCode;

  constructor(code: MicErrorCode, message: string) {
    super(message);
    this.name = "MicError";
    this.code = code;
  }
}

/** Micrófono por defecto. Las llamadas fallan con MicError. */
export interface Mic {
  /** true si el micrófono por defecto está silenciado. */
  read(): Promise<boolean>;
  /** Aplica `op` y devuelve cómo quedó el micrófono por defecto. */
  apply(op: MicOp): Promise<boolean>;
  /** Suelta lo que tenga abierto. No cambia el estado del micrófono. */
  close(): void;
}

export function unsupportedMic(system: string): Mic {
  const fail = (): Promise<never> =>
    Promise.reject(new MicError("mic_unsupported", `el mute del micrófono no está implementado en ${system}`));
  return { read: fail, apply: fail, close: () => {} };
}

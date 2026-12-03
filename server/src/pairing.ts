import { randomInt } from "node:crypto";
import { monotonicNow, tokensEqual } from "./auth.ts";

/** Cuánto vale un código de emparejamiento. */
export const PAIR_CODE_TTL_MS = 120_000;
/** Intentos fallidos, sumando todas las IPs, que anulan el código vigente. */
export const PAIR_MAX_FAILURES = 10;

const CODE_FORMAT = /^[0-9]{6}$/;

/** Código de 6 dígitos con el generador criptográfico (nunca Math.random). */
export function newPairCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/** ok: código correcto (y ya consumido). invalid: hay código pero no coincide. off: no hay código vigente. */
export type PairOutcome = "ok" | "invalid" | "off";

/** Por qué dejó de haber código vigente. */
export type PairEnd = "used" | "expired" | "annulled" | "replaced";

export interface PairingOptions {
  ttlMs?: number;
  maxFailures?: number;
  now?: () => number;
  generate?: () => string;
  /** Avisa cuando el código deja de valer. Nunca recibe el código ni el token. */
  onEnd?: (why: PairEnd) => void;
}

/**
 * Modo emparejamiento: como mucho un código vigente, de un solo uso.
 * Todo es síncrono: dos `tryConsume` nunca se intercalan, así que con dos
 * clientes usando el mismo código gana exactamente uno.
 */
export class PairingSession {
  private code: string | null = null;
  private expiresAt = 0;
  private failures = 0;
  private timer: NodeJS.Timeout | undefined;
  private readonly ttlMs: number;
  private readonly maxFailures: number;
  private readonly now: () => number;
  private readonly generate: () => string;
  private readonly onEnd: (why: PairEnd) => void;

  constructor(options: PairingOptions = {}) {
    this.ttlMs = options.ttlMs ?? PAIR_CODE_TTL_MS;
    this.maxFailures = options.maxFailures ?? PAIR_MAX_FAILURES;
    this.now = options.now ?? monotonicNow;
    this.generate = options.generate ?? newPairCode;
    this.onEnd = options.onEnd ?? (() => {});
  }

  /** Genera un código nuevo: anula el anterior y reinicia el contador de fallos. */
  newCode(): string {
    if (this.code !== null) this.end("replaced");
    const code = this.generate();
    this.code = code;
    this.failures = 0;
    this.expiresAt = this.now() + this.ttlMs;
    // El timer es siempre del código vigente: end() lo cancela al reemplazarlo.
    this.timer = setTimeout(() => this.end("expired"), this.ttlMs);
    this.timer.unref();
    return code;
  }

  /** Hay un código vigente (y si venció, lo olvida en este momento). */
  isActive(): boolean {
    if (this.code === null) return false;
    if (this.now() >= this.expiresAt) {
      this.end("expired");
      return false;
    }
    return true;
  }

  /** Milisegundos que le quedan al código vigente; 0 si no hay. */
  remainingMs(): number {
    if (!this.isActive()) return 0;
    return Math.max(0, this.expiresAt - this.now());
  }

  /** Evalúa un intento. Si es correcto, el código se consume ahí mismo. */
  tryConsume(received: unknown): PairOutcome {
    if (!this.isActive()) return "off";
    const expected = this.code as string;
    // Formato primero, pero la comparación real es en tiempo constante.
    const matches = typeof received === "string" && CODE_FORMAT.test(received) && tokensEqual(received, expected);
    if (matches) {
      this.end("used");
      return "ok";
    }
    this.failures += 1;
    if (this.failures >= this.maxFailures) this.end("annulled");
    return "invalid";
  }

  /** Apaga el modo sin avisar (al cerrar el servidor). */
  stop(): void {
    clearTimeout(this.timer);
    this.code = null;
  }

  private end(why: PairEnd): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    // Se suelta la referencia; el recolector libera el string después.
    this.code = null;
    this.failures = 0;
    this.onEnd(why);
  }
}

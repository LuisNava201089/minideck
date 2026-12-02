import { createHash, timingSafeEqual } from "node:crypto";

export const MAX_FAILURES = 5;
export const LOCK_MS = 60_000;
/** Ventana deslizante: un fallo deja de contar a los 10 minutos. */
export const WINDOW_MS = 10 * 60_000;

/**
 * Reloj monotónico: no retrocede ni salta si alguien cambia la hora del
 * sistema, así un bloqueo no se alarga ni se acorta por eso.
 */
export function monotonicNow(): number {
  return performance.now();
}

/**
 * Compara tokens en tiempo constante. Se comparan los SHA-256 para que los
 * dos lados midan siempre 32 bytes y tampoco se filtre el largo del token.
 */
export function tokensEqual(received: string, expected: string): boolean {
  const a = createHash("sha256").update(received, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

interface Entry {
  /** Momento de cada fallo que todavía cuenta, del más viejo al más nuevo. */
  failures: number[];
  /** null = sin bloqueo. */
  blockedUntil: number | null;
}

/** Cuenta fallos de autenticación por IP y bloquea temporalmente. */
export class FailureTracker {
  private entries = new Map<string, Entry>();
  private maxFailures: number;
  private lockMs: number;
  private now: () => number;
  private windowMs: number;

  constructor(
    maxFailures: number = MAX_FAILURES,
    lockMs: number = LOCK_MS,
    now: () => number = monotonicNow,
    windowMs: number = WINDOW_MS,
  ) {
    this.maxFailures = maxFailures;
    this.lockMs = lockMs;
    this.now = now;
    this.windowMs = windowMs;
  }

  isBlocked(ip: string): boolean {
    const entry = this.entries.get(ip);
    if (!entry || entry.blockedUntil === null) return false;
    if (this.now() < entry.blockedUntil) return true;
    // El bloqueo venció: la IP empieza de cero.
    this.entries.delete(ip);
    return false;
  }

  recordFailure(ip: string): void {
    // Durante un bloqueo no se anota nada: ni lo extiende ni cuenta después.
    if (this.isBlocked(ip)) return;
    const now = this.now();
    const entry = this.entries.get(ip) ?? { failures: [], blockedUntil: null };
    // Solo cuentan los fallos de la ventana.
    entry.failures = entry.failures.filter((at) => now - at < this.windowMs);
    entry.failures.push(now);
    if (entry.failures.length >= this.maxFailures) {
      entry.blockedUntil = now + this.lockMs;
    }
    this.entries.set(ip, entry);
  }

  /** Un login correcto limpia los fallos, pero NUNCA levanta un bloqueo activo. */
  recordSuccess(ip: string): void {
    if (this.isBlocked(ip)) return;
    this.entries.delete(ip);
  }
}

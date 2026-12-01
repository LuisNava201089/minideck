import { createHash, timingSafeEqual } from "node:crypto";

export const MAX_FAILURES = 5;
export const LOCK_MS = 60_000;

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
  failures: number;
  blockedUntil: number;
}

/** Cuenta fallos de autenticación por IP y bloquea temporalmente. */
export class FailureTracker {
  private entries = new Map<string, Entry>();
  private maxFailures: number;
  private lockMs: number;
  private now: () => number;

  constructor(
    maxFailures: number = MAX_FAILURES,
    lockMs: number = LOCK_MS,
    now: () => number = Date.now,
  ) {
    this.maxFailures = maxFailures;
    this.lockMs = lockMs;
    this.now = now;
  }

  isBlocked(ip: string): boolean {
    const entry = this.entries.get(ip);
    if (!entry || entry.blockedUntil === 0) return false;
    if (this.now() < entry.blockedUntil) return true;
    // El bloqueo venció: la IP empieza de cero.
    this.entries.delete(ip);
    return false;
  }

  recordFailure(ip: string): void {
    if (this.isBlocked(ip)) return;
    const entry = this.entries.get(ip) ?? { failures: 0, blockedUntil: 0 };
    entry.failures += 1;
    if (entry.failures >= this.maxFailures) {
      entry.blockedUntil = this.now() + this.lockMs;
    }
    this.entries.set(ip, entry);
  }

  recordSuccess(ip: string): void {
    this.entries.delete(ip);
  }
}

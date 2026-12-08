// Log a archivo en <carpeta de datos>/logs/: una línea por evento con la fecha
// ISO, rotación por tamaño (minideck.log, .1, .2) y redacción antes de tocar
// el disco. Nunca lanza: si no puede escribir, MiniDeck sigue sin log.
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { LOG_FILE } from "./data-files.ts";

/** Tope de cada archivo antes de rotar. */
export const LOG_MAX_BYTES = 5 * 1024 * 1024;
/** Archivos en total: minideck.log, minideck.log.1 y minideck.log.2. */
export const LOG_FILES = 3;
/**
 * Al principio de cada archivo nuevo (también los rotados): sin BOM, Get-Content
 * de PowerShell 5.1 lee el log como ANSI y rompe las tildes. Solo al crear:
 * un log viejo sin BOM se sigue anexando tal cual.
 */
export const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/** Lo que queda en lugar de un secreto. */
export const REDACTED = "[oculto]";

/** Un secreto avisado más corto que esto no se busca: borraría números cualquiera. */
const MIN_SECRET = 4;

const PATTERNS: [RegExp, string][] = [
  // Todo lo que sigue a host:puerto/ en una URL local: el token del panel y la ruta.
  [/\b((?:127\.0\.0\.1|localhost):\d+\/)\S*/gi, `$1${REDACTED}`],
  // Token del panel (32 bytes en base64url: 43 caracteres) y, con la misma
  // regla, el del iPad (32 bytes en hex: 64 caracteres del mismo alfabeto).
  [/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43,}(?![A-Za-z0-9_-])/g, REDACTED],
  // Código de emparejamiento: 6 dígitos cerca de la palabra "código".
  [/(c[oó]digo\D{0,40}?)(?<!\d)\d{6}(?!\d)/gi, `$1${REDACTED}`],
];

/** La línea sin secretos: los avisados (exactos) y todo lo que tenga forma de token. */
export function redact(line: string, secrets: Iterable<string>): string {
  let out = line;
  for (const secret of secrets) {
    if (secret.length >= MIN_SECRET) out = out.split(secret).join(REDACTED);
  }
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

export interface FileLoggerOptions {
  /** La carpeta logs/ (se crea si falta). */
  dir: string;
  maxBytes?: number;
  files?: number;
  now?: () => Date;
}

export interface FileLogger {
  /** Escribe una línea ya redactada, con la fecha. */
  write(line: string): void;
  /** Un valor que nunca debe llegar al log (token, código de emparejamiento). */
  secret(value: string): void;
}

/** Fecha que algunas líneas ya traen ("[2026-…Z] "): no se repite. */
const OWN_DATE = /^\[\d{4}-\d\d-\d\dT[\d:.]+Z\] /;

/** Cuántos secretos recordar: los tokens y los últimos códigos de emparejamiento. */
const MAX_SECRETS = 64;

export function createFileLogger(options: FileLoggerOptions): FileLogger {
  const maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
  const files = options.files ?? LOG_FILES;
  const now = options.now ?? (() => new Date());
  const file = join(options.dir, LOG_FILE);
  const secrets: string[] = [];
  let size: number | null = null;
  let broken = false;

  const name = (n: number): string => (n === 0 ? file : `${file}.${n}`);

  function rotate(): void {
    rmSync(name(files - 1), { force: true });
    for (let n = files - 2; n >= 0; n--) {
      try {
        renameSync(name(n), name(n + 1));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    }
    size = 0;
  }

  return {
    write(line) {
      if (broken) return;
      try {
        const text = redact(line.replace(OWN_DATE, ""), secrets).replace(/[\r\n]+/g, " ");
        const bytes = Buffer.from(`${now().toISOString()} ${text}\n`, "utf8");
        if (size === null) {
          mkdirSync(options.dir, { recursive: true });
          try {
            size = statSync(file).size;
          } catch {
            size = 0;
          }
        }
        if (size > 0 && size + bytes.length > maxBytes) rotate();
        // Archivo nuevo o vacío (también justo después de rotar): primero el BOM.
        const chunk = size === 0 ? Buffer.concat([UTF8_BOM, bytes]) : bytes;
        appendFileSync(file, chunk);
        size += chunk.length;
      } catch {
        // Sin log antes que sin MiniDeck. Se deja de intentar: nada de reintentos por línea.
        broken = true;
      }
    },
    secret(value) {
      if (value.length < MIN_SECRET || secrets.includes(value)) return;
      secrets.push(value);
      // Se olvida el más viejo. Los tokens los atrapan además los patrones.
      if (secrets.length > MAX_SECRETS) secrets.shift();
    },
  };
}

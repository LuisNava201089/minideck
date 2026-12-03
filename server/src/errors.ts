// Mensajes de error para la consola. Los de node (EPERM, ENOENT...) traen la
// ruta completa, y con ella el nombre del usuario: de ellos solo sale el
// código. Los errores propios del servidor ya vienen sin rutas.

/** El código de un error de node ("EPERM", "ERR_..."), o null. Nada con otra forma pasa. */
export function errorCode(err: unknown): string | null {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : null;
}

/** Un Error nuestro: sin nada de lo que node agrega a los suyos. */
function isOwnError(err: unknown): err is Error {
  if (!(err instanceof Error) || err.constructor !== Error) return false;
  return !("code" in err) && !("syscall" in err) && !("path" in err);
}

/** Lo que se puede mostrar de cualquier error. */
export function safeMessage(err: unknown): string {
  if (isOwnError(err)) return err.message;
  const syscall = (err as { syscall?: unknown } | null | undefined)?.syscall;
  const where = typeof syscall === "string" && /^[a-z0-9_]+$/i.test(syscall) ? ` en ${syscall}` : "";
  return `error del sistema${where} (${errorCode(err) ?? "sin código"})`;
}

/**
 * Corre una operación de disco sobre `name` (solo el nombre, nunca la ruta).
 * Si node falla: qué no se pudo hacer, con qué archivo y el código.
 */
export function fileStep<T>(what: string, name: string, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (isOwnError(err)) throw err;
    throw new Error(`no se pudo ${what} ${name} (${errorCode(err) ?? "error"})`);
  }
}

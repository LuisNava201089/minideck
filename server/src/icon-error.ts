// Errores de las imágenes de los botones. Sin dependencias: lo importan
// también los módulos de src/platform/. `message` nunca lleva rutas ni URLs.

export type IconErrorCode =
  /** No es una imagen reconocible, o no pasó la validación. */
  | "invalid_image"
  /** Más grande que el tope (bytes o lado). */
  | "too_large"
  /** Esta fuente no existe en este sistema. */
  | "unsupported"
  /** Hay que convertir y en este sistema no se puede (macOS, Linux). */
  | "convert_unsupported"
  /** No hay ícono para esa fuente (Steam sin caché, favicon 404, imagen sin uso). */
  | "not_found"
  | "timeout"
  /** Ya hay una extracción en curso. */
  | "busy"
  /** El destino de red es loopback, privado, link-local o reservado. */
  | "blocked"
  /** URL que no es http/https, con usuario/clave o mal formada. */
  | "bad_url"
  | "too_many_redirects"
  | "http_error"
  | "extract_failed"
  | "store_full"
  /** La ruta no es un .exe/.lnk local (UNC, relativa, unidad de red, flujo alterno…). */
  | "bad_target";

export class IconError extends Error {
  readonly code: IconErrorCode;
  constructor(code: IconErrorCode, message: string = code) {
    super(message);
    this.name = "IconError";
    this.code = code;
  }
}

// Herramientas de imagen del sistema (extraer íconos, convertir a PNG). Solo
// Windows las tiene (System.Drawing); en macOS y Linux no existen y el servidor
// acepta únicamente PNG que ya pasen la validación. Se usan solo cuando la
// persona aprieta "Obtener ícono" o "Subir imagen" en el panel.
// Todo rechaza con IconError (código sin rutas).

export interface ImageTools {
  /** Ícono de un .exe o .lnk en una unidad local, como PNG de 128×128 escrito en `out`. */
  extractFileIcon(path: string, out: string): Promise<void>;
  /** Ícono número `index` de un .ico, .exe o .dll local (el IconFile de un .url), como PNG de 128×128 en `out`. */
  extractIconFile(path: string, index: number, out: string): Promise<void>;
  /** Convierte la imagen de `input` (ICO u otra) a PNG de 128×128 escrito en `out`. */
  convertImage(input: string, kind: "ico" | "other", out: string): Promise<void>;
  /** Carpeta de Steam (en una unidad local), o null si no hay. */
  steamDir(): Promise<string | null>;
}

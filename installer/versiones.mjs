// Herramientas fijadas del build del instalador (docs/plan-instalador.md, punto 6).
//
// NODE_ZIP_SHA256 se copió una sola vez de
// https://nodejs.org/dist/v26.14.0/SHASUMS256.txt (línea de
// node-v26.14.0-win-x64.zip). El build no baja SHASUMS: compara el zip contra
// esta constante y falla si no calza. Para cambiar de node se cambian las dos
// constantes juntas, en un commit que diga de dónde salió el hash.

export const NODE_VERSION = "26.14.0";
export const NODE_ZIP = `node-v${NODE_VERSION}-win-x64.zip`;
export const NODE_ZIP_URL = `https://nodejs.org/dist/v${NODE_VERSION}/${NODE_ZIP}`;
export const NODE_ZIP_SHA256 = "3a86e25cddbf8d669289f91130c59ba6b0d4a0f4726a5a1d85f26ea50806920c";

/** Inno Setup: el build exige ISCC de esta versión mayor (corrección C1). */
export const INNO_MAJOR = 7;

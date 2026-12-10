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

// Inno Setup que instala el CI (job "instalar" de .github/workflows/instalador.yml,
// sesión I7b). Es el instalador oficial que enlaza la página de descargas de
// jrsoftware.org (https://jrsoftware.org/isdl.php): una release inmutable de
// github.com/jrsoftware/issrc, firmada con Authenticode por "Pyrsys B.V.".
// INNO_SETUP_SHA256 se copió una sola vez del "digest" de ese asset en la release
// is-7_1_1 y se comprobó bajándolo y calculándolo. El workflow repite estas tres
// constantes en su env: (una prueba exige que sean iguales) y falla si la
// descarga no calza o si ISCC --version no dice exactamente INNO_VERSION.
export const INNO_VERSION = "7.1.1";
export const INNO_SETUP_URL = `https://github.com/jrsoftware/issrc/releases/download/is-${INNO_VERSION.replaceAll(".", "_")}/innosetup-${INNO_VERSION}-x64.exe`;
export const INNO_SETUP_SHA256 = "8a5a6711c3766a6e5fb74f280ba0e3551e719ce94538d901fdbd1f8f9920b3f0";

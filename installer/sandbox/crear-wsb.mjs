// Escribe installer\Output\MiniDeck.wsb: la configuración de Windows Sandbox
// para probar el instalador (docs/plan-instalador.md, sesión I7 y U1).
//
//   node installer/sandbox/crear-wsb.mjs
//
// - installer\Output (donde ISCC deja MiniDeck-Setup.exe) se comparte con el
//   Sandbox en SOLO LECTURA: el Sandbox no puede cambiar nada del PC. La ruta
//   absoluta se calcula al correrlo, así nunca queda escrita en el repo.
// - Red activada (el iPad tiene que poder conectar para probar).
// - Sin LogonCommand: dentro del Sandbox no se ejecuta nada solo; el
//   instalador lo abre Luis a mano.
//
// El .wsb queda en installer\Output\ (ignorado por git): lleva una ruta del PC.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const OUTPUT = resolve(import.meta.dirname, "..", "Output");
export const NOMBRE = "MiniDeck.wsb";

function escaparXml(texto) {
  return texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** El XML del .wsb para compartir `carpeta` (ruta absoluta de Windows) en solo lectura. */
export function xmlWsb(carpeta) {
  if (typeof carpeta !== "string" || !/^([A-Za-z]:\\|\\\\[^\\])/.test(carpeta)) {
    throw new Error("La carpeta compartida tiene que ser una ruta absoluta de Windows.");
  }
  if (/[\u0000-\u001f]/.test(carpeta)) throw new Error("La carpeta compartida tiene caracteres de control.");
  return [
    "<Configuration>",
    "  <MappedFolders>",
    "    <MappedFolder>",
    `      <HostFolder>${escaparXml(carpeta)}</HostFolder>`,
    "      <ReadOnly>true</ReadOnly>",
    "    </MappedFolder>",
    "  </MappedFolders>",
    "  <Networking>Enable</Networking>",
    "</Configuration>",
    "",
  ].join("\r\n");
}

/** Escribe <output>\MiniDeck.wsb compartiendo <output>. Devuelve la ruta del .wsb. */
export function crearWsb({ output = OUTPUT } = {}) {
  const carpeta = resolve(output);
  mkdirSync(carpeta, { recursive: true });
  const ruta = join(carpeta, NOMBRE);
  writeFileSync(ruta, xmlWsb(carpeta), "utf8");
  return ruta;
}

if (import.meta.main) {
  try {
    crearWsb();
    console.log(`Listo: installer\\Output\\${NOMBRE} (comparte installer\\Output en solo lectura, con red).`);
    console.log("Ábrelo con doble clic (hace falta Windows Sandbox activado).");
  } catch (e) {
    console.error(`crear-wsb: ${e?.message ?? e}`);
    process.exitCode = 1;
  }
}

// Pruebas de installer/construir.mjs y installer/versiones.mjs (sesión I6).
//
//   node --test installer/test/
//
// No bajan nada ni corren npm, node del runtime ni ISCC: la descarga, la
// consulta de ISCC y la búsqueda de archivos van por funciones falsas, y los
// zip y las carpetas dist\ se arman aquí, en una carpeta temporal (con
// espacios y tildes en la ruta) que se borra al final.
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const CONSTRUIR = resolve(import.meta.dirname, "..", "construir.mjs");
const VERSIONES = resolve(import.meta.dirname, "..", "versiones.mjs");

const EXPORTS = [
  "revisarContenido",
  "sha256Archivo",
  "obtenerZipNode",
  "extraerNode",
  "buscarIscc",
  "comprobarIscc",
  "prepararDist",
  "licenciasDePaquetes",
];

async function modulo() {
  assert.ok(existsSync(CONSTRUIR), "falta installer/construir.mjs");
  const mod = await import(pathToFileURL(CONSTRUIR).href);
  for (const nombre of EXPORTS) assert.equal(typeof mod[nombre], "function", `construir.mjs no exporta ${nombre}()`);
  return mod;
}

const raiz = mkdtempSync(join(tmpdir(), "minideck-construir-"));
after(() => rmSync(raiz, { recursive: true, force: true }));

let n = 0;
/** Carpeta nueva con espacios y tildes en el nombre. */
function carpeta(prefijo = "caso") {
  n += 1;
  const dir = join(raiz, `${prefijo} ${n} con espacio y tildé ñ`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function escribir(base, rel, contenido = "x") {
  const ruta = join(base, ...rel.split("/"));
  mkdirSync(dirname(ruta), { recursive: true });
  writeFileSync(ruta, contenido);
  return ruta;
}

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

// ---------- dist\MiniDeck de prueba ----------

/** Todo lo de la lista blanca del punto 6, incluidas carpetas test\, tools\ y docs\ que traen paquetes reales. */
const DIST_VALIDO = [
  "MiniDeck.exe",
  "MiniDeck.ico",
  "runtime/node.exe",
  "app/package.json",
  "app/package-lock.json",
  "app/buttons.example.json",
  "app/obs.example.json",
  "app/src/index.ts",
  "app/src/platform/windows.ts",
  "app/src/panel/public/index.html",
  "app/node_modules/.package-lock.json",
  "app/node_modules/@jitsi/robotjs/package.json",
  "app/node_modules/@jitsi/robotjs/test/bitmap.js",
  "app/node_modules/node-addon-api/tools/check-napi.js",
  "app/node_modules/crypto-js/docs/QuickStartGuide.wiki",
  "app/node_modules/.bin/node-gyp-build.cmd",
  "icons/index.json",
  "icons/bell.svg",
  "icons/LICENSE",
  "LICENCIAS/node.txt",
  "LICENCIAS/LEEME.txt",
  "LICENCIAS/@jitsi__robotjs-0.6.24.txt",
];

function distValido() {
  const dist = join(carpeta("dist"), "MiniDeck");
  for (const rel of DIST_VALIDO) escribir(dist, rel);
  return dist;
}

/** Cada patrón de "nunca entra" (punto 6), puesto donde la lista blanca sí deja archivos. */
const NUNCA_ENTRA = [
  ["*.local.*", "app/src/config.local.json"],
  ["*.local.*", "app/node_modules/obs-websocket-js/obs.local.json"],
  ["*.local.*", "app/src/panel-url.local.txt"],
  ["*.bak.json", "app/src/buttons.bak.json"],
  ["*.bak.json", "app/node_modules/ws/buttons.1.bak.json"],
  [".env*", "app/src/.env"],
  [".env*", "app/src/.env.production"],
  [".env*", "app/node_modules/debug/.env"],
  ["logs\\", "app/src/logs/minideck.log"],
  ["logs\\", "app/node_modules/ws/logs/a.log"],
  ["logs\\", "logs/minideck.log"],
  ["iconos\\", "app/src/iconos/abc.png"],
  ["iconos\\", "app/node_modules/ms/iconos/abc.png"],
  ["test\\", "app/src/test/index.test.ts"],
  ["test\\", "app/test/index.test.ts"],
  ["tools\\", "app/src/tools/test-client.ts"],
  ["tools\\", "app/tools/arranque/MiniDeckOculto.cs"],
  [".stryker-tmp\\", "app/src/.stryker-tmp/sandbox/x.ts"],
  [".stryker-tmp\\", "app/node_modules/ws/.stryker-tmp/x.ts"],
  ["reports\\", "app/src/reports/mutation.html"],
  ["ios\\", "app/src/ios/App.swift"],
  ["ios\\", "ios/MiniDeck/App.swift"],
  ["docs\\", "app/src/docs/plan.md"],
  ["docs\\", "docs/plan-instalador.md"],
  ["vitest", "app/node_modules/vitest/package.json"],
  ["vitest", "app/node_modules/@vitest/runner/package.json"],
  ["vitest", "app/node_modules/obs-websocket-js/node_modules/vitest/package.json"],
  ["typescript", "app/node_modules/typescript/package.json"],
  ["@stryker-mutator", "app/node_modules/@stryker-mutator/core/package.json"],
];

/** Fuera de la lista blanca (y en ninguna lista "nunca entra"). */
const FUERA_DE_LISTA = [
  "notas.txt",
  "runtime/npm.cmd",
  "runtime/node_modules/npm/package.json",
  "icons/README.md",
  "icons/sub/bell.svg",
  "LICENCIAS/sub/a.txt",
  "LICENCIAS/robotjs.md",
  "app/README.md",
  "app/tsconfig.json",
  "app/vitest.config.ts",
  "app/stryker.config.json",
  "MiniDeck.pdb",
];

describe("revisarContenido (lista blanca y lista 'nunca entra' del punto 6)", () => {
  test("un dist\\MiniDeck con solo la lista blanca pasa (test\\, tools\\ y docs\\ de paquetes de node_modules sí entran)", async () => {
    const { revisarContenido } = await modulo();
    const dist = distValido();
    assert.deepEqual(revisarContenido(dist), []);
  });

  for (const [patron, rel] of NUNCA_ENTRA) {
    test(`rechaza ${patron}: ${rel}`, async () => {
      const { revisarContenido } = await modulo();
      const dist = distValido();
      escribir(dist, rel);
      const problemas = revisarContenido(dist);
      assert.ok(problemas.length >= 1, `no detectó ${rel}`);
      const relWin = rel.split("/");
      // El aviso nombra el archivo o la carpeta culpable, con ruta relativa a dist\MiniDeck.
      assert.ok(
        problemas.some((p) => /nunca entra/.test(p) && relWin.some((_, i) => p.includes(relWin.slice(0, i + 1).join("\\")))),
        `sin aviso "nunca entra" para ${rel}: ${JSON.stringify(problemas)}`,
      );
      // Sin rutas de usuario: nada de la carpeta temporal.
      for (const p of problemas) assert.ok(!p.includes(raiz) && !p.includes(tmpdir()), `ruta absoluta en: ${p}`);
    });
  }

  test("rechaza una carpeta prohibida aunque esté vacía (app\\src\\logs)", async () => {
    const { revisarContenido } = await modulo();
    const dist = distValido();
    mkdirSync(join(dist, "app", "src", "logs"));
    const problemas = revisarContenido(dist);
    assert.ok(problemas.some((p) => /nunca entra/.test(p) && p.includes("app\\src\\logs")), JSON.stringify(problemas));
  });

  for (const rel of FUERA_DE_LISTA) {
    test(`rechaza un archivo fuera de la lista blanca: ${rel}`, async () => {
      const { revisarContenido } = await modulo();
      const dist = distValido();
      escribir(dist, rel);
      const problemas = revisarContenido(dist);
      assert.ok(
        problemas.some((p) => /fuera de la lista blanca/.test(p) && p.includes(rel.split("/")[0])),
        `no detectó ${rel}: ${JSON.stringify(problemas)}`,
      );
    });
  }

  for (const [patron, rel] of [
    [".env*", "app/src/.env/x.ts"],
    ["*.local.*", "app/src/datos.local/x.ts"],
    ["*.local.*", "app/node_modules/ws/copia.local.d/x.js"],
  ]) {
    test(`revisión adversarial: una CARPETA con nombre ${patron} también se rechaza (${rel})`, async () => {
      const { revisarContenido } = await modulo();
      const dist = distValido();
      escribir(dist, rel);
      const carpetaMala = rel.split("/").slice(0, -1).join("\\");
      const problemas = revisarContenido(dist);
      assert.ok(problemas.some((p) => /nunca entra/.test(p) && p.includes(carpetaMala)), JSON.stringify(problemas));
    });
  }

  test("rechaza una carpeta fuera de la lista blanca aunque esté vacía", async () => {
    const { revisarContenido } = await modulo();
    const dist = distValido();
    mkdirSync(join(dist, "extra"));
    const problemas = revisarContenido(dist);
    assert.ok(problemas.some((p) => /fuera de la lista blanca/.test(p) && p.includes("extra")), JSON.stringify(problemas));
  });

  test("rechaza un enlace (junction) dentro de dist\\MiniDeck y no lo sigue", async () => {
    const { revisarContenido } = await modulo();
    const dist = distValido();
    const ajena = carpeta("ajena");
    escribir(ajena, "config.local.json");
    symlinkSync(ajena, join(dist, "app", "src", "enlace"), "junction");
    const problemas = revisarContenido(dist);
    assert.ok(problemas.some((p) => /enlace/.test(p) && p.includes("app\\src\\enlace")), JSON.stringify(problemas));
  });

  test("falla si dist\\MiniDeck no existe", async () => {
    const { revisarContenido } = await modulo();
    const problemas = revisarContenido(join(carpeta(), "MiniDeck"));
    assert.ok(problemas.length >= 1);
  });
});

// ---------- versiones.mjs ----------

describe("versiones.mjs", () => {
  test("node fijado en 26.14.0 con un SHA256 de 64 hex, e Inno Setup 7", async () => {
    assert.ok(existsSync(VERSIONES), "falta installer/versiones.mjs");
    const v = await import(pathToFileURL(VERSIONES).href);
    assert.equal(v.NODE_VERSION, "26.14.0");
    assert.match(v.NODE_ZIP_SHA256, /^[0-9a-f]{64}$/);
    assert.equal(v.INNO_MAJOR, 7);
  });
});

// ---------- SHA256 y caché del zip de node ----------

const BUENO = Buffer.from("zip oficial de node (de prueba)");
const ALTERADO = Buffer.from("zip oficial de node (de prueba) alterado");

/** Descarga falsa: anota la llamada y escribe `bytes` en el destino (o falla a mitad). */
function descargaFalsa(bytes, { cortaA } = {}) {
  const llamadas = [];
  const descargar = async (url, destino) => {
    llamadas.push({ url, destino });
    if (cortaA !== undefined) {
      writeFileSync(destino, bytes.subarray(0, cortaA));
      throw new Error("conexión cortada");
    }
    writeFileSync(destino, bytes);
  };
  return { descargar, llamadas };
}

const URL_FALSA = "https://descarga.invalid/node.zip";

describe("SHA256 del zip de node", () => {
  test("sha256Archivo da el SHA256 del archivo", async () => {
    const { sha256Archivo } = await modulo();
    const ruta = escribir(carpeta(), "a.zip", BUENO);
    assert.equal(sha256Archivo(ruta), sha(BUENO));
  });

  test("una descarga alterada se rechaza y se borra (no queda nada en la caché)", async () => {
    const { obtenerZipNode } = await modulo();
    const cache = join(carpeta(), ".cache");
    const { descargar, llamadas } = descargaFalsa(ALTERADO);
    await assert.rejects(
      obtenerZipNode({ cacheDir: cache, nombre: "node.zip", esperado: sha(BUENO), url: URL_FALSA, descargar, log: () => {} }),
      /SHA256/,
    );
    assert.equal(llamadas.length, 1);
    assert.equal(llamadas[0].url, URL_FALSA);
    assert.deepEqual(existsSync(cache) ? readdirSync(cache) : [], []);
  });

  test("una descarga buena queda en la caché con su nombre", async () => {
    const { obtenerZipNode } = await modulo();
    const cache = join(carpeta(), ".cache");
    const { descargar, llamadas } = descargaFalsa(BUENO);
    const r = await obtenerZipNode({ cacheDir: cache, nombre: "node.zip", esperado: sha(BUENO), url: URL_FALSA, descargar, log: () => {} });
    assert.equal(r.descargado, true);
    assert.equal(r.ruta, join(cache, "node.zip"));
    assert.equal(llamadas.length, 1);
    assert.deepEqual(readFileSync(r.ruta), BUENO);
    assert.deepEqual(readdirSync(cache), ["node.zip"]);
  });

  test("con la caché buena no descarga nada", async () => {
    const { obtenerZipNode } = await modulo();
    const cache = join(carpeta(), ".cache");
    escribir(cache, "node.zip", BUENO);
    const { descargar, llamadas } = descargaFalsa(BUENO);
    const r = await obtenerZipNode({ cacheDir: cache, nombre: "node.zip", esperado: sha(BUENO), url: URL_FALSA, descargar, log: () => {} });
    assert.equal(r.descargado, false);
    assert.equal(llamadas.length, 0);
  });

  test("caché corrupta: se borra y se baja de nuevo (verificada)", async () => {
    const { obtenerZipNode } = await modulo();
    const cache = join(carpeta(), ".cache");
    escribir(cache, "node.zip", ALTERADO);
    const { descargar, llamadas } = descargaFalsa(BUENO);
    const r = await obtenerZipNode({ cacheDir: cache, nombre: "node.zip", esperado: sha(BUENO), url: URL_FALSA, descargar, log: () => {} });
    assert.equal(r.descargado, true);
    assert.equal(llamadas.length, 1);
    assert.deepEqual(readFileSync(join(cache, "node.zip")), BUENO);
  });

  test("caché corrupta y descarga alterada: falla sin dejar nada", async () => {
    const { obtenerZipNode } = await modulo();
    const cache = join(carpeta(), ".cache");
    escribir(cache, "node.zip", ALTERADO);
    const { descargar } = descargaFalsa(ALTERADO);
    await assert.rejects(
      obtenerZipNode({ cacheDir: cache, nombre: "node.zip", esperado: sha(BUENO), url: URL_FALSA, descargar, log: () => {} }),
      /SHA256/,
    );
    assert.deepEqual(readdirSync(cache), []);
  });

  test("descarga cortada a mitad: falla y no deja un zip con el nombre final", async () => {
    const { obtenerZipNode } = await modulo();
    const cache = join(carpeta(), ".cache");
    const { descargar } = descargaFalsa(BUENO, { cortaA: 5 });
    await assert.rejects(
      obtenerZipNode({ cacheDir: cache, nombre: "node.zip", esperado: sha(BUENO), url: URL_FALSA, descargar, log: () => {} }),
    );
    assert.deepEqual(existsSync(cache) ? readdirSync(cache) : [], []);
  });

  test("revisión adversarial: la descarga real solo acepta https://nodejs.org (se comprueba antes de conectar)", async () => {
    const mod = await modulo();
    assert.equal(typeof mod.descargarHttps, "function", "construir.mjs no exporta descargarHttps()");
    const destino = join(carpeta(), "x.part");
    for (const url of ["http://nodejs.org/dist/x.zip", "https://nodejs.org.invalid/x.zip", "https://ejemplo.invalid/x.zip"]) {
      await assert.rejects(mod.descargarHttps(url, destino), /nodejs\.org/, url);
    }
    assert.equal(existsSync(destino), false);
  });

  test("un .part viejo de una corrida interrumpida no se usa como caché", async () => {
    const { obtenerZipNode } = await modulo();
    const cache = join(carpeta(), ".cache");
    escribir(cache, "node.zip.part", BUENO.subarray(0, 4));
    const { descargar, llamadas } = descargaFalsa(BUENO);
    const r = await obtenerZipNode({ cacheDir: cache, nombre: "node.zip", esperado: sha(BUENO), url: URL_FALSA, descargar, log: () => {} });
    assert.equal(llamadas.length, 1);
    assert.deepEqual(readFileSync(r.ruta), BUENO);
    assert.deepEqual(readdirSync(cache), ["node.zip"]);
  });
});

// ---------- Extraer node.exe y LICENSE del zip ----------

/** Un zip mínimo (deflate) con las entradas dadas: [[nombre, contenido, {crc?}]]. */
function armarZip(entradas) {
  const locales = [];
  const centrales = [];
  let offset = 0;
  for (const [nombre, contenido, opciones = {}] of entradas) {
    const datos = Buffer.from(contenido);
    const comprimido = deflateRawSync(datos);
    const nombreBuf = Buffer.from(nombre, "utf8");
    const crc = opciones.crc ?? crc32(datos);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // nombres UTF-8
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(comprimido.length, 18);
    local.writeUInt32LE(datos.length, 22);
    local.writeUInt16LE(nombreBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(comprimido.length, 20);
    central.writeUInt32LE(datos.length, 24);
    central.writeUInt16LE(nombreBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locales.push(local, nombreBuf, comprimido);
    centrales.push(central, nombreBuf);
    offset += local.length + nombreBuf.length + comprimido.length;
  }
  const cd = Buffer.concat(centrales);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(entradas.length, 8);
  fin.writeUInt16LE(entradas.length, 10);
  fin.writeUInt32LE(cd.length, 12);
  fin.writeUInt32LE(offset, 16);
  return Buffer.concat([...locales, cd, fin]);
}

const PREFIJO = "node-v26.14.0-win-x64";

function destinoExtraccion() {
  const base = carpeta("extraer");
  return { base, runtimeDir: join(base, "dist", "runtime"), licenciasDir: join(base, "dist", "LICENCIAS") };
}

describe("extraerNode (lector de zip propio)", () => {
  test("extrae solo node.exe y LICENSE; las entradas con ../ no escriben nada fuera", async () => {
    const { extraerNode } = await modulo();
    const d = destinoExtraccion();
    const zip = escribir(
      d.base,
      "node.zip",
      armarZip([
        ["../fuera1.txt", "malo"],
        [`${PREFIJO}/../../fuera2.txt`, "malo"],
        ["..\\fuera3.txt", "malo"],
        [`${PREFIJO}/npm.cmd`, "npm"],
        [`${PREFIJO}/node_modules/npm/package.json`, "{}"],
        [`${PREFIJO}/node.exe`, "MZ node de prueba"],
        [`${PREFIJO}/LICENSE`, "licencia de node"],
      ]),
    );
    extraerNode(zip, { version: "26.14.0", runtimeDir: d.runtimeDir, licenciasDir: d.licenciasDir });
    assert.equal(readFileSync(join(d.runtimeDir, "node.exe"), "utf8"), "MZ node de prueba");
    assert.equal(readFileSync(join(d.licenciasDir, "node.txt"), "utf8"), "licencia de node");
    assert.deepEqual(readdirSync(d.runtimeDir), ["node.exe"]);
    assert.deepEqual(readdirSync(d.licenciasDir), ["node.txt"]);
    assert.deepEqual(readdirSync(d.base).sort(), ["dist", "node.zip"]);
    assert.deepEqual(readdirSync(join(d.base, "dist")).sort(), ["LICENCIAS", "runtime"]);
    assert.equal(existsSync(join(raiz, "fuera1.txt")), false);
  });

  test("falla si el zip no trae node.exe", async () => {
    const { extraerNode } = await modulo();
    const d = destinoExtraccion();
    const zip = escribir(d.base, "node.zip", armarZip([[`${PREFIJO}/LICENSE`, "licencia"]]));
    assert.throws(() => extraerNode(zip, { version: "26.14.0", runtimeDir: d.runtimeDir, licenciasDir: d.licenciasDir }), /node\.exe/);
    assert.equal(existsSync(join(d.runtimeDir, "node.exe")), false);
  });

  test("falla si node.exe viene dos veces (ambiguo)", async () => {
    const { extraerNode } = await modulo();
    const d = destinoExtraccion();
    const zip = escribir(
      d.base,
      "node.zip",
      armarZip([
        [`${PREFIJO}/node.exe`, "uno"],
        [`${PREFIJO}/node.exe`, "dos"],
        [`${PREFIJO}/LICENSE`, "licencia"],
      ]),
    );
    assert.throws(() => extraerNode(zip, { version: "26.14.0", runtimeDir: d.runtimeDir, licenciasDir: d.licenciasDir }), /node\.exe/);
  });

  test("falla si el CRC32 no calza", async () => {
    const { extraerNode } = await modulo();
    const d = destinoExtraccion();
    const zip = escribir(
      d.base,
      "node.zip",
      armarZip([
        [`${PREFIJO}/node.exe`, "MZ", { crc: 12345 }],
        [`${PREFIJO}/LICENSE`, "licencia"],
      ]),
    );
    assert.throws(() => extraerNode(zip, { version: "26.14.0", runtimeDir: d.runtimeDir, licenciasDir: d.licenciasDir }), /CRC/);
    assert.equal(existsSync(join(d.runtimeDir, "node.exe")), false);
  });

  test("falla con algo que no es un zip", async () => {
    const { extraerNode } = await modulo();
    const d = destinoExtraccion();
    const zip = escribir(d.base, "node.zip", "esto no es un zip");
    assert.throws(() => extraerNode(zip, { version: "26.14.0", runtimeDir: d.runtimeDir, licenciasDir: d.licenciasDir }));
  });
});

// ---------- Búsqueda de ISCC ----------

const ENV_FALSO = {
  ISCC: "Z:\\variable\\ISCC.exe",
  ProgramFiles: "Z:\\Archivos de programa",
  "ProgramFiles(x86)": "Z:\\Archivos de programa (x86)",
  LOCALAPPDATA: "Z:\\Usuario Falso\\AppData\\Local",
};
const PF = win32.join(ENV_FALSO.ProgramFiles, "Inno Setup 7", "ISCC.exe");
const PF86 = win32.join(ENV_FALSO["ProgramFiles(x86)"], "Inno Setup 7", "ISCC.exe");
const LOCAL = win32.join(ENV_FALSO.LOCALAPPDATA, "Programs", "Inno Setup 7", "ISCC.exe");

/** existsSync falso: solo "existen" las rutas dadas; anota las preguntas. */
function existeFalso(...rutas) {
  const preguntas = [];
  const existe = (ruta) => {
    preguntas.push(ruta);
    return rutas.includes(ruta);
  };
  return { existe, preguntas };
}

describe("buscarIscc (variables de entorno falsas)", () => {
  test("primero la variable ISCC", async () => {
    const { buscarIscc } = await modulo();
    const { existe } = existeFalso(ENV_FALSO.ISCC, PF, PF86, LOCAL);
    assert.equal(buscarIscc({ env: ENV_FALSO, existe }), ENV_FALSO.ISCC);
  });

  test("después %ProgramFiles%\\Inno Setup 7", async () => {
    const { buscarIscc } = await modulo();
    const { existe } = existeFalso(PF, PF86, LOCAL);
    assert.equal(buscarIscc({ env: ENV_FALSO, existe }), PF);
  });

  test("después %ProgramFiles(x86)%\\Inno Setup 7", async () => {
    const { buscarIscc } = await modulo();
    const { existe } = existeFalso(PF86, LOCAL);
    assert.equal(buscarIscc({ env: ENV_FALSO, existe }), PF86);
  });

  test("al final %LOCALAPPDATA%\\Programs\\Inno Setup 7", async () => {
    const { buscarIscc } = await modulo();
    const { existe } = existeFalso(LOCAL);
    assert.equal(buscarIscc({ env: ENV_FALSO, existe }), LOCAL);
  });

  test("sin ninguna: null, y solo pregunta por esas cuatro rutas", async () => {
    const { buscarIscc } = await modulo();
    const { existe, preguntas } = existeFalso();
    assert.equal(buscarIscc({ env: ENV_FALSO, existe }), null);
    assert.deepEqual(preguntas, [ENV_FALSO.ISCC, PF, PF86, LOCAL]);
  });

  test("no acepta Inno Setup 6", async () => {
    const { buscarIscc } = await modulo();
    const viejo = win32.join(ENV_FALSO.ProgramFiles, "Inno Setup 6", "ISCC.exe");
    const { existe } = existeFalso(viejo);
    assert.equal(buscarIscc({ env: { ProgramFiles: ENV_FALSO.ProgramFiles }, existe }), null);
  });

  test("variables vacías o relativas se ignoran", async () => {
    const { buscarIscc } = await modulo();
    const { existe, preguntas } = existeFalso("ISCC.exe", PF);
    const env = { ISCC: "ISCC.exe", ProgramFiles: ENV_FALSO.ProgramFiles, "ProgramFiles(x86)": "", LOCALAPPDATA: "relativa" };
    assert.equal(buscarIscc({ env, existe }), PF);
    assert.ok(!preguntas.includes("ISCC.exe"), JSON.stringify(preguntas));
  });
});

/** spawnSync falso para ISCC --version. */
function isccFalso(resultado) {
  const llamadas = [];
  const run = (command, args, options) => {
    llamadas.push({ command, args, options });
    return resultado;
  };
  return { run, llamadas };
}

describe("comprobarIscc (exige Inno Setup 7.x)", () => {
  test("7.1.1: acepta y anota 'Inno Setup 7.1.1'", async () => {
    const { comprobarIscc } = await modulo();
    const { run, llamadas } = isccFalso({ status: 0, stdout: "7.1.1\r\n", stderr: "" });
    const r = comprobarIscc("Z:\\falso\\ISCC.exe", { run });
    assert.equal(r.ok, true, r.motivo);
    assert.equal(r.version, "Inno Setup 7.1.1");
    assert.equal(llamadas.length, 1);
    assert.equal(llamadas[0].command, "Z:\\falso\\ISCC.exe");
    assert.deepEqual(llamadas[0].args, ["--version"]);
    assert.ok(!llamadas[0].options?.shell, "nunca con shell");
  });

  test("6.4.3: rechaza", async () => {
    const { comprobarIscc } = await modulo();
    const { run } = isccFalso({ status: 0, stdout: "6.4.3\r\n", stderr: "" });
    const r = comprobarIscc("Z:\\falso\\ISCC.exe", { run });
    assert.equal(r.ok, false);
    assert.match(r.motivo, /Inno Setup 7/);
  });

  test("una salida sin versión (Inno Setup 6 no entiende --version): rechaza", async () => {
    const { comprobarIscc } = await modulo();
    const { run } = isccFalso({ status: 1, stdout: "Inno Setup 6 Command-Line Compiler\r\nUsage: ...", stderr: "" });
    assert.equal(comprobarIscc("Z:\\falso\\ISCC.exe", { run }).ok, false);
  });

  test("17.0.0 no pasa por 7.", async () => {
    const { comprobarIscc } = await modulo();
    const { run } = isccFalso({ status: 0, stdout: "17.0.0\r\n", stderr: "" });
    assert.equal(comprobarIscc("Z:\\falso\\ISCC.exe", { run }).ok, false);
  });

  test("si no se puede ejecutar: rechaza", async () => {
    const { comprobarIscc } = await modulo();
    const { run } = isccFalso({ status: null, stdout: "", stderr: "", error: Object.assign(new Error("x"), { code: "ENOENT" }) });
    assert.equal(comprobarIscc("Z:\\falso\\ISCC.exe", { run }).ok, false);
  });
});

// ---------- dist\MiniDeck: borrar y crear solo esa carpeta ----------

describe("prepararDist", () => {
  test("borra y crea solo dist\\MiniDeck (lo demás de dist\\ queda)", async () => {
    const { prepararDist } = await modulo();
    const repo = carpeta("repo");
    escribir(repo, "dist/MiniDeck/viejo/a medias.txt", "de un build interrumpido");
    escribir(repo, "dist/otra/queda.txt", "no se toca");
    const dist = prepararDist(repo);
    assert.equal(dist, join(repo, "dist", "MiniDeck"));
    assert.deepEqual(readdirSync(dist), []);
    assert.equal(readFileSync(join(repo, "dist", "otra", "queda.txt"), "utf8"), "no se toca");
  });

  test("crea dist\\MiniDeck si no existe", async () => {
    const { prepararDist } = await modulo();
    const repo = carpeta("repo");
    const dist = prepararDist(repo);
    assert.deepEqual(readdirSync(dist), []);
  });

  test("si dist\\ es un enlace a otra carpeta: falla y no borra nada de allá", async () => {
    const { prepararDist } = await modulo();
    const repo = carpeta("repo");
    const ajena = carpeta("ajena");
    escribir(ajena, "MiniDeck/importante.txt", "no se borra");
    symlinkSync(ajena, join(repo, "dist"), "junction");
    assert.throws(() => prepararDist(repo), /enlace/);
    assert.equal(readFileSync(join(ajena, "MiniDeck", "importante.txt"), "utf8"), "no se borra");
  });

  test("revisión adversarial: un enlace DENTRO de dist\\MiniDeck (build a medias) se quita sin borrar lo de allá", async () => {
    const { prepararDist } = await modulo();
    const repo = carpeta("repo");
    const ajena = carpeta("ajena");
    escribir(ajena, "datos/importante.txt", "no se borra");
    escribir(repo, "dist/MiniDeck/app/a medias.txt", "viejo");
    symlinkSync(ajena, join(repo, "dist", "MiniDeck", "app", "enlace"), "junction");
    const dist = prepararDist(repo);
    assert.deepEqual(readdirSync(dist), []);
    assert.equal(readFileSync(join(ajena, "datos", "importante.txt"), "utf8"), "no se borra");
  });

  test("si dist\\MiniDeck es un enlace a otra carpeta: falla y no borra nada de allá", async () => {
    const { prepararDist } = await modulo();
    const repo = carpeta("repo");
    const ajena = carpeta("ajena");
    escribir(ajena, "importante.txt", "no se borra");
    mkdirSync(join(repo, "dist"));
    symlinkSync(ajena, join(repo, "dist", "MiniDeck"), "junction");
    assert.throws(() => prepararDist(repo), /enlace/);
    assert.equal(readFileSync(join(ajena, "importante.txt"), "utf8"), "no se borra");
  });
});

// ---------- LICENCIAS de los paquetes de producción ----------

describe("licenciasDePaquetes", () => {
  test("encuentra cada paquete (con scope y anidados), su versión, licencia y archivo", async () => {
    const { licenciasDePaquetes } = await modulo();
    const app = carpeta("app");
    const nm = join(app, "node_modules");
    escribir(nm, "@jitsi/robotjs/package.json", JSON.stringify({ name: "@jitsi/robotjs", version: "0.6.24", license: "MIT" }));
    escribir(nm, "@jitsi/robotjs/LICENSE.md", "mit robotjs");
    escribir(nm, "ms/package.json", JSON.stringify({ name: "ms", version: "2.1.3", license: "MIT" }));
    escribir(nm, "ms/license.md", "mit ms");
    escribir(nm, "type-fest/package.json", JSON.stringify({ name: "type-fest", version: "0.3.1", license: "(MIT OR CC0-1.0)" }));
    escribir(nm, "debug/package.json", JSON.stringify({ name: "debug", version: "4.4.0", license: "MIT" }));
    escribir(nm, "debug/LICENSE", "mit debug");
    escribir(nm, "debug/node_modules/ms/package.json", JSON.stringify({ name: "ms", version: "2.0.0", license: "MIT" }));
    escribir(nm, "debug/node_modules/ms/LICENSE", "mit ms viejo");
    escribir(nm, ".bin/node-gyp-build.cmd", "@echo off");
    escribir(nm, ".package-lock.json", "{}");
    const lista = licenciasDePaquetes(app).map(({ nombre, version, licencia, archivo }) => ({
      nombre,
      version,
      licencia,
      archivo: archivo ? readFileSync(archivo, "utf8") : null,
    }));
    lista.sort((a, b) => `${a.nombre}@${a.version}`.localeCompare(`${b.nombre}@${b.version}`));
    assert.deepEqual(lista, [
      { nombre: "@jitsi/robotjs", version: "0.6.24", licencia: "MIT", archivo: "mit robotjs" },
      { nombre: "debug", version: "4.4.0", licencia: "MIT", archivo: "mit debug" },
      { nombre: "ms", version: "2.0.0", licencia: "MIT", archivo: "mit ms viejo" },
      { nombre: "ms", version: "2.1.3", licencia: "MIT", archivo: "mit ms" },
      { nombre: "type-fest", version: "0.3.1", licencia: "(MIT OR CC0-1.0)", archivo: null },
    ]);
  });
});

// Construye dist\MiniDeck (y, con Inno Setup 7, el instalador) desde el repo:
//
//   node installer/construir.mjs [--sin-iscc]
//
// Pasos (docs/plan-instalador.md, punto 6 y sesión I6):
//   1. Sin --sin-iscc: busca ISCC de Inno Setup 7 antes de nada (falla rápido).
//   2. Borra y crea dist\MiniDeck (solo esa carpeta, dentro del repo, sin enlaces).
//   3. node: zip oficial de installer\.cache\ (o bajado de https://nodejs.org),
//      verificado contra NODE_ZIP_SHA256 de versiones.mjs. Del zip salen solo
//      node.exe (a runtime\) y LICENSE (a LICENCIAS\node.txt), con un lector
//      de zip propio que busca esos dos nombres exactos.
//   4. app\: server\src\** y los cuatro archivos de la lista blanca; después
//      npm ci --omit=dev --ignore-scripts dentro de app\ (npm de desarrollo).
//   5. icons\: index.json, *.svg y LICENSE.
//   6. MiniDeck.ico (generar-ico.mjs) y MiniDeck.exe (bandeja/compilar.mjs).
//   7. LICENCIAS\: la de cada paquete de app\node_modules y la de icons, y LEEME.txt.
//   8. Revisión de contenido: lista blanca + lista "nunca entra".
//   9. Humo con runtime\node.exe: import('@jitsi/robotjs') y el servidor en
//      --bandeja --solo-local con datos temporales y puertos altos.
//  10. Sin --sin-iscc: compila installer\MiniDeck.iss si existe (I7), con
//      /DAppVersion=<x.y.z> leída de server\package.json.
//
// Sin shell y con argumentos fijos. Los mensajes llevan rutas relativas al
// repo, nunca rutas del usuario.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomInt } from "node:crypto";
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { get } from "node:https";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, win32 } from "node:path";
import { pipeline } from "node:stream/promises";
import { crc32, inflateRawSync } from "node:zlib";
import { compilar } from "./bandeja/compilar.mjs";
import { generarIco, SVG_ICONO } from "./icono/generar-ico.mjs";
import { INNO_MAJOR, NODE_VERSION, NODE_ZIP, NODE_ZIP_SHA256, NODE_ZIP_URL } from "./versiones.mjs";

export const REPO = resolve(import.meta.dirname, "..");
const SERVER = join(REPO, "server");
const ICONS = join(REPO, "icons");
const CACHE = join(REPO, "installer", ".cache");
const ISS = join(REPO, "installer", "MiniDeck.iss");
const INSTALADOR = join(REPO, "installer", "Output", "MiniDeck-Setup.exe");

/** Los cuatro archivos de server\ que entran junto a src\ (punto 6). */
const ARCHIVOS_APP = ["package.json", "package-lock.json", "buttons.example.json", "obs.example.json"];

// ---------- Mensajes sin rutas del usuario ----------

/** Ruta relativa al repo (o un marcador si está fuera). */
export function rel(ruta) {
  const r = relative(REPO, ruta);
  if (r === "") return ".";
  if (r.startsWith("..") || isAbsolute(r)) return "<fuera del repo>";
  return r;
}

const escapar = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Quita rutas absolutas conocidas (repo, temporal, carpeta del usuario) de un texto. */
export function sinRutas(texto) {
  let t = String(texto ?? "");
  for (const [ruta, marca] of [
    [REPO + "\\", ""],
    [REPO, "."],
    [tmpdir(), "<temporal>"],
    [homedir(), "<usuario>"],
  ]) {
    if (ruta && ruta.length > 3) t = t.replace(new RegExp(escapar(ruta), "gi"), marca);
  }
  return t;
}

// ---------- Revisión de contenido ----------

const NUNCA_ARCHIVO = [
  [/\.local(\.|$)/i, "*.local.*"],
  [/\.bak\.json$/i, "*.bak.json"],
  [/^\.env/i, ".env*"],
];
/** Carpetas de datos o de trabajo: no entran en ningún lado. */
const NUNCA_CARPETA = new Set(["logs", "iconos", ".stryker-tmp"]);
/**
 * Carpetas del repo y de server\ (test\, tools\, reports\, ios\, docs\): no
 * entran fuera de app\node_modules. Dentro, son parte de un paquete de
 * producción (p. ej. @jitsi/robotjs trae test\) y las cubre la lista blanca.
 */
const NUNCA_CARPETA_FUERA_DE_PAQUETES = new Set(["test", "tools", "reports", "ios", "docs"]);
/** Dependencias de desarrollo: no entran en ningún lado. */
const DE_DESARROLLO = new Set(["vitest", "@vitest", "typescript", "@stryker-mutator"]);

const dentroDePaquetes = (partes) => partes.length > 2 && partes[0] === "app" && partes[1] === "node_modules";

function carpetaPermitida(partes) {
  if (partes.length === 1) return ["runtime", "app", "icons", "LICENCIAS"].includes(partes[0]);
  return partes[0] === "app" && (partes[1] === "src" || partes[1] === "node_modules");
}

function archivoPermitido(partes) {
  const [primera, segunda] = partes;
  if (partes.length === 1) return primera === "MiniDeck.exe" || primera === "MiniDeck.ico";
  if (primera === "runtime") return partes.length === 2 && segunda === "node.exe";
  if (primera === "app") {
    if (partes.length === 2) return ARCHIVOS_APP.includes(segunda);
    return segunda === "src" || segunda === "node_modules";
  }
  if (primera === "icons") return partes.length === 2 && /^(index\.json|LICENSE|[^\\/]+\.svg)$/.test(segunda);
  if (primera === "LICENCIAS") return partes.length === 2 && /\.txt$/.test(segunda);
  return false;
}

function motivoNuncaCarpeta(nombre, partes) {
  const n = nombre.toLowerCase();
  if (NUNCA_CARPETA.has(n)) return `${n}\\`;
  if (DE_DESARROLLO.has(n)) return n;
  if (!dentroDePaquetes(partes) && NUNCA_CARPETA_FUERA_DE_PAQUETES.has(n)) return `${n}\\`;
  // Una carpeta ".env" o "x.local" tampoco: lo de adentro no lleva el patrón en su nombre.
  return motivoNuncaArchivo(nombre);
}

function motivoNuncaArchivo(nombre) {
  for (const [re, patron] of NUNCA_ARCHIVO) if (re.test(nombre)) return patron;
  return null;
}

function recorrer(abs, partes, problemas) {
  const entradas = readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const entrada of entradas) {
    const p = [...partes, entrada.name];
    const r = p.join("\\");
    const ruta = join(abs, entrada.name);
    const st = lstatSync(ruta);
    if (st.isSymbolicLink()) {
      problemas.push(`enlace (no se sigue): ${r}`);
    } else if (st.isDirectory()) {
      const nunca = motivoNuncaCarpeta(entrada.name, p);
      if (nunca) problemas.push(`nunca entra (${nunca}): ${r}\\`);
      else if (!carpetaPermitida(p)) problemas.push(`fuera de la lista blanca: ${r}\\`);
      else recorrer(ruta, p, problemas);
    } else if (st.isFile()) {
      const nunca = motivoNuncaArchivo(entrada.name);
      if (nunca) problemas.push(`nunca entra (${nunca}): ${r}`);
      else if (!archivoPermitido(p)) problemas.push(`fuera de la lista blanca: ${r}`);
    } else {
      problemas.push(`ni archivo ni carpeta: ${r}`);
    }
  }
}

/**
 * Recorre dist\MiniDeck y devuelve un problema por cada archivo o carpeta
 * que no debe estar (vacío = todo bien). Rutas relativas a dist\MiniDeck.
 */
export function revisarContenido(dist) {
  let st;
  try {
    st = lstatSync(dist);
  } catch {
    return ["dist\\MiniDeck no existe."];
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return ["dist\\MiniDeck no es una carpeta."];
  const problemas = [];
  recorrer(dist, [], problemas);
  return problemas;
}

// ---------- dist\MiniDeck ----------

/** Borra y crea <repo>\dist\MiniDeck. Nunca borra a través de un enlace ni fuera del repo. */
export function prepararDist(repo = REPO) {
  const padre = join(repo, "dist");
  const dist = join(padre, "MiniDeck");
  for (const [ruta, nombre] of [
    [padre, "dist\\"],
    [dist, "dist\\MiniDeck"],
  ]) {
    let st;
    try {
      st = lstatSync(ruta);
    } catch (e) {
      if (e.code === "ENOENT") continue;
      throw e;
    }
    if (st.isSymbolicLink()) throw new Error(`${nombre} es un enlace: no se borra nada a través de él (quítalo a mano).`);
    if (!st.isDirectory()) throw new Error(`${nombre} existe y no es una carpeta.`);
  }
  const raizReal = realpathSync(repo);
  mkdirSync(padre, { recursive: true });
  if (realpathSync(padre) !== join(raizReal, "dist")) throw new Error("dist\\ no queda dentro del repo.");
  rmSync(dist, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  mkdirSync(dist);
  if (realpathSync(dist) !== join(raizReal, "dist", "MiniDeck")) throw new Error("dist\\MiniDeck no queda dentro del repo.");
  return dist;
}

// ---------- node: SHA256, caché y descarga ----------

export function sha256Archivo(ruta) {
  return createHash("sha256").update(readFileSync(ruta)).digest("hex");
}

const MAX_DESCARGA = 200 * 1024 * 1024;

/** Baja `url` a `destino` por https, solo desde nodejs.org (hasta 3 redirecciones dentro de nodejs.org). */
export function descargarHttps(url, destino, redirecciones = 3) {
  return new Promise((ok, mal) => {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.hostname !== "nodejs.org") {
      mal(new Error("solo se baja de https://nodejs.org"));
      return;
    }
    const req = get(u, { timeout: 60_000 }, (res) => {
      const { statusCode = 0, headers } = res;
      if (statusCode >= 300 && statusCode < 400 && headers.location && redirecciones > 0) {
        res.resume();
        descargarHttps(new URL(headers.location, u).href, destino, redirecciones - 1).then(ok, mal);
        return;
      }
      if (statusCode !== 200) {
        res.resume();
        mal(new Error(`nodejs.org respondió HTTP ${statusCode}`));
        return;
      }
      let total = 0;
      res.on("data", (trozo) => {
        total += trozo.length;
        if (total > MAX_DESCARGA) req.destroy(new Error("la descarga es demasiado grande"));
      });
      pipeline(res, createWriteStream(destino)).then(ok, mal);
    });
    req.on("timeout", () => req.destroy(new Error("nodejs.org no respondió en 60 s")));
    req.on("error", mal);
  });
}

/**
 * El zip de node verificado: el de la caché si su SHA256 calza; si no (no
 * está o está corrupto), lo baja a un .part, lo verifica y solo entonces lo
 * deja con su nombre. Un SHA256 que no calza borra la descarga y falla.
 */
export async function obtenerZipNode({
  cacheDir = CACHE,
  nombre = NODE_ZIP,
  esperado = NODE_ZIP_SHA256,
  url = NODE_ZIP_URL,
  descargar = descargarHttps,
  log = console.log,
} = {}) {
  const ruta = join(cacheDir, nombre);
  const part = `${ruta}.part`;
  if (existsSync(ruta)) {
    if (sha256Archivo(ruta) === esperado) return { ruta, descargado: false };
    rmSync(ruta, { force: true });
    log(`La caché de ${nombre} no calzaba con su SHA256: se borró y se baja de nuevo.`);
  }
  mkdirSync(cacheDir, { recursive: true });
  rmSync(part, { force: true });
  log(`Bajando ${nombre} de nodejs.org...`);
  try {
    await descargar(url, part);
  } catch (e) {
    rmSync(part, { force: true });
    throw new Error(`No se pudo bajar ${nombre}: ${sinRutas(e?.message)}`);
  }
  const real = sha256Archivo(part);
  if (real !== esperado) {
    rmSync(part, { force: true });
    throw new Error(
      `El SHA256 de ${nombre} no calza con installer/versiones.mjs (dio ${real}): se borró la descarga.`,
    );
  }
  renameSync(part, ruta);
  return { ruta, descargado: true };
}

// ---------- Lector de zip (solo lo necesario para sacar dos archivos) ----------

const FIRMA_FIN = 0x06054b50;
const FIRMA_FIN64 = 0x06064b50;
const FIRMA_LOCALIZADOR64 = 0x07064b50;
const FIRMA_CENTRAL = 0x02014b50;
const FIRMA_LOCAL = 0x04034b50;

function zipDanado(detalle) {
  return new Error(`El zip de node está dañado (${detalle}).`);
}

/** Las entradas del directorio central: nombre, método, CRC, tamaños y offset local. */
function entradasZip(buf) {
  if (buf.length < 22) throw zipDanado("muy corto");
  let fin = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === FIRMA_FIN) {
      fin = i;
      break;
    }
  }
  if (fin < 0) throw zipDanado("sin directorio central");
  let total = buf.readUInt16LE(fin + 10);
  let tamCentral = buf.readUInt32LE(fin + 12);
  let inicioCentral = buf.readUInt32LE(fin + 16);
  if (total === 0xffff || tamCentral === 0xffffffff || inicioCentral === 0xffffffff) {
    const loc = fin - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== FIRMA_LOCALIZADOR64) throw zipDanado("zip64 sin localizador");
    const fin64 = Number(buf.readBigUInt64LE(loc + 8));
    if (fin64 + 56 > buf.length || buf.readUInt32LE(fin64) !== FIRMA_FIN64) throw zipDanado("zip64 sin fin");
    total = Number(buf.readBigUInt64LE(fin64 + 32));
    tamCentral = Number(buf.readBigUInt64LE(fin64 + 40));
    inicioCentral = Number(buf.readBigUInt64LE(fin64 + 48));
  }
  if (inicioCentral + tamCentral > buf.length) throw zipDanado("directorio central fuera del archivo");
  const entradas = [];
  let p = inicioCentral;
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== FIRMA_CENTRAL) throw zipDanado("entrada central");
    const flags = buf.readUInt16LE(p + 8);
    const metodo = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    let comprimido = buf.readUInt32LE(p + 20);
    let tamano = buf.readUInt32LE(p + 24);
    const largoNombre = buf.readUInt16LE(p + 28);
    const largoExtra = buf.readUInt16LE(p + 30);
    const largoComentario = buf.readUInt16LE(p + 32);
    let local = buf.readUInt32LE(p + 42);
    const nombre = buf.toString(flags & 0x800 ? "utf8" : "latin1", p + 46, p + 46 + largoNombre);
    if (tamano === 0xffffffff || comprimido === 0xffffffff || local === 0xffffffff) {
      // Campo extra zip64 (0x0001): solo trae los valores que quedaron en 0xFFFFFFFF, en este orden.
      let e = p + 46 + largoNombre;
      const finExtra = e + largoExtra;
      while (e + 4 <= finExtra) {
        const id = buf.readUInt16LE(e);
        const largo = buf.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (tamano === 0xffffffff) (tamano = Number(buf.readBigUInt64LE(q))), (q += 8);
          if (comprimido === 0xffffffff) (comprimido = Number(buf.readBigUInt64LE(q))), (q += 8);
          if (local === 0xffffffff) local = Number(buf.readBigUInt64LE(q));
          break;
        }
        e += 4 + largo;
      }
    }
    entradas.push({ nombre, flags, metodo, crc, comprimido, tamano, local });
    p += 46 + largoNombre + largoExtra + largoComentario;
  }
  return entradas;
}

/** Los bytes de una entrada, con su tamaño y CRC32 comprobados. */
function datosEntrada(buf, e) {
  if (e.flags & 0x1) throw zipDanado(`${e.nombre} viene cifrado`);
  const l = e.local;
  if (l + 30 > buf.length || buf.readUInt32LE(l) !== FIRMA_LOCAL) throw zipDanado(`cabecera local de ${e.nombre}`);
  const inicio = l + 30 + buf.readUInt16LE(l + 26) + buf.readUInt16LE(l + 28);
  const comprimido = buf.subarray(inicio, inicio + e.comprimido);
  if (comprimido.length !== e.comprimido) throw zipDanado(`${e.nombre} cortado`);
  let datos;
  if (e.metodo === 0) datos = Buffer.from(comprimido);
  else if (e.metodo === 8) {
    try {
      datos = inflateRawSync(comprimido, { maxOutputLength: Math.max(1, e.tamano) });
    } catch {
      throw zipDanado(`no se pudo descomprimir ${e.nombre}`);
    }
  } else throw zipDanado(`${e.nombre} usa el método ${e.metodo}`);
  if (datos.length !== e.tamano) throw zipDanado(`tamaño de ${e.nombre}`);
  if (crc32(datos) >>> 0 !== e.crc >>> 0) throw zipDanado(`el CRC32 de ${e.nombre} no calza`);
  return datos;
}

/**
 * Saca del zip oficial solo node-v<versión>-win-x64/node.exe (a
 * runtimeDir\node.exe) y node-v<versión>-win-x64/LICENSE (a
 * licenciasDir\node.txt). Busca esos dos nombres exactos: ninguna otra
 * entrada (con ../ o lo que sea) se escribe. Nada se escribe si algo falla.
 */
export function extraerNode(zip, { version = NODE_VERSION, runtimeDir, licenciasDir }) {
  const buf = readFileSync(zip);
  const entradas = entradasZip(buf);
  const prefijo = `node-v${version}-win-x64/`;
  const una = (nombre) => {
    const halladas = entradas.filter((e) => e.nombre === prefijo + nombre);
    if (halladas.length !== 1) {
      throw new Error(`El zip de node tiene que traer ${prefijo}${nombre} una vez (trae ${halladas.length}).`);
    }
    return datosEntrada(buf, halladas[0]);
  };
  const nodeExe = una("node.exe");
  const licencia = una("LICENSE");
  mkdirSync(runtimeDir, { recursive: true });
  mkdirSync(licenciasDir, { recursive: true });
  writeFileSync(join(runtimeDir, "node.exe"), nodeExe);
  writeFileSync(join(licenciasDir, "node.txt"), licencia);
}

// ---------- ISCC ----------

/** Una ruta absoluta de Windows (C:\... o \\servidor\...), o null. */
function absolutaWin(valor) {
  return typeof valor === "string" && /^([A-Za-z]:\\|\\\\)/.test(valor) ? valor : null;
}

/**
 * ISCC.exe de Inno Setup 7: la variable ISCC, %ProgramFiles%,
 * %ProgramFiles(x86)% y %LOCALAPPDATA%\Programs, en ese orden. null si no está.
 */
export function buscarIscc({ env = process.env, existe = existsSync } = {}) {
  const carpeta = `Inno Setup ${INNO_MAJOR}`;
  const pf = absolutaWin(env.ProgramFiles);
  const pf86 = absolutaWin(env["ProgramFiles(x86)"]);
  const local = absolutaWin(env.LOCALAPPDATA);
  const candidatas = [
    absolutaWin(env.ISCC),
    pf && win32.join(pf, carpeta, "ISCC.exe"),
    pf86 && win32.join(pf86, carpeta, "ISCC.exe"),
    local && win32.join(local, "Programs", carpeta, "ISCC.exe"),
  ].filter(Boolean);
  for (const ruta of candidatas) if (existe(ruta)) return ruta;
  return null;
}

/** Corre `ISCC --version` y exige 7.x.y. Devuelve { ok, version: "Inno Setup 7.x.y" } o { ok: false, motivo }. */
export function comprobarIscc(ruta, { run = spawnSync } = {}) {
  const r = run(ruta, ["--version"], { encoding: "utf8", windowsHide: true, shell: false, timeout: 30_000 });
  if (r.error) {
    const codigo = typeof r.error.code === "string" ? r.error.code : "error";
    return { ok: false, motivo: `No se pudo ejecutar ISCC (${codigo}).` };
  }
  const texto = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const m = /(?:^|[^\d.])(\d+)\.(\d+)\.(\d+)/.exec(texto);
  if (r.status !== 0 || !m || Number(m[1]) !== INNO_MAJOR) {
    const primera = texto.split(/\r?\n/).find((l) => l.trim() !== "")?.trim().slice(0, 80) ?? "";
    return {
      ok: false,
      motivo: `El ISCC encontrado no es Inno Setup ${INNO_MAJOR}.x (ISCC --version dijo: "${sinRutas(primera)}").`,
    };
  }
  return { ok: true, version: `Inno Setup ${m[1]}.${m[2]}.${m[3]}` };
}

// ---------- app\, icons\, ícono y bandeja ----------

/** Copia una carpeta entera; un enlace es un error (no se sigue ni se copia). */
function copiarCarpeta(origen, destino) {
  mkdirSync(destino, { recursive: true });
  for (const entrada of readdirSync(origen, { withFileTypes: true })) {
    const de = join(origen, entrada.name);
    const a = join(destino, entrada.name);
    const st = lstatSync(de);
    if (st.isSymbolicLink()) throw new Error(`${rel(de)} es un enlace: no se copia.`);
    if (st.isDirectory()) copiarCarpeta(de, a);
    else if (st.isFile()) copyFileSync(de, a);
    else throw new Error(`${rel(de)} no es ni archivo ni carpeta.`);
  }
}

function copiarArchivo(de, a) {
  const st = lstatSync(de);
  if (!st.isFile()) throw new Error(`${rel(de)} no es un archivo normal.`);
  copyFileSync(de, a);
}

function copiarApp(app) {
  copiarCarpeta(join(SERVER, "src"), join(app, "src"));
  for (const nombre of ARCHIVOS_APP) copiarArchivo(join(SERVER, nombre), join(app, nombre));
}

function copiarIconos(destino) {
  mkdirSync(destino);
  for (const entrada of readdirSync(ICONS, { withFileTypes: true })) {
    if (entrada.name === "index.json" || entrada.name === "LICENSE" || /^[^\\/]+\.svg$/.test(entrada.name)) {
      copiarArchivo(join(ICONS, entrada.name), join(destino, entrada.name));
    }
  }
}

/** Un entorno sin opciones de node heredadas que cambien qué se carga. */
function entornoLimpio() {
  const env = { ...process.env };
  for (const clave of Object.keys(env)) {
    if (/^(NODE_OPTIONS|NODE_PATH)$/i.test(clave)) delete env[clave];
  }
  return env;
}

/** npm ci --omit=dev --ignore-scripts en app\, con el npm que trae el node de desarrollo. */
function npmCi(app, log) {
  const npmCli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (!existsSync(npmCli)) {
    throw new Error("No encontré el npm del node de desarrollo (node_modules\\npm junto a node.exe).");
  }
  const r = spawnSync(process.execPath, [npmCli, "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: app,
    encoding: "utf8",
    windowsHide: true,
    shell: false,
    env: entornoLimpio(),
    timeout: 10 * 60_000,
  });
  const salida = sinRutas(`${r.stdout ?? ""}${r.stderr ?? ""}`).trim();
  if (r.error || r.status !== 0) {
    throw new Error(`npm ci falló (${r.error?.code ?? `código ${r.status}`}).${salida ? `\n${salida}` : ""}`);
  }
  if (salida) log(salida);
}

// ---------- LICENCIAS ----------

const ARCHIVO_LICENCIA = /^(licen[cs]e|copying)([.-][\w.-]*)?$/i;

function textoLicencia(meta) {
  if (typeof meta.license === "string") return meta.license;
  if (meta.license && typeof meta.license.type === "string") return meta.license.type;
  if (Array.isArray(meta.licenses)) return meta.licenses.map((l) => (typeof l === "string" ? l : l?.type)).join(" OR ");
  return "(sin campo license)";
}

function paquete(dir, lista) {
  const pj = join(dir, "package.json");
  if (!existsSync(pj)) return;
  const meta = JSON.parse(readFileSync(pj, "utf8"));
  const archivo = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && ARCHIVO_LICENCIA.test(e.name))
    .map((e) => e.name)
    .sort()[0];
  lista.push({
    nombre: String(meta.name),
    version: String(meta.version),
    licencia: textoLicencia(meta),
    archivo: archivo ? join(dir, archivo) : null,
  });
  paquetesEn(join(dir, "node_modules"), lista);
}

function paquetesEn(nm, lista) {
  if (!existsSync(nm)) return;
  for (const e of readdirSync(nm, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    if (e.name.startsWith("@")) {
      for (const s of readdirSync(join(nm, e.name), { withFileTypes: true })) {
        if (s.isDirectory()) paquete(join(nm, e.name, s.name), lista);
      }
    } else paquete(join(nm, e.name), lista);
  }
}

/** Cada paquete instalado en <app>\node_modules (con scope y anidados): nombre, versión, licencia y archivo. */
export function licenciasDePaquetes(app) {
  const lista = [];
  paquetesEn(join(app, "node_modules"), lista);
  return lista;
}

function escribirLicencias(dist, app) {
  const dir = join(dist, "LICENCIAS");
  mkdirSync(dir, { recursive: true });
  const filas = [["node", NODE_VERSION, "MIT (incluye las licencias de terceros de node)", "node.txt"]];
  // Set de íconos: origen en icons\index.json ("lucide-static 1.87.0"), licencia en icons\README.md.
  const origen = String(JSON.parse(readFileSync(join(ICONS, "index.json"), "utf8")).source ?? "icons");
  const [nombreIconos, versionIconos = "-"] = origen.split(/\s+/);
  copiarArchivo(join(ICONS, "LICENSE"), join(dir, "icons.txt"));
  filas.push([nombreIconos, versionIconos, "ISC (la parte de Feather: MIT)", "icons.txt"]);
  const paquetes = licenciasDePaquetes(app).sort((a, b) =>
    `${a.nombre}@${a.version}`.localeCompare(`${b.nombre}@${b.version}`),
  );
  for (const p of paquetes) {
    const destino = `${p.nombre.replace("/", "__")}-${p.version}.txt`;
    if (!/^[@a-z0-9._-]+\.txt$/i.test(destino)) throw new Error(`Nombre de paquete raro en node_modules: ${p.nombre}`);
    if (p.archivo) {
      copiarArchivo(p.archivo, join(dir, destino));
      filas.push([p.nombre, p.version, p.licencia, destino]);
    } else {
      filas.push([p.nombre, p.version, p.licencia, "(el paquete no trae archivo de licencia)"]);
    }
  }
  const ancho = [0, 1, 2].map((i) => Math.max(...filas.map((f) => f[i].length), 8));
  const linea = (f) => f.map((c, i) => (i < 3 ? c.padEnd(ancho[i]) : c)).join("  ");
  const texto = [
    "Licencias de lo que trae MiniDeck",
    "",
    "Cada archivo de esta carpeta es la licencia de un componente:",
    "",
    linea(["paquete", "versión", "licencia", "archivo"]),
    ...filas.map(linea),
    "",
    "Generado por installer/construir.mjs.",
    "",
  ].join("\r\n");
  writeFileSync(join(dir, "LEEME.txt"), "\uFEFF" + texto, "utf8");
  return paquetes.length;
}

// ---------- Humo ----------

function sePuedeUsar(puerto) {
  return new Promise((ok) => {
    const s = createServer();
    s.once("error", () => ok(false));
    s.listen(puerto, "127.0.0.1", () => s.close(() => ok(true)));
  });
}

/** Un puerto libre en 127.0.0.1 entre 50001 y 65000, distinto de `otro`. */
async function puertoLibre(otro) {
  for (let i = 0; i < 100; i++) {
    const p = randomInt(50001, 65001);
    if (p !== otro && (await sePuedeUsar(p))) return p;
  }
  throw new Error("No encontré un puerto libre por encima de 50000.");
}

function humoRobotjs(dist) {
  const codigo =
    "import('@jitsi/robotjs').then((m) => { const r = m.default ?? m; " +
    "if (typeof r.keyTap !== 'function') { console.error('robotjs sin keyTap'); process.exit(3); } })";
  const r = spawnSync(join(dist, "runtime", "node.exe"), ["-e", codigo], {
    cwd: join(dist, "app"),
    encoding: "utf8",
    windowsHide: true,
    shell: false,
    env: entornoLimpio(),
    timeout: 60_000,
  });
  if (r.error || r.status !== 0) {
    const salida = sinRutas(`${r.stdout ?? ""}${r.stderr ?? ""}`).trim();
    throw new Error(
      `Humo: @jitsi/robotjs no carga con runtime\\node.exe (${r.error?.code ?? `código ${r.status}`}).${salida ? `\n${salida}` : ""}`,
    );
  }
}

const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Las últimas líneas del log del humo, sin la carpeta temporal ni el token. */
function colaDelLog(datos, token) {
  const logs = join(datos, "logs");
  if (!existsSync(logs)) return "";
  const lineas = readdirSync(logs)
    .sort()
    .flatMap((n) => readFileSync(join(logs, n), "utf8").split(/\r?\n/));
  return sinRutas(lineas.slice(-30).join("\n").split(datos).join("<temporal>").split(token).join("<token>")).trim();
}

/**
 * app\src\index.ts --bandeja --solo-local --data-dir <temporal>: espera
 * panel-url.local.json (máx. 20 s), cierra stdin y exige salida 0. Solo
 * cierra el proceso que crea (por su handle); borra la carpeta temporal.
 */
async function humoServidor(dist) {
  const datos = mkdtempSync(join(tmpdir(), "minideck-humo-"));
  const token = randomBytes(32).toString("hex");
  let hijo;
  let termino = null;
  try {
    const port = await puertoLibre();
    const panelPort = await puertoLibre(port);
    writeFileSync(
      join(datos, "config.local.json"),
      JSON.stringify({ port, panelPort, token, allowShell: false, allowScreen: false, panel: true }, null, 2) + "\n",
    );
    hijo = spawn(join(dist, "runtime", "node.exe"), [join(dist, "app", "src", "index.ts"), "--bandeja", "--solo-local", "--data-dir", datos], {
      cwd: join(dist, "app"),
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
      shell: false,
      env: entornoLimpio(),
    });
    const salida = new Promise((ok) => {
      hijo.once("error", (error) => ok((termino = { error })));
      hijo.once("exit", (code, signal) => ok((termino = { code, signal })));
    });
    hijo.stdin.on("error", () => {});
    const urlPanel = join(datos, "panel-url.local.json");
    const limite = Date.now() + 20_000;
    while (!termino && !existsSync(urlPanel) && Date.now() < limite) await esperar(200);
    if (termino) {
      throw new Error(
        `Humo: el servidor terminó antes de escribir panel-url.local.json (${termino.error?.code ?? `código ${termino.code}`}).\n${colaDelLog(datos, token)}`,
      );
    }
    if (!existsSync(urlPanel)) throw new Error(`Humo: no apareció panel-url.local.json en 20 s.\n${colaDelLog(datos, token)}`);
    const { url } = JSON.parse(readFileSync(urlPanel, "utf8"));
    if (typeof url !== "string" || !url.startsWith(`http://127.0.0.1:${panelPort}/`)) {
      throw new Error("Humo: panel-url.local.json no apunta al panel de prueba.");
    }
    hijo.stdin.end();
    const fin = await Promise.race([salida, esperar(15_000).then(() => null)]);
    if (!fin) throw new Error(`Humo: el servidor no terminó 15 s después de cerrar stdin.\n${colaDelLog(datos, token)}`);
    if (fin.code !== 0) {
      throw new Error(`Humo: el servidor salió con ${fin.error?.code ?? `código ${fin.code}`} (se esperaba 0).\n${colaDelLog(datos, token)}`);
    }
  } finally {
    if (hijo && !termino && hijo.exitCode === null) {
      hijo.kill();
      await Promise.race([new Promise((ok) => hijo.once("exit", ok)), esperar(5_000)]);
    }
    rmSync(datos, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

// ---------- Inno Setup ----------

const VERSION_XYZ = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

/** La versión de server/package.json (texto del archivo). Solo x.y.z: nada más llega a la línea de ISCC. */
export function versionApp(textoPackageJson) {
  const version = JSON.parse(textoPackageJson)?.version;
  if (typeof version !== "string" || !VERSION_XYZ.test(version)) {
    throw new Error(`server/package.json tiene que tener "version" con la forma x.y.z (tiene ${JSON.stringify(version)}).`);
  }
  return version;
}

/** Los argumentos de ISCC: /DAppVersion=<x.y.z> y después el .iss (las opciones van antes del script). */
export function argumentosIscc(iss, version) {
  if (!VERSION_XYZ.test(String(version))) throw new Error("AppVersion tiene que ser x.y.z.");
  return [`/DAppVersion=${version}`, iss];
}

function compilarInstalador(iscc, log) {
  rmSync(INSTALADOR, { force: true });
  const version = versionApp(readFileSync(join(SERVER, "package.json"), "utf8"));
  log(`AppVersion ${version} (server/package.json)`);
  const r = spawnSync(iscc, argumentosIscc(ISS, version), { cwd: REPO, encoding: "utf8", windowsHide: true, shell: false, timeout: 15 * 60_000 });
  const salida = sinRutas(`${r.stdout ?? ""}${r.stderr ?? ""}`).trim();
  if (r.error || r.status !== 0) {
    throw new Error(`ISCC falló (${r.error?.code ?? `código ${r.status}`}).${salida ? `\n${salida}` : ""}`);
  }
  if (!existsSync(INSTALADOR)) throw new Error(`ISCC terminó pero no aparece ${rel(INSTALADOR)}.`);
  log(`Instalador: ${rel(INSTALADOR)}`);
  log(`SHA256: ${sha256Archivo(INSTALADOR)}`);
}

// ---------- Línea de comandos ----------

export async function main(args, { log = console.log, error = console.error } = {}) {
  if (args.some((a) => a !== "--sin-iscc")) {
    error("Uso: node installer/construir.mjs [--sin-iscc]");
    return 2;
  }
  const sinIscc = args.includes("--sin-iscc");
  const paso = (texto) => log(`== ${texto}`);
  try {
    let iscc = null;
    if (!sinIscc) {
      paso("ISCC");
      iscc = buscarIscc();
      if (!iscc) {
        throw new Error(
          `No encontré ISCC de Inno Setup ${INNO_MAJOR} (variable ISCC, %ProgramFiles%, %ProgramFiles(x86)% o ` +
            `%LOCALAPPDATA%\\Programs, carpeta "Inno Setup ${INNO_MAJOR}"). Instálalo (U0) o usa --sin-iscc.`,
        );
      }
      const c = comprobarIscc(iscc);
      if (!c.ok) throw new Error(c.motivo);
      log(c.version);
    }

    paso("dist\\MiniDeck");
    const dist = prepararDist();
    const app = join(dist, "app");

    paso(`node ${NODE_VERSION}`);
    const zip = await obtenerZipNode({ log });
    log(`${rel(zip.ruta)}: SHA256 ok${zip.descargado ? " (recién bajado)" : " (de la caché)"}`);
    extraerNode(zip.ruta, { runtimeDir: join(dist, "runtime"), licenciasDir: join(dist, "LICENCIAS") });

    paso("app\\");
    copiarApp(app);
    npmCi(app, log);

    paso("icons\\");
    copiarIconos(join(dist, "icons"));

    paso("MiniDeck.ico y MiniDeck.exe");
    const ico = join(dist, "MiniDeck.ico");
    writeFileSync(ico, generarIco(readFileSync(SVG_ICONO, "utf8")));
    const bandeja = compilar({ ico, out: join(dist, "MiniDeck.exe") });
    if (!bandeja.ok) throw new Error(`No se pudo compilar la bandeja: ${sinRutas(bandeja.motivo)}`);

    paso("LICENCIAS\\");
    const n = escribirLicencias(dist, app);
    log(`${n} paquetes de producción + node + icons`);

    paso("Revisión de contenido");
    const revisar = () => {
      const problemas = revisarContenido(dist);
      if (problemas.length > 0) {
        throw new Error(`La revisión de contenido encontró ${problemas.length} problema(s):\n${problemas.join("\n")}`);
      }
    };
    revisar();
    log("OK: solo la lista blanca, nada de la lista \"nunca entra\".");

    paso("Humo");
    humoRobotjs(dist);
    log("OK: @jitsi/robotjs carga con runtime\\node.exe.");
    await humoServidor(dist);
    log("OK: --bandeja --solo-local arrancó, escribió panel-url y salió con 0 al cerrar stdin.");
    revisar();

    if (sinIscc) {
      log(`dist listo: ${rel(dist)} (sin ISCC: --sin-iscc).`);
      return 0;
    }
    paso("Instalador");
    if (!existsSync(ISS)) {
      log(`dist listo; falta MiniDeck.iss (I7)`);
      return 0;
    }
    compilarInstalador(iscc, log);
    return 0;
  } catch (e) {
    error(`construir: ${sinRutas(e?.message ?? e)}`);
    error("dist\\MiniDeck puede haber quedado a medias: no lo uses; vuelve a correr el build.");
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));

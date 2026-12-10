// Genera el .ico de MiniDeck desde installer/icono/minideck.svg.
//
//   node installer/icono/generar-ico.mjs <salida.ico>
//
// Sin dependencias. Entiende SOLO un subconjunto de SVG: un <svg> con
// viewBox="0 0 256 256" y dentro <rect> y <circle> autocerrados con rellenos
// planos #RRGGBB (más comentarios). Cualquier otro elemento o atributo es un
// error con su nombre. Rasteriza con supermuestreo 4x4, codifica PNG RGBA con
// node:zlib (nivel 9, sin fecha ni texto) y arma un .ico con entradas PNG.
// Dos corridas con el mismo node dan los mismos bytes. El .ico no se versiona.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";

export const TAMANOS = [16, 20, 24, 32, 40, 48, 64, 256];
export const SVG_ICONO = resolve(import.meta.dirname, "minideck.svg");

const LADO = 256; // viewBox 0 0 256 256
const MAX_FIGURAS = 64;
const MUESTRAS = 4; // 4x4 por píxel
const MAX_VALOR = 10000; // |número| máximo en un atributo

// ---------- Lectura del SVG ----------

const COLOR = /^#[0-9A-Fa-f]{6}$/;
const NUM = /^\d+(?:\.\d+)?$/; // sin signo, sin exponente, sin unidades
const NUM_SIGNO = /^-?\d+(?:\.\d+)?$/;

/** Atributos de cada elemento: tipo de valor y si es obligatorio. Se consulta con Object.hasOwn. */
const ESQUEMA = {
  rect: {
    x: { valor: "coord" },
    y: { valor: "coord" },
    width: { valor: "tam", obligatorio: true },
    height: { valor: "tam", obligatorio: true },
    rx: { valor: "tam" },
    fill: { valor: "color", obligatorio: true },
    stroke: { valor: "color" },
    "stroke-width": { valor: "tam" },
  },
  circle: {
    cx: { valor: "coord" },
    cy: { valor: "coord" },
    r: { valor: "tam", obligatorio: true },
    fill: { valor: "color", obligatorio: true },
    stroke: { valor: "color" },
    "stroke-width": { valor: "tam" },
  },
};

const ATRIBUTO = /\s+([^\s=<>"'/]+)="([^"<>&]*)"/y;
const ETIQUETA = /<([A-Za-z][\w:.-]*)/y;

/** Lee los atributos de `texto` (solo nombre="valor") y falla si hay repetidos o basura. */
function leerAtributos(texto, elemento) {
  const attrs = new Map();
  ATRIBUTO.lastIndex = 0;
  let fin = 0;
  for (let m = ATRIBUTO.exec(texto); m; m = ATRIBUTO.exec(texto)) {
    if (attrs.has(m[1])) throw new Error(`<${elemento}>: atributo repetido ${m[1]}`);
    attrs.set(m[1], m[2]);
    fin = ATRIBUTO.lastIndex;
  }
  if (texto.slice(fin).trim() !== "") {
    throw new Error(`<${elemento}>: etiqueta mal formada (solo atributos nombre="valor" con comillas dobles)`);
  }
  return attrs;
}

function validarValor(elemento, nombre, valor, tipo) {
  const ok =
    tipo === "color"
      ? COLOR.test(valor)
      : (tipo === "tam" ? NUM : NUM_SIGNO).test(valor) && Math.abs(Number(valor)) <= MAX_VALOR;
  if (!ok) {
    const espera =
      tipo === "color" ? "#RRGGBB" : tipo === "tam" ? `un número de 0 a ${MAX_VALOR}` : `un número de -${MAX_VALOR} a ${MAX_VALOR}`;
    throw new Error(`<${elemento}>: atributo ${nombre} inválido "${valor}" (se espera ${espera})`);
  }
  return tipo === "color" ? valor : Number(valor);
}

/** Convierte el elemento ya leído en una figura: { tipo, ...medidas, relleno, borde, grosor }. */
function figura(elemento, attrs) {
  if (!Object.hasOwn(ESQUEMA, elemento)) throw new Error(`elemento no permitido: <${elemento}>`);
  const esquema = ESQUEMA[elemento];
  const v = Object.create(null);
  for (const [nombre, valor] of attrs) {
    if (!Object.hasOwn(esquema, nombre)) throw new Error(`<${elemento}>: atributo no permitido "${nombre}"`);
    v[nombre] = validarValor(elemento, nombre, valor, esquema[nombre].valor);
  }
  for (const [nombre, regla] of Object.entries(esquema)) {
    if (regla.obligatorio && !(nombre in v)) throw new Error(`<${elemento}>: falta el atributo ${nombre}`);
  }
  const pintura = {
    relleno: v.fill,
    borde: v.stroke ?? null,
    grosor: v.stroke === undefined ? 0 : (v["stroke-width"] ?? 1),
  };
  if (elemento === "rect") {
    return { tipo: "rect", x: v.x ?? 0, y: v.y ?? 0, ancho: v.width, alto: v.height, rx: v.rx ?? 0, ...pintura };
  }
  return { tipo: "circle", cx: v.cx ?? 0, cy: v.cy ?? 0, r: v.r, ...pintura };
}

/**
 * Lee el SVG y devuelve sus figuras en orden de dibujo. Lanza un Error con el
 * nombre del elemento ante cualquier cosa fuera del subconjunto.
 */
export function leerSvg(texto) {
  if (typeof texto !== "string") throw new TypeError("leerSvg espera el texto del SVG");
  // Comentarios fuera; uno sin cerrar queda como "<!--" y falla más abajo.
  const limpio = texto.replace(/<!--[\s\S]*?-->/g, "");
  const raiz = /^\s*<svg(\s[^<>]*)?>([\s\S]*)<\/svg>\s*$/.exec(limpio);
  if (!raiz) throw new Error("se esperaba un único <svg ...>...</svg> sin nada antes ni después");
  const attrsSvg = leerAtributos(raiz[1] ?? "", "svg");
  for (const nombre of attrsSvg.keys()) {
    if (nombre !== "xmlns" && nombre !== "viewBox") throw new Error(`<svg>: atributo no permitido "${nombre}"`);
  }
  if (attrsSvg.get("viewBox") !== `0 0 ${LADO} ${LADO}`) {
    throw new Error(`<svg>: el viewBox debe ser "0 0 ${LADO} ${LADO}"`);
  }
  if (attrsSvg.has("xmlns") && attrsSvg.get("xmlns") !== "http://www.w3.org/2000/svg") {
    throw new Error("<svg>: xmlns inválido");
  }

  const cuerpo = raiz[2];
  const figuras = [];
  let i = 0;
  while (i < cuerpo.length) {
    if (/\s/.test(cuerpo[i])) {
      i += 1;
      continue;
    }
    if (cuerpo[i] !== "<") throw new Error(`texto no permitido dentro del <svg> en la posición ${i}`);
    ETIQUETA.lastIndex = i;
    const etiqueta = ETIQUETA.exec(cuerpo);
    if (!etiqueta) throw new Error(`contenido no permitido dentro del <svg> en la posición ${i}`);
    const elemento = etiqueta[1];
    if (!Object.hasOwn(ESQUEMA, elemento)) throw new Error(`elemento no permitido: <${elemento}>`);
    const cierre = cuerpo.indexOf(">", ETIQUETA.lastIndex);
    if (cierre === -1 || cuerpo[cierre - 1] !== "/") {
      throw new Error(`<${elemento}>: debe ser una etiqueta autocerrada (<${elemento} .../>)`);
    }
    const attrs = leerAtributos(cuerpo.slice(ETIQUETA.lastIndex, cierre - 1), elemento);
    figuras.push(figura(elemento, attrs));
    if (figuras.length > MAX_FIGURAS) throw new Error(`más de ${MAX_FIGURAS} figuras en el SVG`);
    i = cierre + 1;
  }
  if (figuras.length === 0) throw new Error("el SVG no tiene ninguna figura");
  return figuras;
}

// ---------- Rasterizado ----------

/** ¿El punto (px, py) cae dentro del rect redondeado [x0, x1] x [y0, y1] con radio r? */
function dentroRect(px, py, x0, y0, x1, y1, r) {
  if (x1 <= x0 || y1 <= y0 || px < x0 || px > x1 || py < y0 || py > y1) return false;
  const rr = Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2);
  const dx = Math.max(x0 + rr - px, 0, px - (x1 - rr));
  const dy = Math.max(y0 + rr - py, 0, py - (y1 - rr));
  return dx * dx + dy * dy <= rr * rr;
}

/** Color [r, g, b] que pinta la figura en el punto (borde encima del relleno), o null. */
function colorEn(f, px, py) {
  const m = f.grosor / 2;
  if (f.tipo === "rect") {
    const x1 = f.x + f.ancho;
    const y1 = f.y + f.alto;
    // SVG recorta rx a la mitad del lado antes de engrosar el borde.
    const rx = Math.min(f.rx, f.ancho / 2, f.alto / 2);
    if (f.grosor > 0 && f.ancho > 0 && f.alto > 0) {
      const fuera = dentroRect(px, py, f.x - m, f.y - m, x1 + m, y1 + m, rx + m);
      const dentro = dentroRect(px, py, f.x + m, f.y + m, x1 - m, y1 - m, Math.max(rx - m, 0));
      if (fuera && !dentro) return f.borde;
    }
    return dentroRect(px, py, f.x, f.y, x1, y1, rx) ? f.relleno : null;
  }
  const d2 = (px - f.cx) ** 2 + (py - f.cy) ** 2;
  if (f.r <= 0) return null;
  if (f.grosor > 0) {
    const ri = Math.max(f.r - m, 0);
    if (d2 <= (f.r + m) ** 2 && d2 > ri * ri) return f.borde;
  }
  return d2 <= f.r * f.r ? f.relleno : null;
}

const rgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

/**
 * Rasteriza las figuras a `tamano` x `tamano` px. Devuelve un Buffer RGBA sin
 * premultiplicar. Cada píxel es el promedio de 4x4 muestras; como todo es
 * opaco, cada muestra es un color o nada, y el alfa sale en dieciseisavos.
 */
export function rasterizar(figuras, tamano) {
  if (!Number.isInteger(tamano) || tamano < 1 || tamano > LADO) {
    throw new Error(`tamaño inválido: ${tamano} (entero de 1 a ${LADO})`);
  }
  const listas = figuras.map((f) => ({ ...f, relleno: rgb(f.relleno), borde: f.borde ? rgb(f.borde) : null }));
  const escala = LADO / tamano;
  const total = MUESTRAS * MUESTRAS;
  const salida = Buffer.alloc(tamano * tamano * 4);
  for (let py = 0; py < tamano; py += 1) {
    for (let px = 0; px < tamano; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let sy = 0; sy < MUESTRAS; sy += 1) {
        for (let sx = 0; sx < MUESTRAS; sx += 1) {
          const x = (px + (sx + 0.5) / MUESTRAS) * escala;
          const y = (py + (sy + 0.5) / MUESTRAS) * escala;
          let c = null;
          for (const f of listas) c = colorEn(f, x, y) ?? c;
          if (c) {
            r += c[0];
            g += c[1];
            b += c[2];
            n += 1;
          }
        }
      }
      const o = (py * tamano + px) * 4;
      if (n > 0) {
        salida[o] = Math.round(r / n);
        salida[o + 1] = Math.round(g / n);
        salida[o + 2] = Math.round(b / n);
        salida[o + 3] = Math.round((n * 255) / total);
      }
    }
  }
  return salida;
}

// ---------- PNG e ICO ----------

function chunk(tipo, datos) {
  const cabeza = Buffer.alloc(8);
  cabeza.writeUInt32BE(datos.length, 0);
  cabeza.write(tipo, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([cabeza.subarray(4), datos])) >>> 0, 0);
  return Buffer.concat([cabeza, datos, crc]);
}

/** PNG RGBA de 8 bits: solo IHDR, IDAT e IEND (sin fecha ni texto). Filtro 0 en cada fila. */
export function codificarPng(rgba, tamano) {
  if (rgba.length !== tamano * tamano * 4) throw new Error("codificarPng: el largo no coincide con el tamaño");
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(tamano, 0);
  ihdr.writeUInt32BE(tamano, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA, deflate, filtro adaptativo, sin entrelazado
  const fila = tamano * 4;
  const crudo = Buffer.alloc(tamano * (fila + 1));
  for (let y = 0; y < tamano; y += 1) rgba.copy(crudo, y * (fila + 1) + 1, y * fila, (y + 1) * fila);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(crudo, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** .ico con una entrada PNG de 32 bits por imagen: [{ tamano, png }]. */
export function armarIco(imagenes) {
  const cabeza = Buffer.alloc(6 + 16 * imagenes.length);
  cabeza.writeUInt16LE(0, 0);
  cabeza.writeUInt16LE(1, 2); // 1 = ícono
  cabeza.writeUInt16LE(imagenes.length, 4);
  let offset = cabeza.length;
  imagenes.forEach(({ tamano, png }, i) => {
    const o = 6 + 16 * i;
    cabeza[o] = tamano === 256 ? 0 : tamano; // 0 significa 256
    cabeza[o + 1] = tamano === 256 ? 0 : tamano;
    cabeza[o + 2] = 0; // sin paleta
    cabeza[o + 3] = 0;
    cabeza.writeUInt16LE(1, o + 4); // planos
    cabeza.writeUInt16LE(32, o + 6); // bits por píxel
    cabeza.writeUInt32LE(png.length, o + 8);
    cabeza.writeUInt32LE(offset, o + 12);
    offset += png.length;
  });
  return Buffer.concat([cabeza, ...imagenes.map((im) => im.png)]);
}

/** Del texto del SVG al .ico completo (los 8 tamaños). */
export function generarIco(textoSvg) {
  const figuras = leerSvg(textoSvg);
  return armarIco(TAMANOS.map((tamano) => ({ tamano, png: codificarPng(rasterizar(figuras, tamano), tamano) })));
}

// ---------- Línea de comandos ----------

/** Devuelve el código de salida. `opciones.error` y `opciones.log` reemplazan a la consola. */
export function main(args, { error = console.error, log = console.log } = {}) {
  if (args.length !== 1 || args[0].startsWith("-")) {
    error("Uso: node installer/icono/generar-ico.mjs <salida.ico>");
    return 2;
  }
  try {
    const ico = generarIco(readFileSync(SVG_ICONO, "utf8"));
    writeFileSync(args[0], ico);
    log(`${args[0]}: ${ico.length} bytes, ${TAMANOS.length} tamaños`);
    return 0;
  } catch (e) {
    error(`generar-ico: ${e.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

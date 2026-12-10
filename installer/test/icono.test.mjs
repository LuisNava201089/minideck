// Pruebas del ícono de MiniDeck y de su generador .ico (sesión I4).
//
//   node --test installer/test/
//
// Sin dependencias y sin procesos: todo corre dentro de este node. Lo único
// que se escribe en disco va a una carpeta temporal que la prueba crea y borra.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import * as gen from "../icono/generar-ico.mjs";

const SVG_FILE = resolve(import.meta.dirname, "..", "icono", "minideck.svg");
const TAMANOS = [16, 20, 24, 32, 40, 48, 64, 256];
const FIRMA_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ACENTO = [0x4c, 0x8d, 0xff];

/** Devuelve la función exportada `nombre` o falla con una aserción clara. */
function fn(nombre) {
  assert.equal(typeof gen[nombre], "function", `generar-ico.mjs no exporta la función ${nombre}`);
  return gen[nombre];
}

const leerSvg = () => readFileSync(SVG_FILE, "utf8");

// ---------- Lectura independiente de ICO y PNG (no reusa el generador) ----------

const CRC_TABLA = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLA[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Entradas del directorio ICO: [{ ancho, alto, bits, png }]. */
function leerIco(ico) {
  assert.ok(ico.length >= 6, "ICO demasiado corto");
  assert.equal(ico.readUInt16LE(0), 0, "ICONDIR.reserved debe ser 0");
  assert.equal(ico.readUInt16LE(2), 1, "ICONDIR.type debe ser 1 (ícono)");
  const cuenta = ico.readUInt16LE(4);
  const entradas = [];
  for (let i = 0; i < cuenta; i += 1) {
    const o = 6 + i * 16;
    const ancho = ico[o] === 0 ? 256 : ico[o];
    const alto = ico[o + 1] === 0 ? 256 : ico[o + 1];
    assert.equal(ico[o + 2], 0, "colorCount debe ser 0");
    assert.equal(ico[o + 3], 0, "reserved de la entrada debe ser 0");
    assert.equal(ico.readUInt16LE(o + 4), 1, "planes debe ser 1");
    const bits = ico.readUInt16LE(o + 6);
    const largo = ico.readUInt32LE(o + 8);
    const inicio = ico.readUInt32LE(o + 12);
    assert.ok(inicio + largo <= ico.length, `la entrada ${i} se sale del archivo`);
    entradas.push({ ancho, alto, bits, png: ico.subarray(inicio, inicio + largo) });
  }
  return entradas;
}

/** Chunks de un PNG, comprobando firma y CRC de cada uno. */
function leerChunks(png) {
  assert.deepEqual(png.subarray(0, 8), FIRMA_PNG, "firma PNG inválida");
  const chunks = [];
  let o = 8;
  while (o < png.length) {
    assert.ok(o + 12 <= png.length, "chunk truncado");
    const largo = png.readUInt32BE(o);
    const tipo = png.toString("latin1", o + 4, o + 8);
    assert.ok(o + 12 + largo <= png.length, `chunk ${tipo} truncado`);
    const datos = png.subarray(o + 8, o + 8 + largo);
    const crc = png.readUInt32BE(o + 8 + largo);
    assert.equal(crc, crc32(png.subarray(o + 4, o + 8 + largo)), `CRC inválido en ${tipo}`);
    chunks.push({ tipo, datos });
    o += 12 + largo;
  }
  return chunks;
}

/** Decodifica un PNG RGBA de 8 bits (los cinco filtros) a { ancho, alto, rgba }. */
function decodificarPng(png) {
  const chunks = leerChunks(png);
  const ihdr = chunks[0].datos;
  const ancho = ihdr.readUInt32BE(0);
  const alto = ihdr.readUInt32BE(4);
  const crudo = inflateSync(Buffer.concat(chunks.filter((c) => c.tipo === "IDAT").map((c) => c.datos)));
  const fila = ancho * 4;
  assert.equal(crudo.length, alto * (fila + 1), "largo de los datos descomprimidos");
  const rgba = Buffer.alloc(alto * fila);
  for (let y = 0; y < alto; y += 1) {
    const filtro = crudo[y * (fila + 1)];
    for (let x = 0; x < fila; x += 1) {
      const v = crudo[y * (fila + 1) + 1 + x];
      const a = x >= 4 ? rgba[y * fila + x - 4] : 0;
      const b = y > 0 ? rgba[(y - 1) * fila + x] : 0;
      const c = x >= 4 && y > 0 ? rgba[(y - 1) * fila + x - 4] : 0;
      let pred;
      if (filtro === 0) pred = 0;
      else if (filtro === 1) pred = a;
      else if (filtro === 2) pred = b;
      else if (filtro === 3) pred = (a + b) >> 1;
      else if (filtro === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else assert.fail(`filtro PNG desconocido: ${filtro}`);
      rgba[y * fila + x] = (v + pred) & 0xff;
    }
  }
  return { ancho, alto, rgba };
}

const pixel = ({ ancho, rgba }, x, y) => [...rgba.subarray((y * ancho + x) * 4, (y * ancho + x) * 4 + 4)];

function cercano(real, esperado, tol, que) {
  for (let i = 0; i < esperado.length; i += 1) {
    assert.ok(Math.abs(real[i] - esperado[i]) <= tol, `${que}: canal ${i} = ${real[i]}, se esperaba ${esperado[i]} ±${tol}`);
  }
}

/** SVG mínimo válido con el cuerpo dado. */
const svgCon = (cuerpo, raiz = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"') =>
  `<svg ${raiz}>\n${cuerpo}\n</svg>\n`;

const RECT_OK = '<rect x="0" y="0" width="256" height="256" rx="32" fill="#161A21"/>';

// ---------- El .ico del ícono real ----------

describe("ícono de MiniDeck (.ico)", () => {
  test("tiene las 8 entradas con sus tamaños, 32 bits y PNG", () => {
    const ico = fn("generarIco")(leerSvg());
    const entradas = leerIco(ico);
    assert.deepEqual(entradas.map((e) => e.ancho), TAMANOS);
    assert.deepEqual(entradas.map((e) => e.alto), TAMANOS);
    for (const e of entradas) {
      assert.equal(e.bits, 32, `bits de la entrada ${e.ancho}`);
      assert.deepEqual(e.png.subarray(0, 8), FIRMA_PNG, `la entrada ${e.ancho} no es PNG`);
    }
  });

  test("cada PNG tiene firma, IHDR (RGBA 8 bits, su tamaño) y CRC válidos, y solo IHDR/IDAT/IEND", () => {
    const entradas = leerIco(fn("generarIco")(leerSvg()));
    for (const e of entradas) {
      const chunks = leerChunks(e.png);
      assert.equal(chunks[0].tipo, "IHDR", "el primer chunk debe ser IHDR");
      const ihdr = chunks[0].datos;
      assert.equal(ihdr.length, 13);
      assert.equal(ihdr.readUInt32BE(0), e.ancho, "ancho del IHDR");
      assert.equal(ihdr.readUInt32BE(4), e.alto, "alto del IHDR");
      assert.deepEqual([...ihdr.subarray(8)], [8, 6, 0, 0, 0], "RGBA de 8 bits, sin entrelazado");
      assert.equal(chunks.at(-1).tipo, "IEND", "el último chunk debe ser IEND");
      // Sin fecha (tIME), texto (tEXt/zTXt/iTXt) ni ningún otro metadato.
      assert.deepEqual(
        [...new Set(chunks.map((c) => c.tipo))].sort(),
        ["IDAT", "IEND", "IHDR"],
        `chunks de la entrada ${e.ancho}`,
      );
    }
  });

  test("a 256 px el centro de la tecla de acento es #4C8DFF y una esquina es transparente", () => {
    const entradas = leerIco(fn("generarIco")(leerSvg()));
    const img = decodificarPng(entradas.find((e) => e.ancho === 256).png);
    // La tecla de acento es la de arriba a la izquierda: x, y de 32 a 112.
    cercano(pixel(img, 72, 72), [...ACENTO, 255], 2, "centro de la tecla de acento");
    assert.equal(pixel(img, 0, 0)[3], 0, "la esquina (0,0) debe ser transparente");
    assert.equal(pixel(img, 255, 255)[3], 0, "la esquina (255,255) debe ser transparente");
  });

  test("a 16 px se lee como cuadrado con cuatro teclas (acento arriba a la izquierda)", () => {
    const entradas = leerIco(fn("generarIco")(leerSvg()));
    const img = decodificarPng(entradas.find((e) => e.ancho === 16).png);
    const claro = [0xf1, 0xf3, 0xf6, 255];
    cercano(pixel(img, 4, 4), [...ACENTO, 255], 2, "tecla de acento a 16 px");
    cercano(pixel(img, 11, 4), claro, 2, "tecla arriba a la derecha a 16 px");
    cercano(pixel(img, 4, 11), claro, 2, "tecla abajo a la izquierda a 16 px");
    cercano(pixel(img, 11, 11), claro, 2, "tecla abajo a la derecha a 16 px");
    // Entre las teclas se ve el fondo, opaco.
    cercano(pixel(img, 8, 4), [0x16, 0x1a, 0x21, 255], 2, "separación entre teclas a 16 px");
    assert.equal(pixel(img, 0, 0)[3], 0, "esquina transparente a 16 px");
  });

  test("dos corridas dan los mismos bytes (también por la línea de comandos)", () => {
    const a = fn("generarIco")(leerSvg());
    const b = fn("generarIco")(leerSvg());
    assert.ok(Buffer.isBuffer(a));
    assert.deepEqual(a, b);

    const main = fn("main");
    const dir = mkdtempSync(join(tmpdir(), "minideck-ico-"));
    try {
      const uno = join(dir, "uno.ico");
      const dos = join(dir, "dos.ico");
      assert.equal(main([uno]), 0);
      assert.equal(main([dos]), 0);
      assert.deepEqual(readFileSync(uno), readFileSync(dos));
      assert.deepEqual(readFileSync(uno), a);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("la línea de comandos sin salida devuelve un código de error y no escribe nada", () => {
    const main = fn("main");
    const errores = [];
    assert.notEqual(main([], { error: (m) => errores.push(m) }), 0);
    assert.match(errores.join("\n"), /Uso: node installer\/icono\/generar-ico\.mjs <salida\.ico>/);
  });

  test("adversarial: salida en una carpeta que no existe da código 1 y un mensaje, sin lanzar", () => {
    const main = fn("main");
    const dir = mkdtempSync(join(tmpdir(), "minideck-ico-"));
    try {
      const errores = [];
      const salida = join(dir, "no-existe", "x.ico");
      assert.equal(main([salida], { error: (m) => errores.push(m) }), 1);
      assert.match(errores.join("\n"), /^generar-ico: /);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------- Subconjunto de SVG ----------

describe("lectura del SVG: solo el subconjunto permitido", () => {
  test("el SVG del repo usa solo <rect> y <circle> y los colores del plan", () => {
    const figuras = fn("leerSvg")(leerSvg());
    assert.ok(figuras.length >= 5);
    for (const f of figuras) assert.ok(f.tipo === "rect" || f.tipo === "circle", f.tipo);
    const rellenos = figuras.map((f) => f.relleno.toUpperCase());
    assert.equal(rellenos[0], "#161A21", "fondo");
    assert.equal(figuras[0].borde.toUpperCase(), "#252B35", "borde del fondo");
    assert.equal(rellenos.filter((c) => c === "#4C8DFF").length, 1, "una tecla de acento");
    assert.equal(rellenos.filter((c) => c === "#F1F3F6").length, 3, "tres teclas claras");
  });

  test("un <path> da error con el nombre del elemento", () => {
    const leer = fn("leerSvg");
    assert.throws(() => leer(svgCon(`${RECT_OK}\n<path d="M0 0L10 10Z" fill="#FFFFFF"/>`)), /<path>/);
  });

  test("un atributo desconocido da error con el nombre del elemento y del atributo", () => {
    const leer = fn("leerSvg");
    assert.throws(
      () => leer(svgCon('<rect x="0" y="0" width="10" height="10" rx="2" fill="#FFFFFF" opacity="0.5"/>')),
      /<rect>.*opacity/,
    );
    assert.throws(() => leer(svgCon(RECT_OK, 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" onload="x()"')), /<svg>.*onload/);
  });

  // --- Revisión adversarial: un caso por prueba ---

  test("adversarial: <script>, <g> anidado, <image> o <use> dan error con su nombre", () => {
    const leer = fn("leerSvg");
    assert.throws(() => leer(svgCon(`${RECT_OK}<script>alert(1)</script>`)), /<script>/);
    assert.throws(() => leer(svgCon(`<g>${RECT_OK}</g>`)), /<g>/);
    assert.throws(() => leer(svgCon(`${RECT_OK}<image href="x.png" width="1" height="1"/>`)), /<image>/);
    assert.throws(() => leer(svgCon(`${RECT_OK}<use href="#a"/>`)), /<use>/);
  });

  test("adversarial: mayúsculas en el nombre no cuelan un elemento (<RECT>, <Path>)", () => {
    const leer = fn("leerSvg");
    assert.throws(() => leer(svgCon('<RECT width="10" height="10" fill="#FFFFFF"/>')), /<RECT>/);
    assert.throws(() => leer(svgCon('<Path d="M0 0" fill="#FFFFFF"/>')), /<Path>/);
  });

  test("adversarial: DOCTYPE, entidades, CDATA y texto suelto dan error", () => {
    const leer = fn("leerSvg");
    assert.throws(() => leer(`<!DOCTYPE svg [<!ENTITY x "y">]>\n${svgCon(RECT_OK)}`), /DOCTYPE|svg/);
    assert.throws(() => leer(svgCon(`${RECT_OK}&x;`)), /texto|contenido/i);
    assert.throws(() => leer(svgCon(`${RECT_OK}<![CDATA[<path/>]]>`)), /CDATA|contenido/i);
    assert.throws(() => leer(svgCon(`${RECT_OK}hola`)), /texto|contenido/i);
  });

  test("adversarial: un <path> dentro de un comentario no cuenta; un comentario sin cerrar sí falla", () => {
    const leer = fn("leerSvg");
    assert.equal(leer(svgCon(`<!-- antes era <path d="M0 0"/> -->\n${RECT_OK}`)).length, 1);
    assert.throws(() => leer(svgCon(`<!-- sin cerrar ${RECT_OK}`)), /comentario|contenido/i);
  });

  test("adversarial: viewBox distinto de 0 0 256 256 o ausente da error", () => {
    const leer = fn("leerSvg");
    assert.throws(() => leer(svgCon(RECT_OK, 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"')), /viewBox/);
    assert.throws(() => leer(svgCon(RECT_OK, 'xmlns="http://www.w3.org/2000/svg"')), /viewBox/);
  });

  test("adversarial: colores fuera de #RRGGBB (nombre, url(), corto, rgba) dan error", () => {
    const leer = fn("leerSvg");
    for (const color of ["red", "url(#g)", "#FFF", "rgba(0,0,0,0)", "#GGGGGG", ""]) {
      assert.throws(() => leer(svgCon(`<rect width="10" height="10" fill="${color}"/>`)), /<rect>.*fill/, color);
    }
    assert.throws(() => leer(svgCon('<rect width="10" height="10" fill="#FFFFFF" stroke="none"/>')), /<rect>.*stroke/);
  });

  test("adversarial: números raros (negativos en tamaños, exponentes, NaN, Infinity, vacío) dan error", () => {
    const leer = fn("leerSvg");
    for (const v of ["-1", "1e3", "NaN", "Infinity", "", "10px", "0x10", " 5"]) {
      assert.throws(() => leer(svgCon(`<rect width="${v}" height="10" fill="#FFFFFF"/>`)), /<rect>.*width/, `width="${v}"`);
    }
    assert.throws(() => leer(svgCon('<circle cx="5" cy="5" r="-2" fill="#FFFFFF"/>')), /<circle>.*\br\b/);
    assert.throws(() => leer(svgCon('<rect width="10" height="10" rx="-3" fill="#FFFFFF"/>')), /<rect>.*rx/);
  });

  test("adversarial: atributos obligatorios ausentes (fill, width, r) dan error", () => {
    const leer = fn("leerSvg");
    assert.throws(() => leer(svgCon('<rect width="10" height="10"/>')), /<rect>.*fill/);
    assert.throws(() => leer(svgCon('<rect height="10" fill="#FFFFFF"/>')), /<rect>.*width/);
    assert.throws(() => leer(svgCon('<circle cx="5" cy="5" fill="#FFFFFF"/>')), /<circle>.*\br\b/);
  });

  test("adversarial: atributo repetido o con comillas simples da error", () => {
    const leer = fn("leerSvg");
    assert.throws(() => leer(svgCon('<rect width="10" width="20" height="10" fill="#FFFFFF"/>')), /<rect>.*width/);
    assert.throws(() => leer(svgCon("<rect width='10' height=\"10\" fill=\"#FFFFFF\"/>")), /<rect>/);
  });

  test("adversarial: <rect> sin cerrar con /> (con contenido adentro) da error", () => {
    const leer = fn("leerSvg");
    assert.throws(() => leer(svgCon('<rect width="10" height="10" fill="#FFFFFF"></rect>')), /<rect>/);
  });

  test("adversarial: nombres heredados de Object (constructor, toString, __proto__) no cuelan", () => {
    const leer = fn("leerSvg");
    for (const el of ["constructor", "toString", "hasOwnProperty", "valueOf"]) {
      assert.throws(() => leer(svgCon(`<${el}/>`)), new RegExp(`<${el}>`), el);
    }
    for (const at of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      assert.throws(
        () => leer(svgCon(`<rect width="10" height="10" fill="#FFFFFF" ${at}="1"/>`)),
        new RegExp(`<rect>.*${at}`),
        at,
      );
    }
  });

  test("adversarial: números enormes (Infinity por desborde) o fuera de ±10000 dan error", () => {
    const leer = fn("leerSvg");
    const enorme = `1${"0".repeat(400)}`;
    assert.throws(() => leer(svgCon(`<rect width="${enorme}" height="10" fill="#FFFFFF"/>`)), /<rect>.*width/);
    assert.throws(() => leer(svgCon('<rect x="-10001" width="10" height="10" fill="#FFFFFF"/>')), /<rect>.*\bx\b/);
    assert.throws(() => leer(svgCon('<circle cx="1" cy="1" r="10001" fill="#FFFFFF"/>')), /<circle>.*\br\b/);
    assert.equal(leer(svgCon('<rect x="-10000" width="10000" height="10" fill="#FFFFFF"/>')).length, 1);
  });

  test("adversarial: el mismo SVG con fin de línea CRLF (checkout en Windows) da los mismos bytes", () => {
    const lf = leerSvg().replace(/\r\n/g, "\n");
    const crlf = lf.replace(/\n/g, "\r\n");
    assert.ok(crlf.includes("\r\n"));
    assert.deepEqual(fn("generarIco")(crlf), fn("generarIco")(lf));
  });

  test("adversarial: SVG sin figuras o con más de 64 figuras da error", () => {
    const leer = fn("leerSvg");
    assert.throws(() => leer(svgCon("")), /figura/i);
    const muchas = Array.from({ length: 65 }, () => '<circle cx="5" cy="5" r="1" fill="#FFFFFF"/>').join("\n");
    assert.throws(() => leer(svgCon(muchas)), /64/);
    const justas = Array.from({ length: 64 }, () => '<circle cx="5" cy="5" r="1" fill="#FFFFFF"/>').join("\n");
    assert.equal(leer(svgCon(justas)).length, 64);
  });

  test("adversarial: basura antes o después del <svg> da error", () => {
    const leer = fn("leerSvg");
    assert.throws(() => leer(`<?xml version="1.0"?>${svgCon(RECT_OK)}`), /svg|contenido/i);
    assert.throws(() => leer(`${svgCon(RECT_OK)}<svg></svg>`), /svg|contenido/i);
    assert.throws(() => leer(`<svgx viewBox="0 0 256 256">${RECT_OK}</svgx>`), /svg/i);
  });
});

// ---------- Rasterizado ----------

describe("rasterizado", () => {
  test("rx mayor que la mitad del lado se recorta como en SVG (queda un círculo)", () => {
    const rasterizar = fn("rasterizar");
    const figuras = fn("leerSvg")(svgCon('<rect x="0" y="0" width="256" height="256" rx="9999" fill="#FFFFFF"/>'));
    const rgba = rasterizar(figuras, 16);
    assert.equal(rgba.length, 16 * 16 * 4);
    assert.equal(rgba[(8 * 16 + 8) * 4 + 3], 255, "centro opaco");
    assert.equal(rgba[3], 0, "esquina transparente");
  });

  test("<circle> se pinta y el orden del documento manda (el último queda encima)", () => {
    const figuras = fn("leerSvg")(
      svgCon('<rect width="256" height="256" fill="#000000"/>\n<circle cx="128" cy="128" r="64" fill="#FF0000"/>'),
    );
    const rgba = fn("rasterizar")(figuras, 32);
    const p = (x, y) => [...rgba.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)];
    assert.deepEqual(p(16, 16), [255, 0, 0, 255], "centro del círculo");
    assert.deepEqual(p(1, 1), [0, 0, 0, 255], "fondo fuera del círculo");
  });

  test("figuras fuera del lienzo o con tamaño 0 no rompen ni pintan", () => {
    const figuras = fn("leerSvg")(
      svgCon('<rect x="9000" y="9000" width="10" height="10" fill="#FFFFFF"/>\n<rect width="0" height="0" fill="#FFFFFF"/>\n<circle cx="128" cy="128" r="0" fill="#FFFFFF"/>'),
    );
    const rgba = fn("rasterizar")(figuras, 16);
    assert.ok(rgba.every((v) => v === 0), "todo transparente");
  });

  test("bordes semitransparentes: el supermuestreo 4x4 da alfa en múltiplos de 1/16", () => {
    // Un rect que cubre medio píxel en x a 16 px (8 unidades de 16).
    const figuras = fn("leerSvg")(svgCon('<rect x="0" y="0" width="8" height="256" fill="#FFFFFF"/>'));
    const rgba = fn("rasterizar")(figuras, 16);
    assert.equal(rgba[3], Math.round((8 / 16) * 255), "alfa del píxel medio cubierto");
    assert.deepEqual([...rgba.subarray(0, 3)], [255, 255, 255], "color sin premultiplicar");
  });

  test("tamaños fuera de la lista (0, negativo, no entero, > 256) dan error", () => {
    const figuras = fn("leerSvg")(svgCon(RECT_OK));
    for (const t of [0, -16, 15.5, 257, Number.NaN]) {
      assert.throws(() => fn("rasterizar")(figuras, t), /tamaño/i, String(t));
    }
  });
});

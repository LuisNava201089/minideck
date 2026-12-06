// Convierte el set de icons/ en Swift (UIBezierPath) para la app del iPad.
//
//   node scripts/gen-icons.mjs          escribe el Swift y la hoja de muestra
//   node scripts/gen-icons.mjs --check  falla si el Swift commiteado no está al día
//
// Todo trazado sale en coordenadas absolutas con solo cuatro órdenes: mover,
// línea, curva cúbica y cerrar. Sin dependencias.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const ICONS_DIR = join(ROOT, "icons");
const SWIFT_FILE = "ios/MiniDeck/UI/Icons.generated.swift";
const SHEET_FILE = "docs/muestras/iconos-generados.svg";

/** Ícono propio para un nombre desconocido o ausente: no depende del set. */
const GENERIC = [
  { tag: "rect", attrs: { x: "3", y: "3", width: "18", height: "18", rx: "4" } },
  { tag: "circle", attrs: { cx: "12", cy: "12", r: "2" } },
];

// ---------- Lectura de los SVG ----------

function parseSvg(text, file) {
  const match = /^\s*<svg\s[^<>]*viewBox="0 0 24 24"[^<>]*>([\s\S]*)<\/svg>\s*$/.exec(text);
  if (!match) throw new Error(`${file}: se esperaba un <svg> con viewBox 0 0 24 24`);
  const shapes = [];
  const rest = match[1].replace(/<([a-z]+)((?:\s+[a-z0-9-]+="[^"<>]*")*)\s*\/>/g, (_all, tag, attrText) => {
    const attrs = Object.fromEntries([...attrText.matchAll(/([a-z0-9-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    shapes.push({ tag, attrs });
    return "";
  });
  if (rest.trim() !== "" || shapes.length === 0) throw new Error(`${file}: contenido que el script no sabe convertir`);
  return shapes;
}

// ---------- Datos de un path ----------

const PARAMS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

/** Parte `d` en [{ letter, args }], una entrada por juego de parámetros. */
function tokenize(d, what) {
  let at = 0;
  const skip = () => {
    while (at < d.length && /[\s,]/.test(d[at])) at += 1;
  };
  const fail = () => {
    throw new Error(`${what}: path inválido en la posición ${at}`);
  };
  const number = () => {
    skip();
    NUMBER.lastIndex = at;
    const m = NUMBER.exec(d);
    if (!m) fail();
    at = NUMBER.lastIndex;
    return Number(m[0]);
  };
  // Las banderas de un arco son un solo carácter y pueden venir pegadas ("0 01-1 1").
  const flag = () => {
    skip();
    if (d[at] !== "0" && d[at] !== "1") fail();
    at += 1;
    return Number(d[at - 1]);
  };
  const out = [];
  let letter = null;
  for (skip(); at < d.length; skip()) {
    if (/[a-zA-Z]/.test(d[at])) {
      letter = d[at];
      at += 1;
    } else if (letter === null || letter.toUpperCase() === "Z") {
      fail();
    }
    const count = PARAMS[letter.toUpperCase()];
    if (count === undefined) fail();
    const args = [];
    for (let i = 0; i < count; i += 1) {
      args.push(letter.toUpperCase() === "A" && (i === 3 || i === 4) ? flag() : number());
    }
    out.push({ letter, args });
    // Tras un "M", los pares que siguen sin letra son líneas.
    if (letter === "M") letter = "L";
    if (letter === "m") letter = "l";
  }
  if (out.length === 0 || out[0].letter.toUpperCase() !== "M") fail();
  return out;
}

/**
 * Arco SVG (extremos) a curvas cúbicas: pasa a centro y ángulos (norma SVG,
 * apéndice F.6) y corta en tramos de 90° como máximo.
 */
function arcToCubics([x1, y1], rx, ry, rotation, large, sweep, [x2, y2]) {
  if (x1 === x2 && y1 === y2) return [];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (rx === 0 || ry === 0) return [["L", x2, y2]];
  const phi = (rotation * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  // Punto medio de la cuerda en los ejes de la elipse.
  const px = (cos * (x1 - x2) + sin * (y1 - y2)) / 2;
  const py = (-sin * (x1 - x2) + cos * (y1 - y2)) / 2;
  // Radios demasiado chicos para unir los extremos: se agrandan.
  const lambda = (px * px) / (rx * rx) + (py * py) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * py * py - ry * ry * px * px;
  const den = rx * rx * py * py + ry * ry * px * px;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const ccx = (k * rx * py) / ry;
  const ccy = (-k * ry * px) / rx;
  const cx = cos * ccx - sin * ccy + (x1 + x2) / 2;
  const cy = sin * ccx + cos * ccy + (y1 + y2) / 2;
  const start = Math.atan2((py - ccy) / ry, (px - ccx) / rx);
  let delta = Math.atan2((-py - ccy) / ry, (-px - ccx) / rx) - start;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  if (!sweep && delta > 0) delta -= 2 * Math.PI;

  const segments = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
  const step = delta / segments;
  const alpha = (4 / 3) * Math.tan(step / 4);
  const point = (u, v) => [cx + rx * cos * u - ry * sin * v, cy + rx * sin * u + ry * cos * v];
  const out = [];
  for (let i = 0; i < segments; i += 1) {
    const a = start + i * step;
    const b = a + step;
    const c1 = point(Math.cos(a) - alpha * Math.sin(a), Math.sin(a) + alpha * Math.cos(a));
    const c2 = point(Math.cos(b) + alpha * Math.sin(b), Math.sin(b) - alpha * Math.cos(b));
    // El último tramo termina exactamente donde dice el SVG.
    const end = i === segments - 1 ? [x2, y2] : point(Math.cos(b), Math.sin(b));
    out.push(["C", ...c1, ...c2, ...end]);
  }
  return out;
}

/** `d` a órdenes absolutas: ["M",x,y] ["L",x,y] ["C",x1,y1,x2,y2,x,y] ["Z"]. */
function pathToCommands(d, what) {
  const out = [];
  let current = [0, 0];
  let subpathStart = [0, 0];
  let cubicControl = null; // 2.º control de la C/S anterior
  let quadControl = null; // control de la Q/T anterior
  let closed = false;
  for (const { letter, args } of tokenize(d, what)) {
    const type = letter.toUpperCase();
    const relative = letter !== type;
    const [ox, oy] = relative ? current : [0, 0];
    const pair = (i) => [args[i] + ox, args[i + 1] + oy];
    const reflect = (control) => (control ? [2 * current[0] - control[0], 2 * current[1] - control[1]] : current);
    // Dibujar tras un "Z" empieza un subtrazado nuevo en el punto de cierre.
    if (closed && type !== "M" && type !== "Z") out.push(["M", ...current]);
    let nextCubic = null;
    let nextQuad = null;
    let end = current;
    const quad = (q) => {
      const c1 = [current[0] + (2 / 3) * (q[0] - current[0]), current[1] + (2 / 3) * (q[1] - current[1])];
      const c2 = [end[0] + (2 / 3) * (q[0] - end[0]), end[1] + (2 / 3) * (q[1] - end[1])];
      out.push(["C", ...c1, ...c2, ...end]);
      nextQuad = q;
    };
    switch (type) {
      case "M":
        end = pair(0);
        subpathStart = end;
        out.push(["M", ...end]);
        break;
      case "L":
        end = pair(0);
        out.push(["L", ...end]);
        break;
      case "H":
        end = [args[0] + ox, current[1]];
        out.push(["L", ...end]);
        break;
      case "V":
        end = [current[0], args[0] + oy];
        out.push(["L", ...end]);
        break;
      case "C":
        nextCubic = pair(2);
        end = pair(4);
        out.push(["C", ...pair(0), ...nextCubic, ...end]);
        break;
      case "S": {
        const c1 = reflect(cubicControl);
        nextCubic = pair(0);
        end = pair(2);
        out.push(["C", ...c1, ...nextCubic, ...end]);
        break;
      }
      case "Q":
        end = pair(2);
        quad(pair(0));
        break;
      case "T":
        end = pair(0);
        quad(reflect(quadControl));
        break;
      case "A":
        end = pair(5);
        out.push(...arcToCubics(current, args[0], args[1], args[2], args[3], args[4], end));
        break;
      case "Z":
        end = subpathStart;
        out.push(["Z"]);
        break;
    }
    closed = type === "Z";
    current = end;
    cubicControl = nextCubic;
    quadControl = nextQuad;
  }
  return out;
}

// ---------- Figuras a path ----------

function shapeToPath({ tag, attrs }, what) {
  const num = (name, fallback) => {
    if (attrs[name] === undefined && fallback !== undefined) return fallback;
    const value = Number(attrs[name]);
    if (attrs[name] === undefined || !Number.isFinite(value)) throw new Error(`${what}: <${tag}> sin "${name}" válido`);
    return value;
  };
  switch (tag) {
    case "path":
      if (!attrs.d) throw new Error(`${what}: <path> sin "d"`);
      return attrs.d;
    case "line":
      return `M${num("x1", 0)} ${num("y1", 0)}L${num("x2", 0)} ${num("y2", 0)}`;
    case "circle": {
      const [cx, cy, r] = [num("cx", 0), num("cy", 0), num("r")];
      return `M${cx + r} ${cy}A${r} ${r} 0 0 1 ${cx - r} ${cy}A${r} ${r} 0 0 1 ${cx + r} ${cy}Z`;
    }
    case "rect": {
      const [x, y, w, h] = [num("x", 0), num("y", 0), num("width"), num("height")];
      // Si falta uno de los radios, vale el otro; nunca más de medio lado.
      const rx = Math.min(num("rx", num("ry", 0)), w / 2);
      const ry = Math.min(num("ry", num("rx", 0)), h / 2);
      if (rx <= 0 || ry <= 0) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
      const corner = (px, py) => `A${rx} ${ry} 0 0 1 ${px} ${py}`;
      return (
        `M${x + rx} ${y}H${x + w - rx}${corner(x + w, y + ry)}V${y + h - ry}${corner(x + w - rx, y + h)}` +
        `H${x + rx}${corner(x, y + h - ry)}V${y + ry}${corner(x + rx, y)}Z`
      );
    }
    default:
      throw new Error(`${what}: el script no convierte <${tag}>`);
  }
}

const toCommands = (shapes, what) => shapes.flatMap((shape) => pathToCommands(shapeToPath(shape, what), what));

// ---------- Salida en Swift ----------

const format = (value) => String(Math.round(value * 10000) / 10000 || 0);
const point = (x, y) => `CGPoint(x: ${format(x)}, y: ${format(y)})`;

function swiftLine([type, ...v]) {
  switch (type) {
    case "M":
      return `p.move(to: ${point(v[0], v[1])})`;
    case "L":
      return `p.addLine(to: ${point(v[0], v[1])})`;
    case "C":
      return `p.addCurve(to: ${point(v[4], v[5])}, controlPoint1: ${point(v[0], v[1])}, controlPoint2: ${point(v[2], v[3])})`;
    default:
      return "p.close()";
  }
}

const functionName = (name) => `icon_${name.replace(/-/g, "_")}`;

function swiftFunction(name, commands) {
  return [
    `    private static func ${name}() -> UIBezierPath {`,
    "        let p = UIBezierPath()",
    ...commands.map((command) => `        ${swiftLine(command)}`),
    "        return p",
    "    }",
  ].join("\n");
}

function buildSwift() {
  const { source, icons } = JSON.parse(readFileSync(join(ICONS_DIR, "index.json"), "utf8"));
  const entries = Object.entries(icons).map(([name, file]) => {
    if (!/^[a-z0-9_-]+$/.test(name)) throw new Error(`nombre de ícono inválido: ${name}`);
    const commands = toCommands(parseSvg(readFileSync(join(ICONS_DIR, file), "utf8"), file), file);
    return { name, fn: functionName(name), commands };
  });
  if (new Set(entries.map((e) => e.fn)).size !== entries.length) throw new Error("dos íconos dan la misma función");

  return `// GENERADO por scripts/gen-icons.mjs a partir de icons/. NO EDITAR A MANO.
// Para actualizarlo: node scripts/gen-icons.mjs
// Íconos de ${source}; licencia en icons/LICENSE.
import UIKit

/// Trazados de los íconos en un espacio de 24×24, para dibujar solo con trazo
/// (grosor 2, extremos y uniones redondos).
enum Icons {
    /// El trazado de \`name\`; el genérico si es desconocido o no viene. Cada llamada devuelve uno nuevo.
    static func path(named name: String?) -> UIBezierPath {
        guard let name = name, let build = builders[name] else { return generic() }
        return build()
    }

    static let builders: [String: () -> UIBezierPath] = [
${entries.map((e) => `        "${e.name}": ${e.fn},`).join("\n")}
    ]

    static func generic() -> UIBezierPath {
        return genericShape()
    }

${[{ fn: "genericShape", commands: toCommands(GENERIC, "genérico") }, ...entries]
  .map((e) => swiftFunction(e.fn, e.commands))
  .join("\n\n")}
}
`;
}

// ---------- Hoja de muestra, dibujada desde el Swift generado ----------

/** Lee de vuelta las funciones del Swift: la muestra enseña lo que compila la app. */
function pathsFromSwift(swift) {
  const names = new Map([...swift.matchAll(/^ {8}"([^"]+)": (\w+),$/gm)].map((m) => [m[2], m[1]]));
  names.set("genericShape", "genérico (propio)");
  const paths = new Map();
  for (const [, fn, body] of swift.matchAll(/private static func (\w+)\(\) -> UIBezierPath \{\n([\s\S]*?)\n {4}\}/g)) {
    const d = body.split("\n").flatMap((line) => {
      const xy = [...line.matchAll(/CGPoint\(x: (\S+), y: (\S+?)\)/g)].map((m) => `${m[1]} ${m[2]}`);
      if (line.includes("p.move(")) return [`M${xy[0]}`];
      if (line.includes("p.addLine(")) return [`L${xy[0]}`];
      if (line.includes("p.addCurve(")) return [`C${xy[1]} ${xy[2]} ${xy[0]}`];
      if (line.includes("p.close()")) return ["Z"];
      return [];
    });
    paths.set(fn, d.join(""));
  }
  // El genérico va al final.
  return [...names.keys()].map((fn) => ({ name: names.get(fn), d: paths.get(fn) }));
}

function buildSheet(swift) {
  const icons = pathsFromSwift(swift);
  const [columns, width, height] = [8, 120, 108];
  const cells = icons.map(({ name, d }, i) => {
    const x = (i % columns) * width;
    const y = Math.floor(i / columns) * height;
    return [
      `  <g transform="translate(${x} ${y})">`,
      `    <rect x="6" y="6" width="108" height="96" rx="14" fill="#161A21" stroke="#252B35"/>`,
      `    <path transform="translate(34 16) scale(2.1667)" d="${d}" fill="none" stroke="#F1F3F6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
      `    <text x="60" y="90" text-anchor="middle" fill="#A9B6C8" font-family="sans-serif" font-size="11">${name}</text>`,
      "  </g>",
    ].join("\n");
  });
  const total = [columns * width, Math.ceil(icons.length / columns) * height];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- GENERADO por scripts/gen-icons.mjs desde los trazados de ${SWIFT_FILE}. -->
<svg xmlns="http://www.w3.org/2000/svg" width="${total[0]}" height="${total[1]}" viewBox="0 0 ${total[0]} ${total[1]}">
  <rect width="100%" height="100%" fill="#0D1015"/>
${cells.join("\n")}
</svg>
`;
}

// ---------- Principal ----------

const swift = buildSwift();
if (process.argv.includes("--check")) {
  let committed = null;
  try {
    committed = readFileSync(join(ROOT, SWIFT_FILE), "utf8");
  } catch {
    // Falta el archivo: cuenta como desactualizado.
  }
  if (committed !== swift) {
    console.error(`::error::${SWIFT_FILE} no está al día. Ejecuta: node scripts/gen-icons.mjs y commitea el resultado.`);
    process.exit(1);
  }
  console.log(`OK: ${SWIFT_FILE} está al día.`);
} else {
  for (const [file, content] of [[SWIFT_FILE, swift], [SHEET_FILE, buildSheet(swift)]]) {
    mkdirSync(dirname(join(ROOT, file)), { recursive: true });
    writeFileSync(join(ROOT, file), content);
    console.log(`Escrito ${file}`);
  }
}

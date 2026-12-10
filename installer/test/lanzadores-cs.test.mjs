// Pruebas estáticas de los dos programas C# que lanzan procesos (sesión I5, C9
// del plan del instalador):
//   - server/tools/arranque/MiniDeckOculto.cs (lanzador de la tarea del modo repo)
//   - installer/bandeja/MiniDeck.cs (la bandeja del instalador)
//
//   node --test installer/test/
//
// Sin procesos: solo se lee el código. La promesa (C9) es que lo que se
// ejecuta (FileName) y sus argumentos (Arguments) salen de rutas fijas
// calculadas por el propio programa, y que ningún valor de args[] ni de
// variables de entorno llega ahí salvo lo permitido y documentado:
//   - MiniDeckOculto.cs (C9 corregido tras V-I vuelta 1): recibe sus rutas de
//     la tarea programada por argumentos, y eso es correcto (la superficie es
//     el XML de la tarea, verificado en V-S); su código no se cambia. Su
//     interfaz es exactamente "<ruta de node.exe> <ruta de src\index.ts>":
//     args[0] llega a FileName y args[1] a Arguments (entre comillas); el único
//     flag es --autostart. Con 3 o más argumentos no se ejecuta args[2] ni se
//     agrega a Arguments, y UseShellExecute=false (ver violacionesOculto).
//   - MiniDeck.cs: nada de args[] llega a FileName. A Arguments solo llega la
//     carpeta de --autoprueba (args[1], como <carpeta>\datos de --data-dir);
//     los flags de node son --bandeja y --data-dir. La URL del panel solo
//     llega a FileName después de pasar por ValidPanelUrl.
//
// El análisis es a propósito conservador (sobreaproxima): sigue cada
// identificador de un FileName/Arguments hasta sus asignaciones, los cuerpos
// de los métodos que lo calculan y, si es un parámetro, lo que se pasa en
// cada llamada. Si llega a args[...] fuera de lo permitido, falla.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const RAIZ = resolve(import.meta.dirname, "..", "..");
const OCULTO = resolve(RAIZ, "server", "tools", "arranque", "MiniDeckOculto.cs");
const BANDEJA = resolve(RAIZ, "installer", "bandeja", "MiniDeck.cs");

/** Lo permitido para cada archivo (ver el comentario de arriba). */
const PERMITIDO = {
  oculto: {
    fileName: ["args[0]"],
    arguments: ["args[1]"],
    flags: ["--autostart"],
    limpiadores: [],
  },
  bandeja: {
    fileName: [],
    arguments: ["args[1]"],
    flags: ["--bandeja", "--data-dir"],
    limpiadores: ["ValidPanelUrl"],
  },
};

/** APIs que leen variables de entorno o la línea de comandos cruda: prohibidas en los dos. */
const LECTURAS_PROHIBIDAS = [
  /\bGetEnvironmentVariables?\b/,
  /\bExpandEnvironmentVariables\b/,
  /\bGetCommandLineArgs\b/,
  /\bEnvironment\s*\.\s*CommandLine\b/,
];

/** Otras formas de lanzar procesos que esquivarían el análisis: prohibidas. */
const LANZADORES_PROHIBIDOS = [
  /\bShellExecute(Ex)?\b/,
  /\bCreateProcess\w*/,
  /\bWinExec\b/,
  /\bInteraction\s*\.\s*Shell\b/,
  /\bArgumentList\b/,
];

const PALABRAS = new Set(
  (
    "abstract as base bool break byte case catch char checked class const continue decimal default delegate do " +
    "double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface " +
    "internal is lock long namespace new null object operator out override params private protected public readonly " +
    "ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong " +
    "unchecked unsafe ushort using virtual void volatile while var get set value"
  ).split(" "),
);

/**
 * Quita comentarios. Con `literales: false` además vacía el contenido de los
 * literales de texto y de carácter (constantes: nunca son datos de afuera).
 */
export function limpiar(src, { literales = true } = {}) {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && d === "*") {
      const fin = src.indexOf("*/", i + 2);
      i = fin < 0 ? src.length : fin + 2;
      out += " ";
      continue;
    }
    if (c === "@" && d === '"') {
      let j = i + 2;
      while (j < src.length) {
        if (src[j] === '"' && src[j + 1] === '"') j += 2;
        else if (src[j] === '"') break;
        else j += 1;
      }
      out += literales ? src.slice(i, j + 1) : '""';
      i = j + 1;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
      out += literales ? src.slice(i, j + 1) : c + c;
      i = j + 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** Desde `inicio` (justo después de un paréntesis o llave que abre), hasta el que lo cierra. */
function balanceado(code, inicio, abre, cierra) {
  let nivel = 1;
  let i = inicio;
  while (i < code.length && nivel > 0) {
    if (code[i] === abre) nivel += 1;
    else if (code[i] === cierra) nivel -= 1;
    i += 1;
  }
  return code.slice(inicio, i - 1);
}

/** Una expresión desde `inicio` hasta `;`, o `,`/`}`/`)` sin abrir (inicializadores y argumentos). */
function expresion(code, inicio) {
  let nivel = 0;
  let i = inicio;
  while (i < code.length) {
    const c = code[i];
    if (c === "(" || c === "[" || c === "{") nivel += 1;
    else if (c === ")" || c === "]" || c === "}") {
      if (nivel === 0) break;
      nivel -= 1;
    } else if ((c === ";" || c === ",") && nivel === 0) break;
    i += 1;
  }
  return code.slice(inicio, i);
}

/** Cada FileName/Arguments asignado, cada Process.Start(...) y new ProcessStartInfo(...). */
export function sumideros(code) {
  const lista = [];
  for (const m of code.matchAll(/\b(FileName|Arguments)\s*=(?!=)/g)) {
    lista.push({ tipo: m[1] === "FileName" ? "fileName" : "arguments", expr: expresion(code, m.index + m[0].length) });
  }
  for (const m of code.matchAll(/\bProcess\s*\.\s*Start\s*\(/g)) {
    const dentro = balanceado(code, m.index + m[0].length, "(", ")");
    const partes = separarArgumentos(dentro);
    // Process.Start(info) con un ProcessStartInfo: su FileName ya es un sumidero.
    if (partes.length === 1 && esProcessStartInfo(code, partes[0].trim())) continue;
    if (partes.length > 0 && partes[0].trim() !== "") lista.push({ tipo: "fileName", expr: partes[0] });
    for (const resto of partes.slice(1)) lista.push({ tipo: "arguments", expr: resto });
  }
  for (const m of code.matchAll(/\bnew\s+ProcessStartInfo\s*\(/g)) {
    const partes = separarArgumentos(balanceado(code, m.index + m[0].length, "(", ")"));
    if (partes.length > 0 && partes[0].trim() !== "") lista.push({ tipo: "fileName", expr: partes[0] });
    for (const resto of partes.slice(1)) lista.push({ tipo: "arguments", expr: resto });
  }
  for (const m of code.matchAll(/\bStartInfo\s*=(?!=)/g)) {
    lista.push({ tipo: "fileName", expr: expresion(code, m.index + m[0].length) });
  }
  return lista;
}

function esProcessStartInfo(code, nombre) {
  if (!/^[A-Za-z_]\w*$/.test(nombre)) return false;
  return new RegExp(`\\bProcessStartInfo\\s+${nombre}\\b`).test(code);
}

function separarArgumentos(texto) {
  const partes = [];
  let i = 0;
  while (i <= texto.length) {
    const e = expresion(texto, i);
    partes.push(e);
    i += e.length + 1;
    if (i > texto.length) break;
  }
  return partes.filter((p) => p.trim() !== "");
}

/** Métodos: nombre -> [{ params: [nombres], cuerpo }]. */
function metodos(code) {
  const mapa = new Map();
  const re = /\b(?:static|private|public|internal|protected)\b[\w\s<>[\],.?]*?\b([A-Za-z_]\w*)\s*\(([^()]*)\)\s*\{/g;
  for (const m of code.matchAll(re)) {
    const nombre = m[1];
    if (PALABRAS.has(nombre)) continue;
    const params = m[2]
      .split(",")
      .map((p) => p.trim().split(/\s+/).pop())
      .filter((p) => p && /^[A-Za-z_]\w*$/.test(p));
    const cuerpo = balanceado(code, m.index + m[0].length, "{", "}");
    const lista = mapa.get(nombre) ?? [];
    lista.push({ params, cuerpo, inicio: m.index });
    mapa.set(nombre, lista);
  }
  return mapa;
}

/** Quita las llamadas a los limpiadores (su resultado ya está validado). */
function sinLimpiadores(expr, limpiadores) {
  let texto = expr;
  for (const nombre of limpiadores) {
    let m;
    const re = new RegExp(`\\b${nombre}\\s*\\(`);
    while ((m = re.exec(texto)) !== null) {
      const dentro = balanceado(texto, m.index + m[0].length, "(", ")");
      texto = texto.slice(0, m.index) + "LIMPIO" + texto.slice(m.index + m[0].length + dentro.length + 1);
    }
  }
  return texto;
}

/**
 * Las fuentes de afuera ("args[N]" o "args") a las que llega `expr`, siguiendo
 * asignaciones, cuerpos de métodos y parámetros. `argsName` es el parámetro de Main.
 */
export function fuentes(code, expr, { argsName, limpiadores = [] }) {
  const metodosMapa = metodos(code);
  const parametros = new Map();
  for (const [nombre, defs] of metodosMapa) {
    for (const def of defs) {
      for (const p of def.params) {
        const lista = parametros.get(p) ?? [];
        lista.push(nombre);
        parametros.set(p, lista);
      }
    }
  }
  const encontradas = new Set();
  const visitados = new Set();
  const pendientes = [expr];
  while (pendientes.length > 0) {
    const actual = sinLimpiadores(pendientes.pop(), limpiadores);
    // Fuentes directas.
    for (const m of actual.matchAll(new RegExp(`\\b${argsName}\\b(\\s*\\[\\s*(\\d+)\\s*\\]|\\s*\\.\\s*Length\\b)?`, "g"))) {
      if (m[1] && /Length/.test(m[1])) continue;
      encontradas.add(m[2] !== undefined ? `args[${m[2]}]` : "args");
    }
    for (const id of new Set(actual.match(/[A-Za-z_]\w*/g) ?? [])) {
      if (PALABRAS.has(id) || id === argsName || visitados.has(id)) continue;
      visitados.add(id);
      // Asignaciones (también declaraciones con valor y +=).
      for (const m of code.matchAll(new RegExp(`\\b${id}\\s*(?:\\+=|=(?!=))`, "g"))) {
        pendientes.push(expresion(code, m.index + m[0].length));
      }
      // out/ref: toda la llamada que lo llena.
      for (const m of code.matchAll(new RegExp(`\\b(?:out|ref)\\s+(?:[\\w.<>\\[\\]]+\\s+)?${id}\\b`, "g"))) {
        const antes = Math.max(code.lastIndexOf(";", m.index), code.lastIndexOf("{", m.index), code.lastIndexOf("}", m.index));
        pendientes.push(code.slice(antes + 1, m.index + m[0].length));
      }
      // foreach (T id in coleccion)
      for (const m of code.matchAll(new RegExp(`foreach\\s*\\(\\s*[\\w.<>\\[\\]]+\\s+${id}\\s+in\\s+`, "g"))) {
        pendientes.push(balanceado(code, code.indexOf("(", m.index) + 1, "(", ")"));
      }
      // Método: todo su cuerpo.
      for (const def of metodosMapa.get(id) ?? []) pendientes.push(def.cuerpo);
      // Parámetro: lo que se pasa en cada llamada a ese método.
      for (const metodo of parametros.get(id) ?? []) {
        for (const m of code.matchAll(new RegExp(`\\b${metodo}\\s*\\(`, "g"))) {
          pendientes.push(balanceado(code, m.index + m[0].length, "(", ")"));
        }
      }
    }
  }
  return encontradas;
}

/** Los flags (--algo) dentro de los literales de un sumidero. */
function flagsDe(exprConLiterales) {
  const flags = [];
  for (const lit of exprConLiterales.match(/"(?:[^"\\]|\\.)*"/g) ?? []) {
    for (const f of lit.match(/--[a-z][a-z-]*/g) ?? []) flags.push(f);
  }
  return flags;
}

/**
 * Las violaciones de C9 en `src`, como líneas legibles. Vacío = cumple.
 */
export function violacionesC9(src, permitido) {
  const errores = [];
  const conLiterales = limpiar(src, { literales: true });
  const code = limpiar(src, { literales: false });
  for (const api of LECTURAS_PROHIBIDAS) {
    if (api.test(code)) errores.push(`lee el entorno o la línea de comandos: ${api.source}`);
  }
  for (const api of LANZADORES_PROHIBIDOS) {
    if (api.test(code)) errores.push(`lanza procesos sin ProcessStartInfo: ${api.source}`);
  }
  const main = /\bMain\s*\(\s*string\s*\[\s*\]\s*([A-Za-z_]\w*)\s*\)/.exec(code);
  if (!main) {
    errores.push("no se encontró Main(string[] ...)");
    return errores;
  }
  const argsName = main[1];
  const lista = sumideros(code);
  if (lista.length === 0) errores.push("no se encontró ningún FileName ni Process.Start");
  for (const s of lista) {
    const llegan = fuentes(code, s.expr, { argsName, limpiadores: permitido.limpiadores });
    for (const f of llegan) {
      if (!permitido[s.tipo].includes(f)) {
        errores.push(`${f} llega a ${s.tipo === "fileName" ? "FileName" : "Arguments"}: ${s.expr.trim()}`);
      }
    }
  }
  for (const s of sumideros(conLiterales)) {
    if (s.tipo !== "arguments") continue;
    for (const f of flagsDe(s.expr)) {
      if (!permitido.flags.includes(f)) errores.push(`flag no documentado en Arguments: ${f}`);
    }
  }
  return errores;
}

/** Aplica un reemplazo y exige que haya cambiado algo (si no, la mutación no prueba nada). */
function mutar(src, de, a) {
  assert.ok(src.includes(de), `la mutación no encontró ${JSON.stringify(de)}`);
  return src.replace(de, a);
}

/** Inserta código justo después de la llave de Main. */
function enMain(src, codigo) {
  const m = /\bMain\s*\(\s*string\s*\[\s*\]\s*\w+\s*\)\s*\{/.exec(src);
  assert.ok(m, "no se encontró Main");
  const i = m.index + m[0].length;
  return src.slice(0, i) + "\n" + codigo + "\n" + src.slice(i);
}

const leer = (ruta) => {
  assert.ok(existsSync(ruta), `falta ${ruta}`);
  return readFileSync(ruta, "utf8");
};

describe("C9: MiniDeckOculto.cs (lanzador del modo repo)", () => {
  test("regresión: FileName y Arguments salen solo de su interfaz documentada (args[0], args[1], --autostart)", () => {
    assert.deepEqual(violacionesC9(leer(OCULTO), PERMITIDO.oculto), []);
  });

  test("regresión: C9 falla si el lanzador ejecuta args[2] (FileName = args[2])", () => {
    const src = mutar(leer(OCULTO), "info.FileName = node;", "info.FileName = args[2];");
    assert.ok(violacionesC9(src, PERMITIDO.oculto).some((e) => e.startsWith("args[2] llega a FileName")));
  });

  test("regresión: C9 falla si node se toma de args[2]", () => {
    const src = mutar(leer(OCULTO), "string node = args[0];", "string node = args[2];");
    assert.ok(violacionesC9(src, PERMITIDO.oculto).some((e) => e.startsWith("args[2] llega a FileName")));
  });

  test("regresión: C9 falla si args[2] se suma a Arguments", () => {
    const src = mutar(leer(OCULTO), '"\\" --autostart";', '"\\" --autostart " + args[2];');
    assert.ok(violacionesC9(src, PERMITIDO.oculto).some((e) => e.startsWith("args[2] llega a Arguments")));
  });

  test("regresión: C9 falla con Process.Start(args[2]) o un inicializador { FileName = args[2] }", () => {
    const a = enMain(leer(OCULTO), "Process.Start(args[2]);");
    assert.ok(violacionesC9(a, PERMITIDO.oculto).some((e) => e.startsWith("args[2] llega a FileName")));
    const b = enMain(leer(OCULTO), "Process.Start(new ProcessStartInfo { FileName = args[2], UseShellExecute = false });");
    assert.ok(violacionesC9(b, PERMITIDO.oculto).some((e) => e.startsWith("args[2] llega a FileName")));
  });

  test("regresión: C9 falla si args[2] pasa por un método auxiliar o por otra variable", () => {
    const src = enMain(leer(OCULTO), "string otro = args[2]; Lanzar(otro);").replace(
      /\n}\s*$/,
      "\n    static void Lanzar(string ruta) { Process.Start(ruta); }\n}\n",
    );
    assert.ok(violacionesC9(src, PERMITIDO.oculto).some((e) => e.startsWith("args[2] llega a FileName")));
  });

  test("regresión: C9 falla si lee variables de entorno o usa flags no documentados", () => {
    const a = mutar(leer(OCULTO), "info.FileName = node;", 'info.FileName = Environment.GetEnvironmentVariable("X");');
    assert.ok(violacionesC9(a, PERMITIDO.oculto).some((e) => e.includes("GetEnvironmentVariable")));
    const b = mutar(leer(OCULTO), '"\\" --autostart";', '"\\" --autostart --inspect";');
    assert.ok(violacionesC9(b, PERMITIDO.oculto).includes("flag no documentado en Arguments: --inspect"));
  });
});

// ---------- C9 corregido (V-I vuelta 1): MiniDeckOculto.cs, (a), (b) y (c) ----------

const norm = (s) => s.replace(/\s+/g, " ").trim();

/** La instrucción (hasta su ";") que contiene la posición `i`. */
function instruccion(code, i) {
  const ini = Math.max(code.lastIndexOf(";", i), code.lastIndexOf("{", i), code.lastIndexOf("}", i)) + 1;
  const fin = code.indexOf(";", i);
  return norm(code.slice(ini, fin < 0 ? code.length : fin + 1));
}

/** Las instrucciones que asignan (=, +=, -=) a `nombre`. */
function asignacionesA(code, nombre) {
  return [...code.matchAll(new RegExp(`\\b${nombre}\\s*(?:[+-]=|=(?!=))`, "g"))].map((m) => instruccion(code, m.index));
}

/**
 * Las violaciones de C9 corregido en MiniDeckOculto.cs, como líneas legibles.
 * Vacío = cumple:
 *   (a) con 3 o más argumentos no se ejecuta args[2] ni se agrega a Arguments:
 *       la primera instrucción de Main rechaza todo lo que no sean 2 argumentos
 *       (BadArgs = 64) y de args solo se usan args.Length, args[0] y args[1];
 *   (b) FileName = args[0] y Arguments = args[1] entre comillas + --autostart,
 *       nada más (una sola asignación de cada uno, un solo Process.Start(info));
 *   (c) UseShellExecute = false.
 */
export function violacionesOculto(src) {
  const errores = [];
  const code = limpiar(src, { literales: true });
  const sinLit = limpiar(src, { literales: false });
  const main = /\bstatic\s+int\s+Main\s*\(\s*string\s*\[\s*\]\s*args\s*\)\s*\{/.exec(code);
  if (!main) return ["no se encontró static int Main(string[] args)"];
  const cuerpoMain = balanceado(code, main.index + main[0].length, "{", "}");

  // (a)
  const primera = norm(cuerpoMain.slice(0, cuerpoMain.indexOf(";") + 1));
  if (primera !== "if (args.Length != 2) return BadArgs;") {
    errores.push(`(a) la primera instrucción de Main no rechaza todo lo que no sean 2 argumentos: ${primera}`);
  }
  if (!/\bconst\s+int\s+BadArgs\s*=\s*64\s*;/.test(code)) errores.push("(a) BadArgs no es 64");
  const usos = [...sinLit.matchAll(/\bargs\b(\s*\.\s*Length\b|\s*\[[^\]]*\])?/g)].map((m) => norm(m[0]).replace(/\s/g, ""));
  const esperados = ["args", "args.Length", "args[0]", "args[1]"]; // firma de Main, la comprobación, node y script
  if (JSON.stringify(usos) !== JSON.stringify(esperados)) {
    errores.push(`(a) args se usa fuera de args.Length, args[0] y args[1]: ${JSON.stringify(usos)}`);
  }

  // (b)
  const exacto = (que, lista, esperado) => {
    if (JSON.stringify(lista) !== JSON.stringify(esperado)) errores.push(`(b) ${que}: ${JSON.stringify(lista)}`);
  };
  exacto("node sale solo de args[0]", asignacionesA(code, "node"), ["string node = args[0];"]);
  exacto("script sale solo de args[1]", asignacionesA(code, "script"), ["string script = args[1];"]);
  exacto("FileName = node, una vez", asignacionesA(code, "FileName"), ["info.FileName = node;"]);
  exacto("Arguments = args[1] entre comillas + --autostart, una vez", asignacionesA(code, "Arguments"), [
    'info.Arguments = "\\"" + script + "\\" --autostart";',
  ]);
  if (!code.includes("if (script.IndexOf('\"') >= 0) return BadArgs;")) {
    errores.push("(b) un script con comillas no se rechaza (rompería las comillas de Arguments)");
  }
  exacto(
    "un solo Process.Start(info)",
    [...code.matchAll(/\bProcess\s*\.\s*Start\s*\(/g)].map((m) => norm(balanceado(code, m.index + m[0].length, "(", ")"))),
    ["info"],
  );
  exacto(
    "un solo new ProcessStartInfo()",
    [...code.matchAll(/\bnew\s+ProcessStartInfo\b/g)].map((m) => instruccion(code, m.index)),
    ["ProcessStartInfo info = new ProcessStartInfo();"],
  );
  if (/\bStartInfo\b/.test(code)) errores.push("(b) usa Process.StartInfo");

  // (c)
  const shell = asignacionesA(code, "UseShellExecute");
  if (JSON.stringify(shell) !== JSON.stringify(["info.UseShellExecute = false;"])) {
    errores.push(`(c) UseShellExecute no es false (una vez): ${JSON.stringify(shell)}`);
  }
  return errores;
}

/** Inserta código justo después de una línea dada de MiniDeckOculto.cs. */
function despuesDe(src, linea, codigo) {
  return mutar(src, linea, `${linea}\n        ${codigo}`);
}

const RELAJADO = ["if (args.Length != 2) return BadArgs;", "if (args.Length < 2) return BadArgs;"];

describe("C9 corregido: MiniDeckOculto.cs, (a) 3+ argumentos, (b) FileName/Arguments exactos, (c) UseShellExecute", () => {
  test("regresión: (a), (b) y (c) se cumplen hoy (su código no se cambia)", () => {
    assert.deepEqual(violacionesOculto(leer(OCULTO)), []);
  });

  test("regresión: (a) falla si acepta 3 o más argumentos (aunque no use args[2])", () => {
    const e = violacionesOculto(mutar(leer(OCULTO), ...RELAJADO));
    assert.ok(e.some((x) => x.startsWith("(a) la primera instrucción")), e.join("\n"));
  });

  test("regresión: (a) falla si ejecuta args[2] (FileName, Process.Start o un auxiliar)", () => {
    const src = mutar(leer(OCULTO), ...RELAJADO);
    const casos = [
      mutar(src, "info.FileName = node;", "info.FileName = args.Length > 2 ? args[2] : node;"),
      despuesDe(src, "info.CreateNoWindow = true;", "if (args.Length > 2) Process.Start(args[2]);"),
      despuesDe(src, "info.CreateNoWindow = true;", "if (args.Length > 2) info.FileName = args[2];"),
      mutar(src, "string node = args[0];", "string node = args.Length > 2 ? args[2] : args[0];"),
    ];
    for (const caso of casos) {
      const e = violacionesOculto(caso);
      assert.ok(e.some((x) => x.startsWith("(a) args se usa fuera")), e.join("\n"));
      assert.ok(e.some((x) => x.startsWith("(b)")), e.join("\n"));
    }
  });

  test("regresión: (a) falla si le pasa args[2..] a node (+=, string.Join o un for)", () => {
    const src = mutar(leer(OCULTO), ...RELAJADO);
    const casos = [
      despuesDe(src, "info.CreateNoWindow = true;", 'if (args.Length > 2) info.Arguments += " " + args[2];'),
      mutar(src, '"\\" --autostart";', '"\\" --autostart " + string.Join(" ", args, 2, args.Length - 2);'),
      despuesDe(src, "info.CreateNoWindow = true;", 'for (int i = 2; i < args.Length; i++) info.Arguments += " \\"" + args[i] + "\\"";'),
      despuesDe(src, "info.CreateNoWindow = true;", 'info.Arguments = info.Arguments + " " + string.Join(" ", args);'),
    ];
    for (const caso of casos) {
      const e = violacionesOculto(caso);
      assert.ok(e.some((x) => x.startsWith("(a) args se usa fuera")), e.join("\n"));
      assert.ok(e.some((x) => x.startsWith("(b) Arguments")), e.join("\n"));
    }
  });

  test("regresión: (b) falla si Arguments pierde las comillas, cambia el flag o acepta un script con comillas", () => {
    const sinComillas = mutar(leer(OCULTO), 'info.Arguments = "\\"" + script + "\\" --autostart";', 'info.Arguments = script + " --autostart";');
    assert.ok(violacionesOculto(sinComillas).some((x) => x.startsWith("(b) Arguments")));
    const otroFlag = mutar(leer(OCULTO), '"\\" --autostart";', '"\\" --autostart --inspect";');
    assert.ok(violacionesOculto(otroFlag).some((x) => x.startsWith("(b) Arguments")));
    const sinChequeo = mutar(leer(OCULTO), "if (script.IndexOf('\"') >= 0) return BadArgs;", "");
    assert.ok(violacionesOculto(sinChequeo).some((x) => x.startsWith("(b) un script con comillas")));
  });

  test("regresión: (c) falla con UseShellExecute = true o sin asignarlo", () => {
    const verdadero = mutar(leer(OCULTO), "info.UseShellExecute = false;", "info.UseShellExecute = true;");
    assert.ok(violacionesOculto(verdadero).some((x) => x.startsWith("(c)")));
    const sinAsignar = mutar(leer(OCULTO), "info.UseShellExecute = false;", "");
    assert.ok(violacionesOculto(sinAsignar).some((x) => x.startsWith("(c)")));
  });
});

describe("C9: MiniDeck.cs (bandeja del instalador)", () => {
  test("FileName solo de rutas fijas; a Arguments solo llega la carpeta de --autoprueba", () => {
    assert.deepEqual(violacionesC9(leer(BANDEJA), PERMITIDO.bandeja), []);
  });

  test("lanza node, netsh, notepad y el navegador, y nada más (cuatro FileName)", () => {
    const code = limpiar(leer(BANDEJA), { literales: false });
    const nombres = sumideros(code)
      .filter((s) => s.tipo === "fileName")
      .map((s) => s.expr.trim());
    assert.equal(nombres.length, 4, `FileName encontrados: ${JSON.stringify(nombres)}`);
  });

  test("C9 falla si la bandeja ejecuta args[2]", () => {
    const src = leer(BANDEJA);
    const code = limpiar(src, { literales: true });
    const primero = /\bFileName\s*=(?!=)\s*([^;]+);/.exec(code);
    assert.ok(primero, "no hay ningún FileName =");
    const mutado = mutar(src, primero[0], `FileName = args[2];`);
    assert.ok(violacionesC9(mutado, PERMITIDO.bandeja).some((e) => e.startsWith("args[2] llega a FileName")));
    const otro = enMain(src, "Process.Start(args[2]);");
    assert.ok(violacionesC9(otro, PERMITIDO.bandeja).some((e) => e.startsWith("args[2] llega a FileName")));
  });

  test("C9 falla si args[1] (la carpeta de --autoprueba) llega a FileName", () => {
    const src = enMain(leer(BANDEJA), "Process.Start(System.IO.Path.Combine(args[1], \"x.exe\"));");
    assert.ok(violacionesC9(src, PERMITIDO.bandeja).some((e) => e.startsWith("args[1] llega a FileName")));
  });
});

describe("C# 5: MiniDeck.cs compila con el csc del .NET Framework 4.x", () => {
  test("sin interpolación, sin =>, sin ?. y sin nameof", () => {
    const source = leer(BANDEJA);
    assert.doesNotMatch(source, /\$"/);
    assert.doesNotMatch(source, /=>/);
    assert.doesNotMatch(source, /\?\./);
    assert.doesNotMatch(source, /\bnameof\b/);
  });
});

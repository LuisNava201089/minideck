// Pruebas de la bandeja MiniDeck.exe (sesión I5).
//
//   node --test installer/test/
//
// Arman una instalación de prueba en una carpeta temporal:
//   MiniDeck.exe        compilado con installer/bandeja/compilar.mjs
//   MiniDeck.ico        generado con installer/icono/generar-ico.mjs
//   runtime\node.exe    copia de process.execPath
//   app\src\index.ts    installer/test/fixtures/node-falso.ts
// y corren la bandeja SOLO con --autoprueba (mutex y eventos con sufijo
// ".autoprueba", datos en <carpeta>\datos, sin ícono ni navegador: escribe lo
// que haría en <carpeta>\autoprueba.txt), --firewall plan|estado (y
// "instalar" desde la carpeta temporal, que nunca corre netsh), --red o
// argumentos inválidos. Nunca sin argumentos ni con --salir de verdad: eso
// es de U1/U2.
//
// Escenarios de --autoprueba <carpeta> <escenario>: "cliente-salir" (hace lo
// mismo que --salir, con los nombres .autoprueba) o una lista de acciones
// separadas por comas que la bandeja hace en orden después de arrancar:
//   esperar-url, esperar-funcionando, esperar-reiniciando, esperar-detenido,
//   pausa (1 s), abrir, emparejar, log, detener, iniciar, reiniciar,
//   fin-sesion, salir, nada.
//
// Cada proceso que crea una prueba se cierra en su finally: la bandeja por su
// handle; los node (falsos y sus hijos) por PID, y solo si su ejecutable es
// el runtime\node.exe de la carpeta temporal. Nunca por nombre.
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, win32 } from "node:path";
import { pathToFileURL } from "node:url";

const AQUI = import.meta.dirname;
const RAIZ_REPO = resolve(AQUI, "..", "..");
const COMPILAR = resolve(RAIZ_REPO, "installer", "bandeja", "compilar.mjs");
const CS = resolve(RAIZ_REPO, "installer", "bandeja", "MiniDeck.cs");
const GENERAR_ICO = resolve(RAIZ_REPO, "installer", "icono", "generar-ico.mjs");
const FALSO = resolve(AQUI, "fixtures", "node-falso.ts");

const TOKEN = "ficticio-".padEnd(43, "0");
const URL_OK = `http://127.0.0.1:47801/${TOKEN}/`;
const URL_JSON = JSON.stringify({ url: URL_OK });

const LOG_FECHA = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z`;

// ---------------------------------------------------------------- instalación

const raiz = mkdtempSync(join(tmpdir(), "minideck-bandeja-"));
/** Hijos lanzados por las pruebas (la bandeja): se cierran por su handle. */
const hijos = new Set();
/** PID de node (falsos y sus hijos) anotados por el node falso. */
const pidsNode = new Set();

after(() => {
  for (const hijo of hijos) if (hijo.exitCode === null && hijo.signalCode === null) hijo.kill();
  for (const pid of pidsNode) matarSiEsNuestro(pid);
  rmSync(raiz, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

let instalacionLista = null;

/** Arma (una vez) la instalación de prueba. Falla con una aserción si falta algo. */
async function instalacion() {
  assert.equal(process.platform, "win32", "la bandeja solo se prueba en Windows");
  assert.ok(existsSync(COMPILAR), "falta installer/bandeja/compilar.mjs");
  assert.ok(existsSync(CS), "falta installer/bandeja/MiniDeck.cs");
  if (instalacionLista) return instalacionLista;
  const { compilar } = await import(pathToFileURL(COMPILAR).href);
  const { generarIco } = await import(pathToFileURL(GENERAR_ICO).href);
  assert.equal(typeof compilar, "function", "compilar.mjs no exporta compilar()");
  const inst = join(raiz, "inst");
  mkdirSync(join(inst, "runtime"), { recursive: true });
  mkdirSync(join(inst, "app", "src"), { recursive: true });
  const ico = join(inst, "MiniDeck.ico");
  writeFileSync(ico, generarIco(readFileSync(resolve(RAIZ_REPO, "installer", "icono", "minideck.svg"), "utf8")));
  const exe = join(inst, "MiniDeck.exe");
  const r = compilar({ cs: CS, ico, out: exe });
  assert.equal(r.ok, true, `no compiló: ${r.motivo}`);
  copyFileSync(process.execPath, join(inst, "runtime", "node.exe"));
  copyFileSync(FALSO, join(inst, "app", "src", "index.ts"));
  writeFileSync(join(inst, "app", "package.json"), JSON.stringify({ type: "module" }));
  instalacionLista = { inst, exe, node: join(inst, "runtime", "node.exe"), compilacion: r };
  return instalacionLista;
}

let nCaso = 0;
/** Una carpeta nueva para --autoprueba. */
function carpetaNueva() {
  nCaso += 1;
  const c = join(raiz, `caso-${nCaso}`);
  mkdirSync(c, { recursive: true });
  return c;
}

// ---------------------------------------------------------------- procesos

/** ¿Sigue vivo ese PID? */
function vivo(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

/** La ruta del ejecutable de un PID (o null). Solo lectura. */
function rutaDe(pid) {
  const ps = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const r = spawnSync(ps, ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${Number(pid)}).Path`], {
    encoding: "utf8",
    windowsHide: true,
  });
  const ruta = (r.stdout ?? "").trim();
  return ruta === "" ? null : ruta;
}

/** Mata un node de la prueba por su PID, solo si su ejecutable es el runtime de la carpeta temporal. */
function matarSiEsNuestro(pid) {
  if (!vivo(pid)) return;
  const ruta = rutaDe(pid);
  const nuestro = instalacionLista ? instalacionLista.node.toLowerCase() : null;
  if (ruta !== null && nuestro !== null && ruta.toLowerCase() === nuestro) {
    try {
      process.kill(pid);
    } catch {
      // ya no estaba
    }
  }
}

/** Lanza MiniDeck.exe con un node falso en el modo dado. */
function lanzar(exe, args, { modo = "esperar", url = URL_JSON, salida = false } = {}) {
  const hijo = spawn(exe, args, {
    stdio: salida ? ["ignore", "pipe", "pipe"] : "ignore",
    windowsHide: true,
    env: { ...process.env, MINIDECK_FALSO: modo, MINIDECK_FALSO_URL: url, MINIDECK_FALSO_RAIZ: raiz },
  });
  hijos.add(hijo);
  hijo.stdoutTexto = "";
  hijo.stderrTexto = "";
  if (salida) {
    hijo.stdout.setEncoding("utf8").on("data", (d) => (hijo.stdoutTexto += d));
    hijo.stderr.setEncoding("utf8").on("data", (d) => (hijo.stderrTexto += d));
  }
  hijo.fin = new Promise((ok) => hijo.on("exit", (code) => ok(code)));
  hijo.on("error", () => {});
  return hijo;
}

/** El código de salida, o "sigue viva" si no salió en `ms`. */
async function salida(hijo, ms) {
  let t;
  const plazo = new Promise((ok) => (t = setTimeout(() => ok("sigue viva"), ms)));
  const r = await Promise.race([hijo.fin, plazo]);
  clearTimeout(t);
  return r;
}

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function esperarQue(cond, ms, que) {
  const hasta = Date.now() + ms;
  while (Date.now() < hasta) {
    if (cond()) return;
    await dormir(100);
  }
  assert.ok(cond(), `no pasó en ${ms} ms: ${que}`);
}

function leer(ruta) {
  try {
    return readFileSync(ruta, "utf8");
  } catch {
    return "";
  }
}

/** Líneas de autoprueba.txt. */
const lineas = (carpeta) => leer(join(carpeta, "autoprueba.txt")).split(/\r?\n/).filter((l) => l !== "");
/** Líneas de falso.txt (lo que anotó el node falso); registra sus PID para el finally. */
function falso(carpeta) {
  const ls = leer(join(carpeta, "datos", "falso.txt")).split(/\r?\n/).filter((l) => l !== "");
  for (const l of ls) {
    const m = /^(inicio|atado|suelto) (\d+)$/.exec(l);
    if (m) pidsNode.add(Number(m[2]));
  }
  return ls;
}
const inicios = (carpeta) =>
  falso(carpeta)
    .filter((l) => l.startsWith("inicio "))
    .map((l) => Number(l.slice(7)));
const logDe = (carpeta) => join(carpeta, "datos", "logs", "minideck.log");

/** Cierra todo lo de una prueba: bandejas por handle, node por PID (verificado). */
async function limpiar(carpetas, lanzados) {
  for (const c of carpetas) falso(c);
  for (const h of lanzados) {
    if (h.exitCode === null && h.signalCode === null) {
      h.kill();
      await salida(h, 5000);
    }
  }
  for (const c of carpetas) {
    for (const l of falso(c)) {
      const m = /^(inicio|atado|suelto) (\d+)$/.exec(l);
      if (m) matarSiEsNuestro(Number(m[2]));
    }
  }
}

/** Corre un escenario completo que termina solo (con "salir") y devuelve su carpeta. */
async function correr(escenario, opciones = {}) {
  const { exe } = await instalacion();
  const c = carpetaNueva();
  const b = lanzar(exe, ["--autoprueba", c, escenario], opciones);
  try {
    const code = await salida(b, opciones.plazo ?? 30000);
    return { carpeta: c, code };
  } finally {
    await limpiar([c], [b]);
  }
}

/** Para una bandeja de prueba con "cliente-salir" y devuelve los dos códigos. */
async function salirDe(exe, bandeja) {
  const cliente = lanzar(exe, ["--autoprueba", carpetaNueva(), "cliente-salir"]);
  const codigoCliente = await salida(cliente, 20000);
  const codigoBandeja = await salida(bandeja, 5000);
  return { codigoCliente, codigoBandeja };
}

// ---------------------------------------------------------------- pruebas

describe("bandeja: compilación", () => {
  test("compila con csc del .NET Framework sin advertencias", async () => {
    const { exe, compilacion } = await instalacion();
    assert.ok(existsSync(exe));
    assert.deepEqual(compilacion.advertencias, []);
    assert.doesNotMatch(compilacion.salida ?? "", /warning/i);
  });
});

describe("bandeja: argumentos", () => {
  test("argumentos desconocidos o incompletos: salida 64 sin hacer nada", async () => {
    const { exe } = await instalacion();
    const c = carpetaNueva();
    const casos = [
      ["--foo"],
      ["--bandeja"],
      ["--salir", "x"],
      ["--red", "x"],
      ["--firewall"],
      ["--firewall", "borrar"],
      ["--firewall", "plan"],
      ["--firewall", "plan", "estado"],
      ["--firewall", "instalar", "x"],
      ["--autoprueba"],
      ["--autoprueba", c],
      ["--autoprueba", c, "accion-rara"],
      ["--autoprueba", c, ""],
      ["--autoprueba", c, "salir,,salir"],
      ["--autoprueba", "relativa", "salir"],
      ["--autoprueba", join(c, "no-existe"), "salir"],
      ["--autoprueba", c, "salir", "x"],
      ["--SALIR"],
      ["/salir"],
    ];
    for (const args of casos) {
      const h = lanzar(exe, args);
      try {
        assert.equal(await salida(h, 10000), 64, JSON.stringify(args));
      } finally {
        await limpiar([c], [h]);
      }
    }
    assert.equal(existsSync(join(c, "datos")), false, "no lanzó node");
    assert.equal(existsSync(join(c, "autoprueba.txt")), false);
  });
});

describe("bandeja: arranque, Salir y Abrir panel", () => {
  test("arranca node con los argumentos exactos y Salir lo detiene: node sale con 0 y no queda vivo", async () => {
    const { inst } = await instalacion();
    const { carpeta, code } = await correr("esperar-url,salir");
    assert.equal(code, 0);
    const f = falso(carpeta);
    const [pid] = inicios(carpeta);
    assert.ok(pid, "node no arrancó");
    assert.ok(f.includes(`args ${JSON.stringify(["--bandeja", "--data-dir", join(carpeta, "datos")])}`), f.join("\n"));
    assert.ok(f.includes(`cwd ${join(inst, "app")}`), f.join("\n"));
    assert.ok(f.includes("stdin-cerrado"), "Salir no cerró stdin");
    assert.equal(vivo(pid), false, "node sigue vivo");
    const l = lineas(carpeta);
    assert.ok(l.includes("estado funcionando"), l.join("\n"));
    assert.equal(l.at(-1), "estado detenido", l.join("\n"));
  });

  test("Abrir panel y Emparejar iPad: abre la URL validada y la misma con #emparejar", async () => {
    const { carpeta, code } = await correr("esperar-url,abrir,emparejar,salir");
    assert.equal(code, 0);
    const l = lineas(carpeta);
    assert.ok(l.includes(`abrir ${URL_OK}`), l.join("\n"));
    assert.ok(l.includes(`abrir ${URL_OK}#emparejar`), l.join("\n"));
    assert.equal(l.filter((x) => x.startsWith("abrir ")).length, 2);
    assert.equal(l.includes("rechazada"), false);
  });

  test("puertos en el borde (1 y 65535) se aceptan", async () => {
    for (const puerto of [1, 65535]) {
      const url = `http://127.0.0.1:${puerto}/${TOKEN}/`;
      const { carpeta } = await correr("esperar-url,abrir,salir", { url: JSON.stringify({ url }) });
      assert.ok(lineas(carpeta).includes(`abrir ${url}`), `${puerto}: ${lineas(carpeta).join("\n")}`);
    }
  });

  test("URL inválida, de otro host o archivo roto: rechazada, globo y nunca abre otra cosa", async () => {
    const otraUrl = (u) => JSON.stringify({ url: u });
    const casos = [
      otraUrl(`http://127.0.0.2:47801/${TOKEN}/`),
      otraUrl(`http://localhost:47801/${TOKEN}/`),
      otraUrl(`https://127.0.0.1:47801/${TOKEN}/`),
      otraUrl(`http://127.0.0.1:47801/${TOKEN.slice(1)}/`),
      otraUrl(`http://127.0.0.1:47801/${TOKEN}0/`),
      otraUrl(`http://127.0.0.1:0/${TOKEN}/`),
      otraUrl(`http://127.0.0.1:65536/${TOKEN}/`),
      otraUrl(`http://127.0.0.1:123456/${TOKEN}/`),
      otraUrl(`${URL_OK}\n`),
      otraUrl(`${URL_OK}x`),
      otraUrl(`${URL_OK}#x`),
      otraUrl(` ${URL_OK}`),
      otraUrl(`http://127.0.0.1:\u0664\u0667\u0668\u0660\u0661/${TOKEN}/`),
      otraUrl(`http://127.0.0.1:47801/${TOKEN.slice(0, 42)}\u00e9/`),
      otraUrl("javascript:alert(1)"),
      otraUrl("file:///C:/Windows/System32/calc.exe"),
      otraUrl("\\\\servidor\\carpeta\\programa.exe"),
      otraUrl(`http://127.0.0.1:47801@ejemplo.invalid/${TOKEN}/`),
      JSON.stringify({ url: 47801 }),
      JSON.stringify([URL_OK]),
      JSON.stringify({ otra: URL_OK }),
      URL_JSON.slice(0, -1),
      "no es json",
      "x".repeat(30000),
      `\uFEFF${URL_JSON}`,
      "[".repeat(20000),
    ];
    for (const url of casos) {
      const { carpeta } = await correr("esperar-url,abrir,emparejar,salir", { url });
      const l = lineas(carpeta);
      const caso = url.slice(0, 120);
      assert.equal(l.filter((x) => x === "rechazada").length, 2, `${caso}: ${l.join("\n")}`);
      assert.equal(l.some((x) => x.startsWith("abrir")), false, `${caso}: abrió algo`);
      assert.ok(l.includes("globo El panel no está listo; mira el log"), caso);
    }
  });

  test("panel-url.local.json de más de 64 KB (aunque traiga una URL válida): rechazada", async () => {
    const { exe } = await instalacion();
    const c = carpetaNueva();
    mkdirSync(join(c, "datos"), { recursive: true });
    writeFileSync(join(c, "datos", "panel-url.local.json"), JSON.stringify({ url: URL_OK, relleno: "x".repeat(70000) }));
    const b = lanzar(exe, ["--autoprueba", c, "abrir,salir"], { url: "" });
    try {
      assert.equal(await salida(b, 30000), 0);
      const l = lineas(c);
      assert.ok(l.includes("rechazada"), l.join("\n"));
      assert.equal(l.some((x) => x.startsWith("abrir")), false);
    } finally {
      await limpiar([c], [b]);
    }
  });

  test("sin panel-url.local.json: rechazada", async () => {
    const { carpeta } = await correr("pausa,abrir,salir", { url: "" });
    const l = lineas(carpeta);
    assert.ok(l.includes("rechazada"), l.join("\n"));
    assert.equal(l.some((x) => x.startsWith("abrir")), false);
  });

  test("Ver log: con log anota 'log'; sin log, globo", async () => {
    const { exe } = await instalacion();
    const c = carpetaNueva();
    mkdirSync(join(c, "datos", "logs"), { recursive: true });
    writeFileSync(logDe(c), "\uFEFFlínea de prueba\n");
    const b = lanzar(exe, ["--autoprueba", c, "esperar-url,log,salir"]);
    try {
      assert.equal(await salida(b, 30000), 0);
      assert.ok(lineas(c).includes("log"), lineas(c).join("\n"));
    } finally {
      await limpiar([c], [b]);
    }
    const sinLog = await correr("esperar-url,log,salir");
    const l = lineas(sinLog.carpeta);
    assert.equal(l.includes("log"), false);
    assert.ok(l.some((x) => x.startsWith("globo ")), l.join("\n"));
  });

  test("instalación incompleta (sin runtime ni app): globo y queda detenida", async () => {
    const { exe } = await instalacion();
    const sola = join(raiz, "incompleta");
    mkdirSync(sola, { recursive: true });
    copyFileSync(exe, join(sola, "MiniDeck.exe"));
    const c = carpetaNueva();
    const b = lanzar(join(sola, "MiniDeck.exe"), ["--autoprueba", c, "pausa,salir"]);
    try {
      assert.equal(await salida(b, 15000), 0);
      const l = lineas(c);
      assert.ok(l.includes("globo MiniDeck está incompleto: reinstálalo"), l.join("\n"));
      assert.ok(l.includes("estado detenido"), l.join("\n"));
      assert.equal(l.includes("estado funcionando"), false);
      assert.equal(existsSync(join(c, "datos", "falso.txt")), false);
    } finally {
      await limpiar([c], [b]);
    }
  });
});

describe("bandeja: caídas y códigos de salida de node", () => {
  test("caída: relanza 3 veces cada 5 s y se rinde; líneas en el log con BOM", async () => {
    const { exe } = await instalacion();
    const c = carpetaNueva();
    const b = lanzar(exe, ["--autoprueba", c, "nada"], { modo: "caida" });
    try {
      await esperarQue(() => /no se relanza más/.test(leer(logDe(c))), 40000, "la bandeja se rinde");
      await dormir(500);
      assert.equal(inicios(c).length, 4, falso(c).join("\n"));
      const bytes = readFileSync(logDe(c));
      assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], "el log empieza con BOM");
      const ls = bytes.subarray(3).toString("utf8").split("\n").filter((x) => x !== "");
      assert.equal(ls.length, 4, ls.join("\n"));
      for (let i = 0; i < 3; i += 1) {
        assert.match(
          ls[i],
          new RegExp(`^${LOG_FECHA} Bandeja: node terminó con código 1; reinicio ${i + 1} de 3 en 5 s\\.$`),
        );
      }
      assert.match(
        ls[3],
        new RegExp(`^${LOG_FECHA} Bandeja: node terminó con código 1 y ya se relanzó 3 veces en 10 min: no se relanza más\\.$`),
      );
      const horas = ls.map((x) => Date.parse(x.slice(0, 24)));
      for (let i = 1; i < 4; i += 1) assert.ok(horas[i] - horas[i - 1] >= 4500, `reinicio ${i} antes de 5 s`);
      const l = lineas(c);
      assert.ok(l.includes("estado reiniciando"), l.join("\n"));
      assert.equal(l.filter((x) => x.startsWith("estado ")).at(-1), "estado detenido");
      const { codigoCliente, codigoBandeja } = await salirDe(exe, b);
      assert.equal(codigoCliente, 0);
      assert.equal(codigoBandeja, 0);
    } finally {
      await limpiar([c], [b]);
    }
  });

  test("código 4: no relanza y el estado es otro MiniDeck", async () => {
    const { exe } = await instalacion();
    const c = carpetaNueva();
    const b = lanzar(exe, ["--autoprueba", c, "nada"], { modo: "otro" });
    try {
      await esperarQue(() => lineas(c).includes("estado otro-minideck"), 15000, "estado otro-minideck");
      await dormir(6500);
      assert.equal(inicios(c).length, 1, falso(c).join("\n"));
      assert.equal(/reinicio/.test(leer(logDe(c))), false);
      const l = lineas(c);
      assert.ok(l.includes("globo Otro MiniDeck ya está corriendo"), l.join("\n"));
      assert.equal(l.filter((x) => x.startsWith("estado ")).at(-1), "estado otro-minideck");
      assert.equal((await salirDe(exe, b)).codigoBandeja, 0);
    } finally {
      await limpiar([c], [b]);
    }
  });

  test("node que ignora stdin: el Job lo termina a los ~10 s; la URL no va al log", async () => {
    const { exe } = await instalacion();
    const c = carpetaNueva();
    const b = lanzar(exe, ["--autoprueba", c, "esperar-url,abrir,detener"], { modo: "sordo" });
    try {
      await esperarQue(() => existsSync(join(c, "datos", "panel-url.local.json")), 15000, "node escribe la URL");
      const t0 = Date.now();
      const [pid] = inicios(c);
      assert.ok(pid);
      await esperarQue(() => !vivo(pid), 20000, "node muere");
      const dt = Date.now() - t0;
      assert.ok(dt >= 9000 && dt <= 15000, `murió a los ${dt} ms`);
      await esperarQue(() => lineas(c).includes("estado detenido"), 5000, "estado detenido");
      const log = leer(logDe(c));
      assert.match(log, /Bandeja: node no se detuvo en 10 s; se terminó con su Job\./);
      assert.equal(log.includes(TOKEN), false, "la URL no va al log");
      assert.ok(lineas(c).includes(`abrir ${URL_OK}`));
      assert.equal(falso(c).includes("stdin-cerrado"), false);
      assert.equal((await salirDe(exe, b)).codigoBandeja, 0);
    } finally {
      await limpiar([c], [b]);
    }
  });

  test("hijos de node: al Salir el hijo atado muere y el suelto (detached) sigue vivo", async () => {
    const { carpeta, code } = await (async () => {
      const { exe } = await instalacion();
      const c = carpetaNueva();
      const b = lanzar(exe, ["--autoprueba", c, "esperar-url,salir"], { modo: "hijos" });
      try {
        const code = await salida(b, 30000);
        const f = falso(c);
        const atado = Number(f.find((l) => l.startsWith("atado "))?.slice(6));
        const suelto = Number(f.find((l) => l.startsWith("suelto "))?.slice(7));
        assert.ok(atado > 0 && suelto > 0, f.join("\n"));
        await esperarQue(() => !vivo(atado), 5000, "el hijo atado muere");
        assert.equal(vivo(suelto), true, "el hijo suelto sigue vivo");
        return { carpeta: c, code };
      } finally {
        await limpiar([c], [b]);
      }
    })();
    assert.equal(code, 0);
    const [pid] = inicios(carpeta);
    assert.equal(vivo(pid), false);
  });
});

describe("bandeja: Job Object con KILL_ON_JOB_CLOSE (V-I vuelta 1)", () => {
  test("regresión: matar la bandeja por su PID (TerminateProcess) mata al node hijo en menos de 5 s", async () => {
    // node sordo: ignora el cierre de stdin, así que solo el Job puede matarlo.
    // Al morir la bandeja se cierra el último handle del Job y, con
    // KILL_ON_JOB_CLOSE, Windows termina a node. Sin la bandera, node seguiría.
    const { exe } = await instalacion();
    const c = carpetaNueva();
    const b = lanzar(exe, ["--autoprueba", c, "nada"], { modo: "sordo" });
    try {
      await esperarQue(() => existsSync(join(c, "datos", "panel-url.local.json")), 15000, "node escribe la URL");
      await esperarQue(() => lineas(c).includes("estado funcionando"), 5000, "funcionando");
      const [pid] = inicios(c);
      assert.ok(pid, "node no arrancó");
      assert.equal(vivo(pid), true);
      assert.equal(/Job/.test(leer(logDe(c))), false, `node quedó fuera del Job: ${leer(logDe(c))}`);
      const t0 = Date.now();
      process.kill(b.pid); // TerminateProcess del PID que creó esta prueba
      assert.notEqual(await salida(b, 5000), "sigue viva", "la bandeja no murió");
      await esperarQue(() => !vivo(pid), 5000 - (Date.now() - t0), "node muere con la bandeja");
      assert.ok(Date.now() - t0 < 5000, `node murió a los ${Date.now() - t0} ms`);
    } finally {
      await limpiar([c], [b]);
    }
  });
});

describe("bandeja: una sola instancia y --salir", () => {
  test("segunda instancia: sale con 0 sin lanzar nada y la primera abre el panel", async () => {
    const { exe } = await instalacion();
    const a = carpetaNueva();
    const segunda = carpetaNueva();
    const b = lanzar(exe, ["--autoprueba", a, "nada"]);
    let b2;
    try {
      await esperarQue(() => existsSync(join(a, "datos", "panel-url.local.json")), 15000, "la primera arranca node");
      b2 = lanzar(exe, ["--autoprueba", segunda, "nada"]);
      assert.equal(await salida(b2, 10000), 0);
      await esperarQue(() => lineas(a).includes(`abrir ${URL_OK}`), 5000, "la primera abre el panel");
      assert.equal(existsSync(join(segunda, "datos")), false);
      assert.equal(existsSync(join(segunda, "autoprueba.txt")), false);
      assert.equal(inicios(a).length, 1);
      const { codigoCliente, codigoBandeja } = await salirDe(exe, b);
      assert.equal(codigoCliente, 0);
      assert.equal(codigoBandeja, 0);
      assert.equal(vivo(inicios(a)[0]), false);
    } finally {
      await limpiar([a, segunda], b2 ? [b, b2] : [b]);
    }
  });

  test("--salir (cliente-salir) con bandeja corriendo: sale 0 y la bandeja terminó", async () => {
    const { exe } = await instalacion();
    const c = carpetaNueva();
    const b = lanzar(exe, ["--autoprueba", c, "nada"]);
    try {
      await esperarQue(() => lineas(c).includes("estado funcionando"), 15000, "funcionando");
      const { codigoCliente, codigoBandeja } = await salirDe(exe, b);
      assert.equal(codigoCliente, 0);
      assert.equal(codigoBandeja, 0);
      assert.ok(falso(c).includes("stdin-cerrado"));
      assert.equal(vivo(inicios(c)[0]), false);
    } finally {
      await limpiar([c], [b]);
    }
  });

  test("--salir (cliente-salir) sin bandeja: sale 0 al tiro", async () => {
    const { exe } = await instalacion();
    const t0 = Date.now();
    const h = lanzar(exe, ["--autoprueba", carpetaNueva(), "cliente-salir"]);
    try {
      assert.equal(await salida(h, 10000), 0);
      assert.ok(Date.now() - t0 < 5000);
    } finally {
      await limpiar([], [h]);
    }
  });
});

describe("bandeja: --firewall y --red", () => {
  test("--firewall plan instalar: las cinco líneas exactas del plan con el node de la carpeta", async () => {
    const { exe, node } = await instalacion();
    const h = lanzar(exe, ["--firewall", "plan", "instalar"], { salida: true });
    assert.equal(await salida(h, 10000), 0);
    assert.deepEqual(h.stdoutTexto.split(/\r?\n/).filter((l) => l !== ""), [
      'netsh advfirewall firewall delete rule name="MiniDeck"',
      'netsh advfirewall firewall delete rule name="MiniDeck iPad"',
      'netsh advfirewall firewall delete rule name="MiniDeck bloqueo red publica"',
      `netsh advfirewall firewall add rule name="MiniDeck iPad" dir=in action=allow program="${node}" protocol=TCP localport=47800 remoteip=localsubnet profile=private enable=yes`,
      `netsh advfirewall firewall add rule name="MiniDeck bloqueo red publica" dir=in action=block program="${node}" profile=public,domain enable=yes`,
    ]);
  });

  test("--firewall plan quitar: solo los dos delete de las reglas nuevas", async () => {
    const { exe } = await instalacion();
    const h = lanzar(exe, ["--firewall", "plan", "quitar"], { salida: true });
    assert.equal(await salida(h, 10000), 0);
    assert.deepEqual(h.stdoutTexto.split(/\r?\n/).filter((l) => l !== ""), [
      'netsh advfirewall firewall delete rule name="MiniDeck iPad"',
      'netsh advfirewall firewall delete rule name="MiniDeck bloqueo red publica"',
    ]);
  });

  test("--firewall instalar/quitar sin elevar (o fuera de Programs\\MiniDeck): salida 1 y no corre netsh", async () => {
    const { exe } = await instalacion();
    const whoami = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe");
    const elevado = /S-1-16-12288/.test(spawnSync(whoami, ["/groups"], { encoding: "utf8", windowsHide: true }).stdout ?? "");
    for (const verbo of ["instalar", "quitar"]) {
      const h = lanzar(exe, ["--firewall", verbo], { salida: true });
      assert.equal(await salida(h, 10000), 1, verbo);
      assert.equal(h.stdoutTexto, "", `${verbo}: no corre ni anuncia netsh`);
      if (elevado) assert.match(h.stderrTexto, /Programs\\MiniDeck/, verbo);
      else assert.match(h.stderrTexto, /administrador/, verbo);
    }
  });

  test("--firewall estado fuera de Programs\\MiniDeck: salida 1 sin correr nada", async () => {
    const { exe } = await instalacion();
    const h = lanzar(exe, ["--firewall", "estado"], { salida: true });
    assert.equal(await salida(h, 10000), 1);
    assert.equal(h.stdoutTexto, "");
    assert.match(h.stderrTexto, /Programs\\MiniDeck/);
  });

  test("--firewall plan sin runtime\\node.exe: salida 1", async () => {
    const { exe } = await instalacion();
    const sola = join(raiz, "sin-node");
    mkdirSync(sola, { recursive: true });
    copyFileSync(exe, join(sola, "MiniDeck.exe"));
    const h = lanzar(join(sola, "MiniDeck.exe"), ["--firewall", "plan", "instalar"], { salida: true });
    assert.equal(await salida(h, 10000), 1);
    assert.equal(h.stdoutTexto, "");
  });

  test("--red: imprime privada, publica, dominio o desconocida", async () => {
    const { exe } = await instalacion();
    const h = lanzar(exe, ["--red"], { salida: true });
    assert.equal(await salida(h, 20000), 0);
    assert.match(h.stdoutTexto, /^(privada|publica|dominio|desconocida)\r?\n$/);
  });
});

describe("bandeja: revisión adversarial", () => {
  test("node que muere con error mientras se lo detiene: no se relanza", async () => {
    const { carpeta, code } = await correr("esperar-url,detener,pausa,pausa,pausa,pausa,pausa,pausa,salir", {
      modo: "sale1-al-cerrar",
    });
    assert.equal(code, 0);
    assert.equal(inicios(carpeta).length, 1, falso(carpeta).join("\n"));
    assert.equal(/reinicio/.test(leer(logDe(carpeta))), false);
    assert.equal(lineas(carpeta).includes("estado reiniciando"), false);
  });

  test("Detener durante la espera de un reinicio: cancela el reinicio", async () => {
    const { carpeta, code } = await correr("esperar-reiniciando,detener,pausa,pausa,pausa,pausa,pausa,pausa,salir", {
      modo: "caida",
    });
    assert.equal(code, 0);
    assert.equal(inicios(carpeta).length, 1, falso(carpeta).join("\n"));
    const estados = lineas(carpeta).filter((x) => x.startsWith("estado "));
    assert.equal(estados.at(-1), "estado detenido", estados.join("\n"));
  });

  test("Reiniciar: detiene el node actual (stdin) y lanza otro", async () => {
    const { carpeta, code } = await correr("esperar-url,reiniciar,esperar-url,salir");
    assert.equal(code, 0);
    const pids = inicios(carpeta);
    assert.equal(pids.length, 2, falso(carpeta).join("\n"));
    assert.notEqual(pids[0], pids[1]);
    assert.equal(falso(carpeta).filter((l) => l === "stdin-cerrado").length, 2);
    for (const pid of pids) assert.equal(vivo(pid), false);
  });

  test("Reiniciar pone en cero el contador de caídas", async () => {
    // Cae 4 veces y se rinde (detenido); Reiniciar lanza otro y su caída vuelve a relanzarse.
    const { carpeta, code } = await correr("esperar-detenido,reiniciar,esperar-reiniciando,salir", {
      modo: "caida",
      plazo: 60000,
    });
    assert.equal(code, 0);
    assert.equal(inicios(carpeta).length, 5, falso(carpeta).join("\n"));
    const estados = lineas(carpeta).filter((x) => x.startsWith("estado "));
    const rendida = estados.indexOf("estado detenido");
    assert.ok(rendida > 0, estados.join("\n"));
    assert.ok(estados.lastIndexOf("estado reiniciando") > rendida, estados.join("\n"));
    const reinicios = leer(logDe(carpeta)).match(/reinicio \d de 3/g) ?? [];
    assert.deepEqual(reinicios, ["reinicio 1 de 3", "reinicio 2 de 3", "reinicio 3 de 3", "reinicio 1 de 3"]);
  });

  test("Iniciar con node corriendo no lanza otro", async () => {
    const { carpeta, code } = await correr("esperar-url,iniciar,pausa,salir");
    assert.equal(code, 0);
    assert.equal(inicios(carpeta).length, 1, falso(carpeta).join("\n"));
  });

  test("Detener e Iniciar: dos node seguidos, nunca a la vez", async () => {
    const { carpeta, code } = await correr("esperar-url,detener,iniciar,esperar-url,salir");
    assert.equal(code, 0);
    assert.equal(inicios(carpeta).length, 2);
    const estados = lineas(carpeta).filter((x) => x.startsWith("estado "));
    assert.deepEqual(estados, ["estado funcionando", "estado detenido", "estado funcionando", "estado detenido"]);
  });

  test("Salir dos veces y Abrir panel a la vez: la bandeja sale una vez, limpia y con 0", async () => {
    // node sordo: Salir tarda ~10 s, así las segundas instancias siempre encuentran la bandeja.
    const { exe } = await instalacion();
    const c = carpetaNueva();
    const b = lanzar(exe, ["--autoprueba", c, "nada"], { modo: "sordo" });
    const otros = [];
    try {
      await esperarQue(() => existsSync(join(c, "datos", "panel-url.local.json")), 15000, "funcionando");
      for (const esc of ["cliente-salir", "nada", "cliente-salir", "nada"]) {
        otros.push(lanzar(exe, ["--autoprueba", carpetaNueva(), esc]));
      }
      for (const o of otros) assert.equal(await salida(o, 20000), 0);
      assert.equal(await salida(b, 5000), 0);
      assert.equal(vivo(inicios(c)[0]), false);
      assert.equal(inicios(c).length, 1);
    } finally {
      await limpiar([c], [b, ...otros]);
    }
  });

  test("Salir durante un Reiniciar lento: no lanza otro node y --salir sale 0 a tiempo", async () => {
    // node sordo: Reiniciar tarda ~10 s en detenerlo. Salir llega en medio: no debe lanzar el segundo node.
    const { exe } = await instalacion();
    const c = carpetaNueva();
    const b = lanzar(exe, ["--autoprueba", c, "esperar-url,reiniciar"], { modo: "sordo" });
    try {
      await esperarQue(() => existsSync(join(c, "datos", "panel-url.local.json")), 15000, "node escribe la URL");
      await dormir(1000);
      const { codigoCliente, codigoBandeja } = await salirDe(exe, b);
      assert.equal(codigoCliente, 0, "--salir esperó más de 15 s");
      assert.equal(codigoBandeja, 0);
      assert.equal(inicios(c).length, 1, falso(c).join("\n"));
      assert.equal(vivo(inicios(c)[0]), false);
    } finally {
      await limpiar([c], [b]);
    }
  });

  test("fin de sesión: detiene node con espera máxima de 5 s", async () => {
    const { exe } = await instalacion();
    const c = carpetaNueva();
    const b = lanzar(exe, ["--autoprueba", c, "esperar-url,fin-sesion"], { modo: "sordo" });
    try {
      await esperarQue(() => existsSync(join(c, "datos", "panel-url.local.json")), 15000, "node escribe la URL");
      const t0 = Date.now();
      const [pid] = inicios(c);
      await esperarQue(() => !vivo(pid), 12000, "node muere");
      const dt = Date.now() - t0;
      assert.ok(dt >= 4000 && dt <= 9000, `murió a los ${dt} ms`);
      await dormir(6000);
      assert.equal(inicios(c).length, 1, "no se relanza");
      assert.equal((await salirDe(exe, b)).codigoBandeja, 0);
    } finally {
      await limpiar([c], [b]);
    }
  });
});

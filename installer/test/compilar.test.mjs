// Pruebas de installer/bandeja/compilar.mjs (sesión I5) con un compilador
// falso: aquí nunca corre csc.exe (la compilación real la prueba
// bandeja.test.mjs). Todo va a una carpeta temporal que se borra al final.
//
//   node --test installer/test/
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const COMPILAR = resolve(import.meta.dirname, "..", "bandeja", "compilar.mjs");

async function modulo() {
  assert.ok(existsSync(COMPILAR), "falta installer/bandeja/compilar.mjs");
  const mod = await import(pathToFileURL(COMPILAR).href);
  assert.equal(typeof mod.compilar, "function", "compilar.mjs no exporta compilar()");
  return mod;
}

const raiz = mkdtempSync(join(tmpdir(), "minideck-compilar-"));
after(() => rmSync(raiz, { recursive: true, force: true }));

let n = 0;
/** Un Windows falso (con o sin csc.exe), un .cs, un .ico y una carpeta de salida. */
function escenario({ conCsc = true, conIco = true } = {}) {
  n += 1;
  const base = join(raiz, `caso-${n}`);
  const windir = join(base, "win");
  const csc = join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  if (conCsc) {
    mkdirSync(dirname(csc), { recursive: true });
    writeFileSync(csc, "falso");
  }
  const cs = join(base, "MiniDeck.cs");
  const ico = join(base, "MiniDeck.ico");
  const salida = join(base, "salida");
  mkdirSync(salida, { recursive: true });
  writeFileSync(cs, "// falso");
  if (conIco) writeFileSync(ico, "falso");
  return { env: { SystemRoot: windir }, csc, cs, ico, out: join(salida, "MiniDeck.exe"), salida };
}

/** Un spawnSync falso que anota la llamada y hace lo que se le pide. */
function compiladorFalso({ status = 0, stdout = "", error, escribe = true } = {}) {
  const llamadas = [];
  const run = (command, args, options) => {
    llamadas.push({ command, args, options });
    if (error) return { status: null, stdout: "", stderr: "", error };
    const out = args.find((a) => a.startsWith("/out:"));
    if (escribe && out && status === 0) writeFileSync(out.slice(5), "exe nuevo");
    if (escribe && out && status !== 0) writeFileSync(out.slice(5), "exe a medias");
    return { status, stdout, stderr: "" };
  };
  return { run, llamadas };
}

describe("compilar.mjs", () => {
  test("llama al csc del .NET Framework 4.x con argumentos fijos y sin shell", async () => {
    const { compilar } = await modulo();
    const e = escenario();
    const { run, llamadas } = compiladorFalso();
    const r = compilar({ cs: e.cs, ico: e.ico, out: e.out, env: e.env, run });
    assert.equal(r.ok, true, r.motivo);
    assert.equal(llamadas.length, 1);
    const { command, args, options } = llamadas[0];
    assert.equal(command, e.csc);
    assert.deepEqual(args.slice(0, 6), [
      "/nologo",
      "/target:winexe",
      "/optimize+",
      `/win32icon:${e.ico}`,
      "/r:System.Windows.Forms.dll",
      "/r:System.Drawing.dll",
    ]);
    assert.ok(args[6].startsWith("/out:"), args[6]);
    // Compila a un temporal junto a la salida, con el mismo nombre de archivo.
    const tmp = args[6].slice(5);
    assert.notEqual(tmp, e.out);
    assert.equal(basename(tmp), basename(e.out));
    assert.equal(dirname(dirname(tmp)), e.salida);
    assert.equal(args[7], e.cs);
    assert.equal(args.length, 8);
    assert.ok(options === undefined || options.shell === undefined || options.shell === false, "nunca con shell");
    // Queda el exe nuevo y nada más en la carpeta de salida.
    assert.equal(readFileSync(e.out, "utf8"), "exe nuevo");
    assert.deepEqual(readdirSync(e.salida), ["MiniDeck.exe"]);
  });

  test("sin csc.exe: dice por qué y no corre nada", async () => {
    const { compilar } = await modulo();
    const e = escenario({ conCsc: false });
    const { run, llamadas } = compiladorFalso();
    const r = compilar({ cs: e.cs, ico: e.ico, out: e.out, env: e.env, run });
    assert.equal(r.ok, false);
    assert.match(r.motivo, /csc\.exe/);
    assert.equal(llamadas.length, 0);
    assert.equal(existsSync(e.out), false);
  });

  test("sin el .ico: dice por qué y no corre nada", async () => {
    const { compilar } = await modulo();
    const e = escenario({ conIco: false });
    const { run, llamadas } = compiladorFalso();
    const r = compilar({ cs: e.cs, ico: e.ico, out: e.out, env: e.env, run });
    assert.equal(r.ok, false);
    assert.match(r.motivo, /\.ico/);
    assert.equal(llamadas.length, 0);
  });

  test("csc falla: el motivo trae sus errores y no queda exe a medias (el viejo sigue intacto)", async () => {
    const { compilar } = await modulo();
    const e = escenario();
    writeFileSync(e.out, "exe viejo");
    const { run } = compiladorFalso({ status: 1, stdout: "MiniDeck.cs(3,1): error CS1002: ; expected\r\n" });
    const r = compilar({ cs: e.cs, ico: e.ico, out: e.out, env: e.env, run });
    assert.equal(r.ok, false);
    assert.match(r.motivo, /código 1/);
    assert.match(r.motivo, /error CS1002/);
    assert.equal(readFileSync(e.out, "utf8"), "exe viejo");
    assert.deepEqual(readdirSync(e.salida), ["MiniDeck.exe"]);
  });

  test("csc falla sin exe previo: no queda ningún exe", async () => {
    const { compilar } = await modulo();
    const e = escenario();
    const { run } = compiladorFalso({ status: 1, stdout: "error CS0001" });
    const r = compilar({ cs: e.cs, ico: e.ico, out: e.out, env: e.env, run });
    assert.equal(r.ok, false);
    assert.deepEqual(readdirSync(e.salida), []);
  });

  test("csc no arranca: dice por qué", async () => {
    const { compilar } = await modulo();
    const e = escenario();
    const { run } = compiladorFalso({ error: Object.assign(new Error("x"), { code: "EACCES" }) });
    const r = compilar({ cs: e.cs, ico: e.ico, out: e.out, env: e.env, run });
    assert.equal(r.ok, false);
    assert.match(r.motivo, /EACCES/);
    assert.deepEqual(readdirSync(e.salida), []);
  });

  test("csc dice 0 pero el exe no aparece: dice por qué", async () => {
    const { compilar } = await modulo();
    const e = escenario();
    const { run } = compiladorFalso({ escribe: false });
    const r = compilar({ cs: e.cs, ico: e.ico, out: e.out, env: e.env, run });
    assert.equal(r.ok, false);
    assert.match(r.motivo, /no aparece/);
    assert.deepEqual(readdirSync(e.salida), []);
  });

  test("las advertencias de csc salen aparte", async () => {
    const { compilar } = await modulo();
    const e = escenario();
    const { run } = compiladorFalso({ stdout: "MiniDeck.cs(9,5): warning CS0168: x\r\n" });
    const r = compilar({ cs: e.cs, ico: e.ico, out: e.out, env: e.env, run });
    assert.equal(r.ok, true);
    assert.deepEqual(r.advertencias, ["MiniDeck.cs(9,5): warning CS0168: x"]);
  });

  test("rutas relativas: no corre nada", async () => {
    const { compilar } = await modulo();
    const e = escenario();
    const { run, llamadas } = compiladorFalso();
    const r = compilar({ cs: e.cs, ico: e.ico, out: "MiniDeck.exe", env: e.env, run });
    assert.equal(r.ok, false);
    assert.equal(llamadas.length, 0);
  });
});

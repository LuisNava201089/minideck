// Pruebas de la sesión I7 (docs/plan-instalador.md): installer/MiniDeck.iss,
// installer/sandbox/crear-wsb.mjs y lo que construir.mjs le pasa a ISCC.
//
//   node --test installer/test/
//
// Son pruebas de LECTURA: el .iss se lee como texto y nunca se compila ni se
// ejecuta aquí (el instalador solo corre en Windows Sandbox, en el CI de I7b
// o en manos de Luis). crear-wsb escribe en carpetas temporales de la prueba.
// Nada de esto lanza procesos.
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const RAIZ = resolve(import.meta.dirname, "..", "..");
const ISS = join(RAIZ, "installer", "MiniDeck.iss");
const CREAR_WSB = join(RAIZ, "installer", "sandbox", "crear-wsb.mjs");
const CONSTRUIR = join(RAIZ, "installer", "construir.mjs");

const temporal = mkdtempSync(join(tmpdir(), "minideck-i7-"));
after(() => rmSync(temporal, { recursive: true, force: true }));

// ---------- Lector del .iss ----------

function leerIss() {
  assert.ok(existsSync(ISS), "falta installer/MiniDeck.iss");
  return readFileSync(ISS, "utf8").replace(/^\uFEFF/, "");
}

/** Las secciones del .iss: nombre en minúsculas -> líneas (sin las de ISPP "#..."). */
function secciones(texto) {
  const mapa = new Map();
  let actual = "";
  mapa.set(actual, []);
  for (const linea of texto.split(/\r?\n/)) {
    const m = /^\s*\[([A-Za-z]+)\]\s*$/.exec(linea);
    if (m) {
      actual = m[1].toLowerCase();
      if (!mapa.has(actual)) mapa.set(actual, []);
      continue;
    }
    mapa.get(actual).push(linea);
  }
  return mapa;
}

/** Líneas útiles de una sección que no es [Code]: sin vacías, comentarios ";" ni ISPP "#". */
function lineasUtiles(mapa, nombre) {
  return (mapa.get(nombre) ?? []).map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith(";") && !l.startsWith("#"));
}

/** [Setup] como objeto clave -> valor (la clave en su forma original). */
function setup(mapa) {
  const out = {};
  for (const l of lineasUtiles(mapa, "setup")) {
    const i = l.indexOf("=");
    assert.ok(i > 0, `línea de [Setup] sin "=": ${l}`);
    out[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  }
  return out;
}

/** Una entrada "Clave: valor; Clave: "valor; con punto y coma"" como objeto (claves en minúsculas). */
function entrada(linea) {
  const out = {};
  let i = 0;
  while (i < linea.length) {
    while (linea[i] === " " || linea[i] === ";") i++;
    if (i >= linea.length) break;
    const dos = linea.indexOf(":", i);
    assert.ok(dos > i, `entrada mal formada: ${linea}`);
    const clave = linea.slice(i, dos).trim().toLowerCase();
    i = dos + 1;
    while (linea[i] === " ") i++;
    let valor = "";
    if (linea[i] === '"') {
      i++;
      for (;;) {
        assert.ok(i < linea.length, `comillas sin cerrar: ${linea}`);
        if (linea[i] === '"') {
          if (linea[i + 1] === '"') {
            valor += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        valor += linea[i++];
      }
      while (i < linea.length && linea[i] !== ";") i++;
    } else {
      const fin = linea.indexOf(";", i);
      valor = (fin < 0 ? linea.slice(i) : linea.slice(i, fin)).trim();
      i = fin < 0 ? linea.length : fin;
    }
    out[clave] = valor;
  }
  return out;
}

function entradas(mapa, nombre) {
  return lineasUtiles(mapa, nombre).map(entrada);
}

const flags = (e) => (e.flags ?? "").toLowerCase().split(/\s+/).filter(Boolean);

/**
 * El [Code] sin comentarios ("//", "{ }" y "(* *)"), con las cadenas
 * Pascal ('...' con '' adentro) intactas.
 */
function codigo(mapa) {
  const texto = (mapa.get("code") ?? []).join("\n");
  let out = "";
  let i = 0;
  while (i < texto.length) {
    const c = texto[i];
    if (c === "'") {
      let j = i + 1;
      for (;;) {
        assert.ok(j < texto.length, "cadena Pascal sin cerrar en [Code]");
        if (texto[j] === "'") {
          if (texto[j + 1] === "'") {
            j += 2;
            continue;
          }
          break;
        }
        assert.notEqual(texto[j], "\n", "cadena Pascal partida en dos líneas en [Code]");
        j++;
      }
      out += texto.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && texto[i + 1] === "/") {
      while (i < texto.length && texto[i] !== "\n") i++;
    } else if (c === "{") {
      const fin = texto.indexOf("}", i);
      assert.ok(fin > 0, "comentario { sin cerrar en [Code]");
      out += texto.slice(i, fin + 1).replace(/[^\n]/g, " ");
      i = fin + 1;
    } else if (c === "(" && texto[i + 1] === "*") {
      const fin = texto.indexOf("*)", i);
      assert.ok(fin > 0, "comentario (* sin cerrar en [Code]");
      out += texto.slice(i, fin + 2).replace(/[^\n]/g, " ");
      i = fin + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Las llamadas `nombre(...)` del código, con sus paréntesis balanceados (sin contar los de las cadenas). */
function llamadas(code, nombre) {
  const out = [];
  const re = new RegExp(`\\b${nombre}\\s*\\(`, "g");
  let m;
  while ((m = re.exec(code))) {
    let prof = 0;
    let j = m.index + m[0].length - 1;
    let enCadena = false;
    for (; j < code.length; j++) {
      const c = code[j];
      if (c === "'") enCadena = !enCadena;
      if (enCadena) continue;
      if (c === "(") prof++;
      else if (c === ")" && --prof === 0) break;
    }
    out.push(code.slice(m.index, j + 1));
  }
  return out;
}

/** Los argumentos de primer nivel de una llamada `f(a, b, ...)`. */
function argumentos(llamada) {
  const cuerpo = llamada.slice(llamada.indexOf("(") + 1, -1);
  const out = [];
  let prof = 0;
  let enCadena = false;
  let actual = "";
  for (const c of cuerpo) {
    if (c === "'") enCadena = !enCadena;
    if (!enCadena) {
      if (c === "(") prof++;
      if (c === ")") prof--;
      if (c === "," && prof === 0) {
        out.push(actual.trim());
        actual = "";
        continue;
      }
    }
    actual += c;
  }
  out.push(actual.trim());
  return out;
}

/** El cuerpo de una función o procedimiento del [Code] (hasta el "end;" a su nivel). */
function cuerpo(code, nombre) {
  const re = new RegExp(`^\\s*(function|procedure)\\s+${nombre}\\b`, "im");
  const m = re.exec(code);
  assert.ok(m, `[Code] no tiene ${nombre}`);
  const resto = code.slice(m.index);
  // Del "begin" principal (el primero que no está dentro de un "var"/"const" anidado) a su "end;".
  const tokens = /\b(begin|end|case|try)\b|'(?:[^']|'')*'/gi;
  let prof = 0;
  let inicio = -1;
  let t;
  while ((t = tokens.exec(resto))) {
    if (!t[1]) continue;
    const p = t[1].toLowerCase();
    if (p === "begin" || p === "case" || p === "try") {
      if (prof === 0 && p === "begin") inicio = t.index;
      prof++;
    } else if (p === "end") {
      prof--;
      if (prof === 0 && inicio >= 0) return resto.slice(0, t.index + 3);
    }
  }
  assert.fail(`no encontré el final de ${nombre}`);
}

/** Posición de la primera aparición de `aguja` en `texto` (falla si no está). */
function posicion(texto, aguja, que) {
  const i = texto.indexOf(aguja);
  assert.ok(i >= 0, `${que}: no aparece ${aguja}`);
  return i;
}

// ---------- [Setup] y preprocesador ----------

describe("MiniDeck.iss: preprocesador y [Setup] (Inno Setup 7)", () => {
  test("exige Inno Setup 7.1 o posterior con #error", () => {
    const t = leerIss();
    assert.match(t, /^#if\s+Ver\s*<\s*EncodeVer\(\s*7\s*,\s*1\s*(,\s*0\s*)*\)\s*$/m, "falta #if Ver < EncodeVer(7,1)");
    const tras = t.slice(t.search(/^#if\s+Ver\s*</m));
    assert.match(tras.split(/^#endif/m)[0], /^\s*#error\s+\S/m, "el #if de la versión no tiene #error");
  });

  test("exige /DAppVersion con #error (lo pasa construir.mjs)", () => {
    const t = leerIss();
    const m = /^#ifndef\s+AppVersion\s*$([\s\S]*?)^#endif/m.exec(t);
    assert.ok(m, "falta #ifndef AppVersion");
    assert.match(m[1], /^\s*#error\s+\S/m);
  });

  test("las directivas de la lista de I7, con sus valores exactos", () => {
    const s = setup(secciones(leerIss()));
    const esperado = {
      AppName: "MiniDeck",
      AppVersion: "{#AppVersion}",
      AppVerName: "MiniDeck {#AppVersion}",
      DefaultDirName: "{localappdata}\\Programs\\MiniDeck",
      PrivilegesRequired: "lowest",
      DisableDirPage: "yes",
      DisableProgramGroupPage: "yes",
      ArchitecturesAllowed: "x64compatible",
      ArchitecturesInstallIn64BitMode: "x64compatible",
      UninstallDisplayIcon: "{app}\\MiniDeck.ico",
      // AppMutex ya no va (C11): ver "C11: sin AppMutex" más abajo.
      CloseApplications: "no",
      OutputDir: "Output",
      OutputBaseFilename: "MiniDeck-Setup",
      Compression: "lzma2",
      SolidCompression: "yes",
    };
    for (const [clave, valor] of Object.entries(esperado)) assert.equal(s[clave], valor, `[Setup] ${clave}`);
    assert.equal(s.SetupIconFile, "..\\dist\\MiniDeck\\MiniDeck.ico", "SetupIconFile: el .ico que genera el build");
  });

  test("AppId fijo: un GUID entre llaves (la primera escapada con {{)", () => {
    const s = setup(secciones(leerIss()));
    assert.match(s.AppId ?? "", /^\{\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/);
  });

  test("sin PrivilegesRequiredOverridesAllowed ni nada que pida admin", () => {
    const t = leerIss();
    assert.doesNotMatch(t, /PrivilegesRequiredOverridesAllowed/i);
    const s = setup(secciones(t));
    assert.equal(s.PrivilegesRequired, "lowest");
    assert.doesNotMatch(t, /\{(commonappdata|commonpf|autopf|pf|sys|win)\}/i, "constantes de carpetas de todo el equipo");
    assert.doesNotMatch(t, /\bHKLM|HKEY_LOCAL_MACHINE|\bHKA\b/i, "registro de todo el equipo");
  });

  test("ninguna directiva repetida en [Setup]", () => {
    const claves = lineasUtiles(secciones(leerIss()), "setup").map((l) => l.split("=")[0].trim().toLowerCase());
    assert.deepEqual(claves, [...new Set(claves)]);
  });

  test("idioma español", () => {
    const langs = entradas(secciones(leerIss()), "languages");
    assert.equal(langs.length, 1);
    assert.equal(langs[0].messagesfile, "compiler:Languages\\Spanish.isl");
  });
});

// ---------- Secciones ----------

describe("MiniDeck.iss: [Files], [Tasks], [Icons], [Registry], [Run]", () => {
  test("[Files]: solo dist\\MiniDeck\\* recursivo a {app}", () => {
    const files = entradas(secciones(leerIss()), "files");
    assert.equal(files.length, 1, "una sola entrada en [Files]");
    assert.equal(files[0].source, "..\\dist\\MiniDeck\\*");
    assert.equal(files[0].destdir, "{app}");
    assert.ok(flags(files[0]).includes("recursesubdirs"));
    assert.ok(flags(files[0]).includes("createallsubdirs"));
  });

  test("[Tasks]: desktopicon, inicio y firewall, las tres marcadas", () => {
    const tasks = entradas(secciones(leerIss()), "tasks");
    assert.deepEqual(
      tasks.map((t) => t.name),
      ["desktopicon", "inicio", "firewall"],
    );
    for (const t of tasks) assert.ok(!flags(t).includes("unchecked"), `${t.name} tiene que ir marcada`);
    const por = Object.fromEntries(tasks.map((t) => [t.name, t]));
    assert.equal(por.inicio.description, "Abrir MiniDeck al iniciar sesión");
    assert.equal(por.firewall.description, "Abrir el puerto para el iPad en redes privadas");
  });

  test("[Icons]: Inicio siempre y escritorio con desktopicon, ambos a {app}\\MiniDeck.exe", () => {
    const icons = entradas(secciones(leerIss()), "icons");
    assert.equal(icons.length, 2);
    const inicio = icons.find((i) => i.name === "{autoprograms}\\MiniDeck");
    const escritorio = icons.find((i) => i.name === "{autodesktop}\\MiniDeck");
    assert.ok(inicio && escritorio, JSON.stringify(icons));
    assert.equal(inicio.filename, "{app}\\MiniDeck.exe");
    assert.equal(inicio.tasks, undefined, "el acceso de Inicio no depende de una tarea");
    assert.equal(escritorio.filename, "{app}\\MiniDeck.exe");
    assert.equal(escritorio.tasks, "desktopicon");
    for (const i of icons) assert.equal(i.parameters, undefined, "los accesos abren la bandeja sin argumentos");
  });

  test("[Registry]: clave Run de HKCU con la ruta entre comillas y uninsdeletevalue, con la tarea inicio", () => {
    const reg = entradas(secciones(leerIss()), "registry");
    const run = reg.filter((r) => /CurrentVersion\\Run$/i.test(r.subkey ?? ""));
    const crea = run.find((r) => r.valuetype === "string");
    assert.ok(crea, JSON.stringify(reg));
    assert.equal(crea.root, "HKCU");
    assert.equal(crea.subkey, "Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    assert.equal(crea.valuename, "MiniDeck");
    // En el .iss: """{app}\MiniDeck.exe""" (las comillas dobladas son una comilla).
    assert.equal(crea.valuedata, '"{app}\\MiniDeck.exe"');
    assert.equal(crea.tasks, "inicio");
    assert.ok(flags(crea).includes("uninsdeletevalue"));
    for (const r of reg) assert.equal(r.root, "HKCU", "solo HKCU");
    for (const r of reg) assert.ok(!flags(r).includes("uninsdeletekey"), "nunca borra la clave entera");
  });

  test("regresión de la revisión adversarial: actualizar sin la tarea inicio quita el valor Run que dejó una instalación anterior", () => {
    const reg = entradas(secciones(leerIss()), "registry");
    const quita = reg.find((r) => flags(r).includes("deletevalue"));
    assert.ok(quita, "falta la entrada que borra el valor sin la tarea inicio");
    assert.equal(quita.root, "HKCU");
    assert.equal(quita.subkey, "Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    assert.equal(quita.valuename, "MiniDeck");
    assert.equal(quita.tasks, "not inicio");
  });

  test('[Run]: una sola entrada "Abrir MiniDeck", postinstall, nowait, skipifsilent y marcada', () => {
    const run = entradas(secciones(leerIss()), "run");
    assert.equal(run.length, 1, "nada corre en [Run] salvo Abrir MiniDeck (la migración va en [Code], antes)");
    const r = run[0];
    assert.equal(r.filename, "{app}\\MiniDeck.exe");
    assert.equal(r.description, "Abrir MiniDeck");
    assert.equal(r.parameters, undefined);
    const f = flags(r);
    for (const flag of ["postinstall", "nowait", "skipifsilent"]) assert.ok(f.includes(flag), `falta ${flag}`);
    assert.ok(!f.includes("unchecked"), "tiene que ir marcada");
    assert.ok(!f.includes("runascurrentuser") && !f.includes("shellexec"), "sin elevar ni shellexec");
  });

  test("sin [UninstallDelete], [InstallDelete], [UninstallRun] ni [Dirs]", () => {
    const mapa = secciones(leerIss());
    for (const s of ["uninstalldelete", "installdelete", "uninstallrun", "dirs"]) {
      assert.ok(!mapa.has(s), `no debe haber [${s}]`);
    }
  });
});

// ---------- [Code]: lo que se ejecuta ----------

describe("MiniDeck.iss: [Code], qué se ejecuta y cómo", () => {
  test("nunca DelTree, DeleteFile, RemoveDir ni lecturas de archivos del usuario", () => {
    const t = leerIss();
    assert.doesNotMatch(t, /DelTree/i);
    const code = codigo(secciones(t));
    for (const f of ["DeleteFile", "RemoveDir", "DelTree", "LoadStringFromFile", "LoadStringsFromFile", "LoadStringFromLockedFile", "LoadStringsFromLockedFile", "RenameFile", "FileCopy", "SaveStringToFile", "SaveStringsToFile"]) {
      assert.doesNotMatch(code, new RegExp(`\\b${f}\\b`, "i"), f);
    }
  });

  test("{userappdata} aparece una sola vez (la carpeta de datos) y solo se usa en --data-dir", () => {
    const t = leerIss();
    const apariciones = t.match(/\{userappdata\}/gi) ?? [];
    assert.equal(apariciones.length, 1, "{userappdata} fuera de CarpetaDatos");
    const code = codigo(secciones(t));
    const def = cuerpo(code, "CarpetaDatos");
    assert.match(def, /ExpandConstant\('\{userappdata\}\\MiniDeck'\)/);
    const usos = code.split("\n").filter((l) => /\bCarpetaDatos\b/.test(l) && !/^\s*function\s+CarpetaDatos\b/i.test(l));
    assert.ok(usos.length >= 2, "se usa al migrar y al borrar datos");
    for (const l of usos) assert.match(l, /' --data-dir '\s*\+\s*Comillas\(CarpetaDatos\)/, `uso de CarpetaDatos fuera de --data-dir: ${l.trim()}`);
  });

  test("ningún cmd ni shell: sin {cmd}, cmd.exe, powershell ni Exec('>')", () => {
    const t = leerIss();
    assert.doesNotMatch(t, /\{cmd\}|cmd\.exe|powershell|pwsh|\bnetsh\b(?![^\n]*advfirewall firewall delete rule)/i);
    const code = codigo(secciones(t));
    for (const f of ["Exec", "ExecAndCaptureOutput", "ExecAndLogOutput", "ShellExec", "ShellExecAsOriginalUser", "ExecAsOriginalUser"]) {
      for (const ll of llamadas(code, f)) assert.doesNotMatch(argumentos(ll)[f === "ShellExec" || f === "ShellExecAsOriginalUser" ? 1 : 0], /^'>'$/);
    }
  });

  test("solo se ejecutan MiniDeck.exe y runtime\\node.exe de {app} (rutas fijas)", () => {
    const code = codigo(secciones(leerIss()));
    assert.match(cuerpo(code, "ExeMiniDeck"), /ExpandConstant\('\{app\}\\MiniDeck\.exe'\)/);
    assert.match(cuerpo(code, "ExeNode"), /ExpandConstant\('\{app\}\\runtime\\node\.exe'\)/);
    for (const f of ["ExecAsOriginalUser", "ShellExecAsOriginalUser", "ExecAndLogOutput", "CreateShellLink"]) {
      assert.equal(llamadas(code, f).length, 0, `${f} no se usa`);
    }
    const ejecuciones = [...llamadas(code, "Exec"), ...llamadas(code, "ExecAndCaptureOutput")];
    assert.ok(ejecuciones.length >= 1);
    for (const ll of ejecuciones) {
      const [archivo] = argumentos(ll);
      assert.ok(["ExeMiniDeck", "ExeNode"].includes(archivo), `ejecuta algo que no es una ruta fija: ${ll}`);
    }
  });

  test("MiniDeck.exe se ejecuta solo con --salir, --firewall estado y --red (nunca la bandeja sin argumentos)", () => {
    const code = codigo(secciones(leerIss()));
    const ejecuciones = [...llamadas(code, "Exec"), ...llamadas(code, "ExecAndCaptureOutput")].filter((ll) => argumentos(ll)[0] === "ExeMiniDeck");
    const params = ejecuciones.map((ll) => argumentos(ll)[1]);
    assert.ok(params.length >= 3);
    for (const p of params) assert.ok(["'--salir'", "'--firewall estado'", "'--red'"].includes(p), `MiniDeck.exe con ${p}`);
    for (const ll of ejecuciones) assert.equal(argumentos(ll)[3], "SW_HIDE", `oculto: ${ll}`);
  });

  test("node se ejecuta solo con index.ts --data-dir/--migrate-from/--borrar-datos y autostart.ts remove --solo-la-de-minideck, con rutas entre comillas", () => {
    const code = codigo(secciones(leerIss()));
    const ejecuciones = [...llamadas(code, "Exec"), ...llamadas(code, "ExecAndCaptureOutput")].filter((ll) => argumentos(ll)[0] === "ExeNode");
    const permitidos = [
      /^Comillas\(ScriptIndex\)\s*\+\s*' --data-dir '\s*\+\s*Comillas\(CarpetaDatos\)\s*\+\s*' --migrate-from '\s*\+\s*Comillas\(CarpetaRepo\)$/,
      /^Comillas\(ScriptIndex\)\s*\+\s*' --data-dir '\s*\+\s*Comillas\(CarpetaDatos\)\s*\+\s*' --borrar-datos'$/,
      /^Comillas\(ScriptAutostart\)\s*\+\s*' remove --solo-la-de-minideck'$/,
    ];
    const vistos = new Set();
    for (const ll of ejecuciones) {
      const p = argumentos(ll)[1].replace(/\s+/g, " ");
      const i = permitidos.findIndex((re) => re.test(p));
      assert.ok(i >= 0, `node con argumentos no permitidos: ${p}`);
      vistos.add(i);
      assert.equal(argumentos(ll)[3], "SW_HIDE", `oculto: ${ll}`);
      assert.equal(argumentos(ll)[4], "ewWaitUntilTerminated", `espera: ${ll}`);
    }
    assert.equal(vistos.size, 3, "faltan ejecuciones de node: migrar, borrar datos y retirar la tarea");
    assert.match(cuerpo(code, "ScriptIndex"), /ExpandConstant\('\{app\}\\app\\src\\index\.ts'\)/);
    assert.match(cuerpo(code, "ScriptAutostart"), /ExpandConstant\('\{app\}\\app\\src\\autostart\.ts'\)/);
  });

  test("Comillas() quita la barra final (\\\" escaparía la comilla) y rechaza comillas dentro", () => {
    const code = codigo(secciones(leerIss()));
    const c = cuerpo(code, "Comillas");
    assert.match(c, /RemoveBackslash\(/, "Comillas tiene que quitar la barra final");
    assert.match(c, /'"'/, "Comillas pone comillas dobles");
  });

  test("ShellExec 'runas' solo para --firewall instalar y --firewall quitar", () => {
    const t = leerIss();
    const code = codigo(secciones(t));
    assert.equal((t.match(/runas/gi) ?? []).length, (code.match(/runas/gi) ?? []).length, "runas fuera de [Code]");
    const shell = llamadas(code, "ShellExec");
    assert.equal(shell.length, 2, "dos ShellExec: instalar y quitar reglas");
    const verbos = shell.map((ll) => {
      const a = argumentos(ll);
      assert.equal(a[0], "'runas'");
      assert.equal(a[1], "ExeMiniDeck");
      assert.equal(a[4], "SW_HIDE");
      assert.equal(a[5], "ewWaitUntilTerminated");
      return a[2];
    });
    assert.deepEqual(verbos.sort(), ["'--firewall instalar'", "'--firewall quitar'"]);
    assert.equal((code.match(/runas/gi) ?? []).length, 2, "runas fuera de los dos ShellExec");
  });
});

// ---------- [Code]: instalar ----------

describe("MiniDeck.iss: instalar y actualizar", () => {
  test("PrepareToInstall corre --salir si MiniDeck.exe existe y, si sale con 1, devuelve un mensaje", () => {
    const code = codigo(secciones(leerIss()));
    const c = cuerpo(code, "PrepareToInstall");
    assert.match(c, /FileExists\(ExeMiniDeck\)/);
    assert.match(c, /Exec\(ExeMiniDeck,\s*'--salir'/);
    assert.match(c, /ewWaitUntilTerminated/);
    assert.match(c, /Result\s*:=\s*'[^']*bandeja[^']*'/i, "el mensaje pide cerrar MiniDeck desde la bandeja");
    assert.match(c, /=\s*1\b/, "mira la salida 1 de --salir");
  });

  test("página de migración: casilla, carpeta y validación sin leer los archivos", () => {
    const code = codigo(secciones(leerIss()));
    assert.match(code, /'Ya usaba MiniDeck desde el repo'/);
    const v = cuerpo(code, "CarpetaRepoValida");
    assert.match(v, /FileExists\(AddBackslash\([^)]*\)\s*\+\s*'config\.local\.json'\)/);
    assert.match(v, /FileExists\(AddBackslash\([^)]*\)\s*\+\s*'src\\index\.ts'\)/);
    assert.match(v, /Pos\('"'/, "rechaza comillas en la ruta");
    assert.match(cuerpo(code, "NextButtonClick"), /CarpetaRepoValida/);
  });

  test("ssPostInstall: migra ANTES de cualquier otra cosa y la migración va antes del firewall", () => {
    const code = codigo(secciones(leerIss()));
    const c = cuerpo(code, "CurStepChanged");
    const post = c.slice(posicion(c, "ssPostInstall", "CurStepChanged"));
    const migrar = posicion(post, "Migrar", "ssPostInstall");
    const firewall = posicion(post, "Firewall", "ssPostInstall");
    assert.ok(migrar < firewall, "la migración va primero");
  });

  test("migrar: 0/3 sigue y retira la tarea del repo; 5 = Reintentar/Cancelar; otro = error, sin abrir MiniDeck ni dejar la clave Run", () => {
    const code = codigo(secciones(leerIss()));
    const m = cuerpo(code, "Migrar");
    assert.match(m, /--migrate-from/);
    assert.match(m, /=\s*5\b/);
    assert.match(m, /MB_RETRYCANCEL/);
    assert.match(m, /IDRETRY/);
    assert.match(code, /'Detén el MiniDeck del repo \(en la carpeta server: npm run autostart:stop\) y pulsa Reintentar\.'/);
    assert.match(code, /'No se migró; MiniDeck no se abrió para no crear un emparejamiento nuevo\. Mira el log\.'/);
    assert.match(m, /=\s*0\)\s*or\s*\([^)]*=\s*3\)/, "0 o 3 = éxito");
    assert.match(m, /RetirarTareaRepo/, "con éxito, retira la tarea del repo");
    assert.match(m, /NoAbrir\s*:=\s*True/, "con error, no se abre MiniDeck");
    assert.match(m, /QuitarClaveRun/, "regresión de la revisión adversarial: sin migrar, la clave Run abriría MiniDeck al iniciar sesión y crearía un token nuevo");
    const q = cuerpo(code, "QuitarClaveRun");
    assert.match(q, /RegDeleteValue\(HKCU,\s*'Software\\Microsoft\\Windows\\CurrentVersion\\Run',\s*'MiniDeck'\)/);
  });

  test("migrar solo si la casilla está marcada; sin casilla no se corre --migrate-from", () => {
    const code = codigo(secciones(leerIss()));
    const m = cuerpo(code, "Migrar");
    assert.match(m, /if\s+not\s+\(?\s*MigrarMarcado/i);
  });

  test('"Abrir MiniDeck" de [Run] depende de que la migración no haya fallado', () => {
    const t = leerIss();
    const [r] = entradas(secciones(t), "run");
    assert.equal(r.check, "PuedeAbrir");
    assert.match(cuerpo(codigo(secciones(t)), "PuedeAbrir"), /not\s+NoAbrir/);
  });

  test("retirar la tarea del repo muestra su resultado si no salió con 0", () => {
    const code = codigo(secciones(leerIss()));
    const r = cuerpo(code, "RetirarTareaRepo");
    assert.match(r, /remove --solo-la-de-minideck/);
    assert.match(r, /<>\s*0/);
    assert.match(r, /Aviso|MsgBox/);
  });

  test("firewall: estado; si no da 0, runas instalar; UAC rechazado o error = aviso con el comando y sigue; después --red", () => {
    const code = codigo(secciones(leerIss()));
    const f = cuerpo(code, "Firewall");
    assert.match(f, /WizardIsTaskSelected\('firewall'\)/);
    const estado = posicion(f, "EstadoFirewall", "Firewall");
    const instalar = posicion(f, "'--firewall instalar'", "Firewall");
    const red = posicion(f, "AvisoRedPublica", "Firewall");
    assert.ok(estado < instalar && instalar < red);
    assert.match(f, /<>\s*0/);
    // ShellExec no da el código de salida: se vuelve a mirar el estado.
    assert.ok((f.match(/EstadoFirewall/g) ?? []).length >= 2, "después de elevar se vuelve a mirar el estado");
    assert.match(code, /--firewall instalar/);
    assert.match(code, /'[^']*como administrador[^']*'/, "el aviso dice cómo hacerlo después");
    assert.doesNotMatch(f, /Abort|RaiseException/, "sigue instalando");
  });

  test("aviso de red pública: el texto del punto 4 del plan", () => {
    const code = codigo(secciones(leerIss()));
    const a = cuerpo(code, "AvisoRedPublica");
    assert.match(a, /'--red'/);
    assert.match(a, /'publica'/);
    assert.match(
      code,
      /'Tu red está como Pública: el iPad no podrá conectar\. Si es la red de tu casa, márcala como Privada en Configuración → Red e Internet → \(tu red\) → Tipo de perfil de red\.'/,
    );
  });

  test("los avisos respetan /SUPPRESSMSGBOXES (SuppressibleMsgBox)", () => {
    const code = codigo(secciones(leerIss()));
    assert.equal(llamadas(code, "MsgBox").length, 0, "MsgBox no se suprime en silencioso: usa SuppressibleMsgBox");
  });
});

// ---------- [Code]: desinstalar ----------

describe("MiniDeck.iss: desinstalar", () => {
  test("InitializeUninstall corre --salir", () => {
    const code = codigo(secciones(leerIss()));
    const c = cuerpo(code, "InitializeUninstall");
    assert.match(c, /Exec\(ExeMiniDeck,\s*'--salir'/);
    assert.match(c, /Result\s*:=\s*True/);
  });

  test("pregunta de borrar datos: No por defecto, No en silencioso, y --borrar-datos en usUninstall", () => {
    const code = codigo(secciones(leerIss()));
    assert.match(code, /'¿Borrar también tu configuración y el emparejamiento del iPad\?'/);
    const p = cuerpo(code, "PreguntarBorrarDatos");
    assert.match(p, /UninstallSilent/);
    assert.match(p, /MB_DEFBUTTON2/);
    assert.match(p, /IDNO/);
    const c = cuerpo(code, "CurUninstallStepChanged");
    const us = c.slice(posicion(c, "usUninstall", "CurUninstallStepChanged"));
    assert.match(us, /PreguntarBorrarDatos/);
    assert.match(us, /BorrarDatos/);
    assert.match(us, /QuitarFirewall/);
    assert.doesNotMatch(c, /usPostUninstall/, "después de usUninstall ya no está node: nada de borrar datos ahí");
    assert.match(cuerpo(code, "BorrarDatos"), /--borrar-datos/);
  });

  test("firewall al desinstalar: si estado no da 2, runas quitar; si no, aviso con los comandos de netsh (MiniDeck.exe ya no estará)", () => {
    const code = codigo(secciones(leerIss()));
    const q = cuerpo(code, "QuitarFirewall");
    assert.match(q, /EstadoFirewall/);
    assert.match(q, /<>\s*2/);
    assert.match(q, /'--firewall quitar'/);
    assert.match(code, /netsh advfirewall firewall delete rule name="MiniDeck iPad"/);
    assert.match(code, /netsh advfirewall firewall delete rule name="MiniDeck bloqueo red publica"/);
  });
});

// ---------- Revisión adversarial (un caso por prueba) ----------

describe("MiniDeck.iss: revisión adversarial", () => {
  test("si node no se pudo ejecutar, su error de Windows (3, 5) no pasa por 'migrado' ni por 'repo corriendo'", () => {
    const code = codigo(secciones(leerIss()));
    for (const nombre of ["Migrar", "RetirarTareaRepo", "BorrarDatos"]) {
      const c = cuerpo(code, nombre);
      assert.match(c, /if\s+not\s+ExecAndCaptureOutput\([^;]*\)\s*then\s*Codigo\s*:=\s*-1\s*;/, `${nombre}: Exec fallido = -1`);
      assert.match(c, /except\s*Codigo\s*:=\s*-1\s*;/, `${nombre}: excepción = -1`);
    }
  });

  test("si MiniDeck.exe no se pudo ejecutar, su error de Windows (2) no pasa por 'falta alguna regla' al desinstalar", () => {
    const code = codigo(secciones(leerIss()));
    assert.match(cuerpo(code, "EstadoFirewall"), /if\s+not\s+Exec\([^;]*\)\s*then\s*Codigo\s*:=\s*-1\s*;/);
  });

  test("PrepareToInstall solo detiene la instalación si --salir corrió y salió con 1", () => {
    const code = codigo(secciones(leerIss()));
    assert.match(cuerpo(code, "PrepareToInstall"), /Exec\(ExeMiniDeck,\s*'--salir'[^;]*\)\s*and\s*\(Codigo\s*=\s*1\)/);
  });

  test("código 5 en silencioso con /SUPPRESSMSGBOXES: la respuesta por defecto es Cancelar (sin bucle infinito)", () => {
    const code = codigo(secciones(leerIss()));
    assert.match(cuerpo(code, "Migrar"), /SuppressibleMsgBox\(MSG_REPO_CORRIENDO,\s*mbError,\s*MB_RETRYCANCEL,\s*IDCANCEL\)\s*=\s*IDRETRY/);
  });

  test("la tarea MiniDeck que no es del repo (sale con 0 y 'no se tocó') se avisa igual: si no, los dos MiniDeck compiten", () => {
    const code = codigo(secciones(leerIss()));
    const r = cuerpo(code, "RetirarTareaRepo");
    assert.match(r, /Pos\('no se tocó',\s*Detalle\)\s*>\s*0/);
    const autostart = readFileSync(join(RAIZ, "server", "src", "autostart.ts"), "utf8");
    assert.match(autostart, /"Hay una tarea MiniDeck que no creó MiniDeck: no se tocó\."/, "el texto que busca el .iss existe en autostart.ts");
  });

  test("carpeta del repo: raíz de unidad, ruta relativa o con comillas no se acepta; la migración usa la misma carpeta validada", () => {
    const code = codigo(secciones(leerIss()));
    const v = cuerpo(code, "CarpetaRepoValida");
    assert.match(v, /Dir\s*:=\s*RemoveBackslash\(Trim\(Carpeta\)\)/);
    assert.match(v, /Length\(Dir\)\s*>\s*3/, "C:\\ no es una carpeta server");
    assert.match(v, /Copy\(Dir,\s*2,\s*2\)\s*=\s*':\\'/, "absoluta con unidad");
    assert.match(v, /Copy\(Dir,\s*1,\s*2\)\s*=\s*'\\\\'/, "o UNC");
    assert.match(v, /Pos\('"',\s*Dir\)\s*=\s*0/);
    assert.match(cuerpo(code, "CarpetaRepo"), /RemoveBackslash\(Trim\(PaginaMigracion\.Values\[0\]\)\)/);
    assert.match(cuerpo(code, "NextButtonClick"), /CarpetaRepoValida\(PaginaMigracion\.Values\[0\]\)/);
  });

  test("la casilla de migración empieza desmarcada (en silencioso no se migra nada sin pedirlo)", () => {
    const code = codigo(secciones(leerIss()));
    assert.match(cuerpo(code, "InitializeWizard"), /CasillaMigrar\.Checked\s*:=\s*False/);
  });

  test("al desinstalar, los datos se preguntan y borran ANTES de tocar el firewall (con node todavía en {app})", () => {
    const code = codigo(secciones(leerIss()));
    const c = cuerpo(code, "CurUninstallStepChanged");
    assert.ok(posicion(c, "PreguntarBorrarDatos", "usUninstall") < posicion(c, "QuitarFirewall", "usUninstall"));
  });

  test("ssPostInstall no ejecuta nada antes de Migrar (ni firewall ni --red)", () => {
    const code = codigo(secciones(leerIss()));
    const c = cuerpo(code, "CurStepChanged");
    const post = c.slice(posicion(c, "ssPostInstall", "CurStepChanged"));
    const antes = post.slice(0, posicion(post, "Migrar", "ssPostInstall"));
    assert.doesNotMatch(antes, /Exec|Firewall|AvisoRedPublica|RetirarTareaRepo/);
  });
});

// ---------- Vuelta de arreglo de I7: la página de migración en dos páginas ----------
//
// Veredicto (job "instalar" de I7b, d85ee7c): con /VERYSILENT el instalador
// abortaba ("Debe introducir una ruta completa con la letra de la unidad") porque
// la casilla y la carpeta estaban en el mismo TInputDirWizardPage, e Inno valida
// su campo vacío al pasar la página aunque la casilla esté desmarcada.

/** La página de la casilla: la variable que recibe CreateCustomPage(wpSelectTasks, ...). */
function paginaCasilla(code) {
  const m = /(\w+)\s*:=\s*CreateCustomPage\(\s*wpSelectTasks\s*,/.exec(cuerpo(code, "InitializeWizard"));
  assert.ok(m, "la casilla va en su propia página: CreateCustomPage(wpSelectTasks, ...) en InitializeWizard");
  return m[1];
}

describe("MiniDeck.iss: página de migración en dos páginas (vuelta de arreglo de I7)", () => {
  test("dos páginas: la casilla en una página propia y la carpeta (TInputDirWizardPage) en otra, justo después", () => {
    const code = codigo(secciones(leerIss()));
    const w = cuerpo(code, "InitializeWizard");
    const p = paginaCasilla(code);
    assert.notEqual(p, "PaginaMigracion", "la casilla no comparte página con la carpeta");
    assert.match(w, new RegExp(`CasillaMigrar\\s*:=\\s*TNewCheckBox\\.Create\\(${p}\\)`));
    assert.match(w, new RegExp(`CasillaMigrar\\.Parent\\s*:=\\s*${p}\\.Surface`), "la casilla está en la página 1");
    assert.doesNotMatch(code, /CasillaMigrar\.Parent\s*:=\s*PaginaMigracion\b/, "la casilla no está en la página de carpeta");
    assert.match(w, /CasillaMigrar\.Caption\s*:=\s*'Ya usaba MiniDeck desde el repo'/);
    const dir = llamadas(w, "CreateInputDirPage");
    assert.equal(dir.length, 1, "una sola página de carpeta");
    assert.match(w, /PaginaMigracion\s*:=\s*CreateInputDirPage\(/);
    assert.equal(argumentos(dir[0])[0], `${p}.ID`, "la página de carpeta va justo después de la de la casilla");
  });

  test("ShouldSkipPage salta la página de carpeta cuando la casilla está desmarcada", () => {
    const code = codigo(secciones(leerIss()));
    const s = cuerpo(code, "ShouldSkipPage");
    assert.match(s, /PageID\s*=\s*PaginaMigracion\.ID\s*\)?\s*and\s*\(?\s*not\s+MigrarMarcado\b/);
    assert.doesNotMatch(s, /\bor\b/i, "solo salta la página de carpeta, y solo sin casilla");
    assert.doesNotMatch(s, new RegExp(`${paginaCasilla(code)}\\.ID`), "la página de la casilla nunca se salta");
  });

  test("la validación de la carpeta no corre con la casilla desmarcada (ni la nuestra ni la de Inno)", () => {
    const code = codigo(secciones(leerIss()));
    // La de Inno (ruta completa con letra de unidad) corre en cada TInputDirWizardPage que
    // se muestra: solo no corre si ShouldSkipPage la salta.
    assert.match(cuerpo(code, "ShouldSkipPage"), /PaginaMigracion\.ID/);
    // La nuestra: solo en NextButtonClick, en la página de carpeta y con la casilla marcada.
    const usos = llamadas(code, "CarpetaRepoValida").filter((l) => !/^CarpetaRepoValida\(const\b/.test(l));
    assert.equal(usos.length, 1, "CarpetaRepoValida se llama en un solo lugar");
    assert.match(cuerpo(code, "NextButtonClick"), /CurPageID\s*=\s*PaginaMigracion\.ID\s*\)\s*and\s*MigrarMarcado\s+then\s+if\s+not\s+CarpetaRepoValida\(/);
  });

  test("en silencioso (/SILENT, /VERYSILENT) la casilla vale desmarcada: nunca se migra ni se pide la carpeta", () => {
    const code = codigo(secciones(leerIss()));
    const m = cuerpo(code, "MigrarMarcado");
    assert.match(m, /Result\s*:=\s*\(?\s*not\s+WizardSilent\s*\)?\s*and\b/, "MigrarMarcado es False con WizardSilent");
    assert.match(m, /CasillaMigrar\.Checked/);
    assert.doesNotMatch(code, /CasillaMigrar\.Checked\s*:=\s*True/, "nada la marca sola");
    assert.doesNotMatch(code, /GetPreviousData|SetPreviousData|\{param:/i, "ni datos de una instalación anterior ni parámetros de línea de comandos");
  });

  test("ninguna ruta por defecto rellena el campo de carpeta", () => {
    const code = codigo(secciones(leerIss()));
    const w = cuerpo(code, "InitializeWizard");
    const [dir] = llamadas(w, "CreateInputDirPage");
    assert.ok(dir, "falta CreateInputDirPage");
    const a = argumentos(dir);
    assert.equal(a.length, 6);
    assert.equal(a[0], `${paginaCasilla(code)}.ID`, "la página de carpeta va después de la casilla");
    assert.equal(a[4], "False", "AppendDir = False");
    assert.equal(a[5], "''", "sin carpeta nueva por defecto");
    const asignaciones = [...code.matchAll(/PaginaMigracion\.Values\[\d+\]\s*:=\s*([^;]+);/g)].map((x) => x[1].trim());
    assert.deepEqual(asignaciones, ["''"], "el campo solo se asigna vacío");
    assert.doesNotMatch(code, /PaginaMigracion\.Edits\[\d+\]\.Text\s*:=/);
  });
});

// ---------- C11 (V-I vuelta 1): sin AppMutex; --salir es el único cierre ----------
//
// Inno comprueba AppMutex al arrancar, antes de PrepareToInstall: con la bandeja
// abierta, el Setup se quedaba en "cierra MiniDeck" y --salir no alcanzaba a
// correr. El único mecanismo es --salir, en PrepareToInstall y en
// InitializeUninstall; si sale con 1, un mensaje pide cerrarlo desde la bandeja
// y se aborta limpio.

/** Una llamada a --salir que, si sale con 1, cambia el resultado (el cuerpo del if). */
function salirConAborto(c, que) {
  const m = /if\s+Exec\(ExeMiniDeck,\s*'--salir',\s*CarpetaPrograma,\s*SW_HIDE,\s*ewWaitUntilTerminated,\s*Codigo\)\s*and\s*\(Codigo\s*=\s*1\)\s*then\b/.exec(c);
  assert.ok(m, `${que}: no corre --salir esperando su salida, o no mira la salida 1`);
  return c.slice(m.index + m[0].length);
}

describe("MiniDeck.iss: C11, sin AppMutex y --salir como único cierre (V-I vuelta 1)", () => {
  test("[Setup] no tiene AppMutex (ni en ninguna otra línea que no sea comentario)", () => {
    const t = leerIss();
    const s = setup(secciones(t));
    assert.ok(!Object.keys(s).some((k) => k.toLowerCase() === "appmutex"), `[Setup] AppMutex=${s.AppMutex}`);
    const sinComentarios = t
      .split(/\r?\n/)
      .filter((l) => !l.trim().startsWith(";"))
      .join("\n");
    assert.doesNotMatch(sinComentarios.replace(/\[Code\][\s\S]*$/i, ""), /AppMutex/i);
    assert.doesNotMatch(codigo(secciones(t)), /AppMutex|CheckForMutexes|CreateMutex/i, "[Code] no reemplaza AppMutex por otro chequeo de mutex");
    assert.equal(s.CloseApplications, "no", "ni el Restart Manager de Inno: solo --salir");
  });

  test("regresión: PrepareToInstall llama a --salir y, si sale con 1, devuelve el mensaje de la bandeja (aborta)", () => {
    const code = codigo(secciones(leerIss()));
    const c = cuerpo(code, "PrepareToInstall");
    assert.match(c, /if\s+FileExists\(ExeMiniDeck\)\s+then/);
    const tras = salirConAborto(c, "PrepareToInstall");
    assert.match(tras, /^\s*Result\s*:=\s*'[^']*bandeja[^']*'\s*;/i, "con 1, el mensaje que pide cerrarlo desde la bandeja");
  });

  test("InitializeUninstall llama a --salir y, si sale con 1, muestra el mensaje de la bandeja y aborta (Result := False)", () => {
    const code = codigo(secciones(leerIss()));
    const c = cuerpo(code, "InitializeUninstall");
    assert.match(c, /if\s+FileExists\(ExeMiniDeck\)\s+then/);
    const tras = salirConAborto(c, "InitializeUninstall");
    const bloque = /^\s*begin\b([\s\S]*?)\bend\s*;/.exec(tras);
    assert.ok(bloque, "con 1, un bloque begin ... end");
    assert.match(bloque[1], /SuppressibleMsgBox\(\s*MSG_\w+\s*,\s*mbError\s*,\s*MB_OK\s*,\s*IDOK\s*\)/, "avisa (respeta /SUPPRESSMSGBOXES)");
    assert.match(bloque[1], /Result\s*:=\s*False\s*;/, "aborta la desinstalación");
    const nombre = /SuppressibleMsgBox\(\s*(MSG_\w+)/.exec(bloque[1])[1];
    assert.match(code, new RegExp(`\\b${nombre}\\s*=\\s*'[^']*bandeja[^']*'\\s*;`, "i"), `${nombre} pide cerrarlo desde la bandeja`);
    // Con 0 (o si --salir no pudo correr) sigue: Result empieza en True.
    assert.ok(posicion(c, "Result := True", "InitializeUninstall") < posicion(c, "'--salir'", "InitializeUninstall"));
  });

  test("regresión: --salir se corre solo en PrepareToInstall e InitializeUninstall", () => {
    const code = codigo(secciones(leerIss()));
    const con = [...llamadas(code, "Exec"), ...llamadas(code, "ExecAndCaptureOutput")].filter((ll) => argumentos(ll)[1] === "'--salir'");
    assert.equal(con.length, 2, con.join("\n"));
    assert.equal(llamadas(cuerpo(code, "PrepareToInstall"), "Exec").filter((ll) => argumentos(ll)[1] === "'--salir'").length, 1);
    assert.equal(llamadas(cuerpo(code, "InitializeUninstall"), "Exec").filter((ll) => argumentos(ll)[1] === "'--salir'").length, 1);
  });
});

// ---------- crear-wsb.mjs ----------

async function wsb() {
  assert.ok(existsSync(CREAR_WSB), "falta installer/sandbox/crear-wsb.mjs");
  const mod = await import(pathToFileURL(CREAR_WSB).href);
  for (const f of ["xmlWsb", "crearWsb"]) assert.equal(typeof mod[f], "function", `crear-wsb.mjs no exporta ${f}()`);
  return mod;
}

/** Comprueba que el XML está bien formado (etiquetas balanceadas, entidades válidas) y devuelve su árbol simple. */
function xmlBienFormado(xml) {
  assert.doesNotMatch(xml, /<\?|<!/, "sin declaración ni DOCTYPE");
  const raiz = { nombre: "#raiz", hijos: [], texto: "" };
  const pila = [raiz];
  const re = /<(\/?)([A-Za-z][\w.-]*)\s*(\/?)>|([^<]+)/g;
  let pos = 0;
  let m;
  while ((m = re.exec(xml))) {
    assert.equal(m.index, pos, `carácter suelto en la posición ${pos}`);
    pos = re.lastIndex;
    if (m[4] !== undefined) {
      const texto = m[4];
      assert.doesNotMatch(texto, /&(?!(amp|lt|gt|quot|apos);)/, `& sin escapar: ${texto}`);
      assert.doesNotMatch(texto, />/, "> sin escapar");
      pila.at(-1).texto += texto
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, "&");
      continue;
    }
    if (m[1]) {
      const cerrado = pila.pop();
      assert.equal(cerrado.nombre, m[2], "etiqueta cerrada fuera de orden");
    } else {
      const nodo = { nombre: m[2], hijos: [], texto: "" };
      pila.at(-1).hijos.push(nodo);
      if (!m[3]) pila.push(nodo);
    }
  }
  assert.equal(pos, xml.length, "XML cortado");
  assert.equal(pila.length, 1, "etiquetas sin cerrar");
  assert.equal(raiz.texto.trim(), "", "texto fuera de la raíz");
  assert.equal(raiz.hijos.length, 1, "una sola raíz");
  return raiz.hijos[0];
}

const hijo = (nodo, nombre) => nodo.hijos.filter((h) => h.nombre === nombre);

describe("installer/sandbox/crear-wsb.mjs", () => {
  test("XML válido: Output de solo lectura, red activada y sin LogonCommand", async () => {
    const { xmlWsb } = await wsb();
    const carpeta = "Z:\\Repo Falso\\installer\\Output";
    const cfg = xmlBienFormado(xmlWsb(carpeta));
    assert.equal(cfg.nombre, "Configuration");
    const [mf] = hijo(cfg, "MappedFolders");
    assert.ok(mf);
    const carpetas = hijo(mf, "MappedFolder");
    assert.equal(carpetas.length, 1);
    assert.equal(hijo(carpetas[0], "HostFolder")[0].texto, carpeta);
    assert.equal(hijo(carpetas[0], "ReadOnly")[0].texto, "true");
    assert.equal(hijo(cfg, "Networking")[0].texto, "Enable");
    assert.equal(hijo(cfg, "LogonCommand").length, 0);
    assert.doesNotMatch(xmlWsb(carpeta), /LogonCommand|Command>/);
  });

  test("escapa &, <, >, comillas y apóstrofos de la ruta (tildes intactas)", async () => {
    const { xmlWsb } = await wsb();
    const carpeta = "Z:\\Tom & Jerry's <x> \"y\" ñandú\\installer\\Output";
    const cfg = xmlBienFormado(xmlWsb(carpeta));
    assert.equal(hijo(hijo(hijo(cfg, "MappedFolders")[0], "MappedFolder")[0], "HostFolder")[0].texto, carpeta);
  });

  test("rechaza rutas que no son absolutas de Windows", async () => {
    const { xmlWsb } = await wsb();
    for (const mala of ["installer\\Output", "", "\\sin\\unidad", "C:relativa"]) {
      assert.throws(() => xmlWsb(mala), undefined, JSON.stringify(mala));
    }
  });

  test("crearWsb escribe <Output>\\MiniDeck.wsb con la ruta absoluta de esa carpeta", async () => {
    const { crearWsb } = await wsb();
    const output = join(temporal, "repo con espacio y tildé", "installer", "Output");
    mkdirSync(output, { recursive: true });
    const ruta = crearWsb({ output });
    assert.equal(ruta, join(output, "MiniDeck.wsb"));
    const cfg = xmlBienFormado(readFileSync(ruta, "utf8"));
    assert.equal(hijo(hijo(hijo(cfg, "MappedFolders")[0], "MappedFolder")[0], "HostFolder")[0].texto, resolve(output));
  });

  test("por defecto apunta a installer\\Output del repo (ignorado por git)", async () => {
    const mod = await wsb();
    assert.equal(mod.OUTPUT, join(RAIZ, "installer", "Output"));
    assert.match(readFileSync(join(RAIZ, ".gitignore"), "utf8"), /^installer\/Output\/$/m);
  });
});

// ---------- construir.mjs: /DAppVersion ----------

describe("construir.mjs: AppVersion para ISCC", () => {
  async function construir() {
    const mod = await import(pathToFileURL(CONSTRUIR).href);
    for (const f of ["versionApp", "argumentosIscc"]) assert.equal(typeof mod[f], "function", `construir.mjs no exporta ${f}()`);
    return mod;
  }

  test("versionApp lee la versión de server/package.json", async () => {
    const { versionApp } = await construir();
    assert.equal(versionApp('{"name":"x","version":"0.1.0"}'), "0.1.0");
    assert.equal(versionApp(readFileSync(join(RAIZ, "server", "package.json"), "utf8")), JSON.parse(readFileSync(join(RAIZ, "server", "package.json"), "utf8")).version);
  });

  test("versionApp rechaza versiones que no son x.y.z (nada raro llega a la línea de ISCC)", async () => {
    const { versionApp } = await construir();
    for (const mala of ['{"version":"1.0"}', '{"version":"1.0.0 /Dx=y"}', '{"version":"1.0.0\\""}', '{"version":1}', "{}", '{"version":"1.0.0-beta"}']) {
      assert.throws(() => versionApp(mala), undefined, mala);
    }
  });

  test("argumentosIscc: /DAppVersion=<versión> antes del .iss, sin shell", async () => {
    const { argumentosIscc } = await construir();
    assert.deepEqual(argumentosIscc("Z:\\repo\\installer\\MiniDeck.iss", "0.1.0"), ["/DAppVersion=0.1.0", "Z:\\repo\\installer\\MiniDeck.iss"]);
    assert.throws(() => argumentosIscc("Z:\\x.iss", "1.0.0 /Dotra=1"));
  });
});

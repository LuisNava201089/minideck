// Pruebas de la sesión I7b (docs/plan-instalador.md): el job "instalar" de
// .github/workflows/instalador.yml, installer/ci/prueba-instalacion.ps1 e
// INNO_VERSION de installer/versiones.mjs.
//
//   node --test installer/test/
//
// Son pruebas de LECTURA del texto: NUNCA ejecutan prueba-instalacion.ps1 (si
// la guarda tuviera un error, instalaría de verdad en este equipo), ni el
// instalador, ni el desinstalador, ni ISCC. Nada de esto lanza procesos.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const RAIZ = resolve(import.meta.dirname, "..", "..");
const WORKFLOW = join(RAIZ, ".github", "workflows", "instalador.yml");
const SCRIPT = join(RAIZ, "installer", "ci", "prueba-instalacion.ps1");
const ISS = join(RAIZ, "installer", "MiniDeck.iss");
const README = join(RAIZ, "installer", "README.md");

const versiones = await import(pathToFileURL(join(RAIZ, "installer", "versiones.mjs")).href);

// ---------- Lectores ----------

function leer(ruta, nombre) {
  assert.ok(existsSync(ruta), `falta ${nombre}`);
  return readFileSync(ruta, "utf8").replace(/^﻿/, "");
}

const leerWorkflow = () => leer(WORKFLOW, ".github/workflows/instalador.yml");
const leerScript = () => leer(SCRIPT, "installer/ci/prueba-instalacion.ps1");

/** El bloque de un job (desde "  <nombre>:" hasta el próximo job o el fin del archivo). */
function bloqueJob(yml, nombre) {
  const lineas = yml.split(/\r?\n/);
  const inicio = lineas.findIndex((l) => l === `  ${nombre}:`);
  assert.ok(inicio >= 0, `el workflow no tiene el job "${nombre}"`);
  let fin = inicio + 1;
  while (fin < lineas.length && (lineas[fin].trim() === "" || /^ {4}/.test(lineas[fin]) || /^\s*#/.test(lineas[fin]))) fin++;
  return lineas.slice(inicio, fin).join("\n");
}

/** Los nombres de los jobs del workflow. */
function jobs(yml) {
  const lineas = yml.split(/\r?\n/);
  const i = lineas.indexOf("jobs:");
  assert.ok(i >= 0, "el workflow no tiene jobs:");
  return lineas.slice(i + 1).flatMap((l) => {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
    return m ? [m[1]] : [];
  });
}

/** Una variable de entorno del bloque `env:` del job (valor sin comillas). */
function envJob(bloque, clave) {
  const m = new RegExp(`^ {6}${clave}:\\s*"?([^"\\n]*?)"?\\s*$`, "m").exec(bloque);
  assert.ok(m, `el job no define ${clave} en env:`);
  return m[1];
}

/**
 * El script sin comentarios: quita los bloques <# ... #> y lo que sigue a "#"
 * en líneas que empiezan con "#". Devuelve las líneas (con su número) que
 * quedan con algo.
 */
function lineasEjecutables(ps) {
  const sinBloques = ps.replace(/<#[\s\S]*?#>/g, (b) => b.replace(/[^\n]/g, ""));
  return sinBloques
    .split(/\r?\n/)
    .map((texto, i) => ({ n: i + 1, texto: texto.trim() }))
    .filter((l) => l.texto !== "" && !l.texto.startsWith("#"));
}

/** El texto del bloque { ... } que empieza en la línea `desde` (cuenta llaves, fuera de cadenas simples). */
function bloqueLlaves(lineas, desde) {
  let nivel = 0;
  let empezo = false;
  const out = [];
  for (let i = desde; i < lineas.length; i++) {
    out.push(lineas[i].texto);
    for (const c of lineas[i].texto.replace(/'[^']*'/g, "''")) {
      if (c === "{") {
        nivel++;
        empezo = true;
      } else if (c === "}") nivel--;
    }
    if (empezo && nivel === 0) return out.join("\n");
  }
  assert.fail("bloque sin cerrar");
}

/** Lo que nunca puede pasar antes de la guarda: tocar el sistema o mirar las carpetas del usuario. */
const PELIGROSO = /netsh|New-Item|Set-Content|Add-Content|Out-File|Start-Process|Remove-Item|Set-ItemProperty|New-ItemProperty|WriteAll|APPDATA|ApplicationData|MiniDeck-Setup|unins000|Invoke-|&\s/i;

// ---------- versiones.mjs ----------

describe("versiones.mjs: Inno Setup fijado para el CI", () => {
  test("INNO_VERSION es una versión exacta 7.x.y, 7.1.1 o posterior", () => {
    assert.equal(typeof versiones.INNO_VERSION, "string", "falta INNO_VERSION");
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(versiones.INNO_VERSION);
    assert.ok(m, `INNO_VERSION no es x.y.z: ${versiones.INNO_VERSION}`);
    const [a, b, c] = m.slice(1).map(Number);
    assert.equal(a, versiones.INNO_MAJOR, "INNO_VERSION tiene que ser de la versión mayor INNO_MAJOR");
    assert.ok(b > 1 || (b === 1 && c >= 1), "INNO_VERSION tiene que ser 7.1.1 o posterior");
  });

  test("el instalador oficial: URL https de la release de jrsoftware/issrc de esa versión y SHA256 constante", () => {
    assert.equal(typeof versiones.INNO_SETUP_URL, "string", "falta INNO_SETUP_URL");
    const v = versiones.INNO_VERSION;
    const etiqueta = `is-${v.replaceAll(".", "_")}`;
    assert.equal(
      versiones.INNO_SETUP_URL,
      `https://github.com/jrsoftware/issrc/releases/download/${etiqueta}/innosetup-${v}-x64.exe`,
    );
    assert.match(String(versiones.INNO_SETUP_SHA256), /^[0-9a-f]{64}$/, "INNO_SETUP_SHA256: 64 hex en minúsculas");
  });
});

// ---------- El workflow ----------

describe('instalador.yml: job "instalar"', () => {
  test('existe el job "instalar" en windows-latest, con contents: read y sin continue-on-error', () => {
    const yml = leerWorkflow();
    assert.ok(jobs(yml).includes("instalar"), 'falta el job "instalar"');
    const job = bloqueJob(yml, "instalar");
    assert.match(job, /^ {4}runs-on: windows-latest\s*$/m);
    assert.match(job, /^ {4}permissions:\s*\n {6}contents: read\s*$/m, "el job tiene que declarar permissions: contents: read");
    assert.doesNotMatch(job, /continue-on-error/, "un paso del job no puede fallar en silencio");
    assert.match(job, /^ {4}timeout-minutes: \d+\s*$/m, "el job necesita un timeout");
  });

  test("regresión: ningún permiso de escritura en todo el workflow (también en el job nuevo)", () => {
    const yml = leerWorkflow();
    assert.doesNotMatch(yml, /:\s*write\b/, "ningún permiso write");
    assert.doesNotMatch(yml, /write-all|read-all/);
    // Los únicos permisos que aparecen son contents: read.
    for (const m of yml.matchAll(/^\s*permissions:\s*\n((?:\s{2,}\S.*\n)+)/gm)) {
      for (const linea of m[1].split("\n").filter((l) => l.trim() !== "")) {
        if (/^\s+[a-z-]+:\s*\S/.test(linea) && !/^\s+(runs-on|timeout-minutes|name|env|steps|needs|if|defaults|strategy):/.test(linea)) {
          if (/^\s+(contents|actions|checks|deployments|id-token|issues|packages|pages|pull-requests|statuses|security-events|attestations|discussions):/.test(linea)) {
            assert.match(linea, /^\s+contents: read\s*$/, `permiso no permitido: ${linea.trim()}`);
          }
        }
      }
    }
  });

  test("regresión: ningún upload-artifact ni paso que publique o guarde archivos fuera del runner (también en el job nuevo)", () => {
    const yml = leerWorkflow();
    for (const prohibido of [
      /upload-artifact/i,
      /upload-pages-artifact/i,
      /actions\/cache/i,
      /gh\s+release/i,
      /gh\s+gist/i,
      /softprops/i,
      /action-gh-release/i,
      /--upload-file|curl[^\n]*\s-T\s/i,
      /-Method\s+(Put|Post)/i,
      /git\s+push/i,
      /GITHUB_TOKEN|secrets\./,
    ]) {
      assert.doesNotMatch(yml, prohibido, `el workflow no puede tener ${prohibido}`);
    }
  });

  test("la versión, la URL y el SHA256 de Inno del job son los de versiones.mjs", () => {
    const job = bloqueJob(leerWorkflow(), "instalar");
    assert.equal(envJob(job, "INNO_VERSION"), versiones.INNO_VERSION);
    assert.equal(envJob(job, "INNO_SETUP_URL"), versiones.INNO_SETUP_URL);
    assert.equal(envJob(job, "INNO_SETUP_SHA256"), versiones.INNO_SETUP_SHA256);
  });

  test("instala Inno verificando el SHA256 y exige que ISCC diga Inno Setup 7 en /? y la versión exacta en --version", () => {
    const job = bloqueJob(leerWorkflow(), "instalar");
    assert.match(job, /Get-FileHash[^\n]*SHA256/i, "el paso de Inno tiene que calcular el SHA256 de la descarga");
    assert.match(job, /\$env:INNO_SETUP_SHA256/, "y compararlo con INNO_SETUP_SHA256");
    assert.match(job, /'\/\?'/, "corre ISCC /?");
    assert.match(job, /Inno Setup 7/, "y exige que diga Inno Setup 7");
    assert.match(job, /'--version'/, "corre ISCC --version");
    assert.match(job, /-cne\s+\$env:INNO_VERSION/, "y exige la versión exacta (comparación estricta)");
    assert.match(job, /\/VERYSILENT/, "Inno se instala en silencio");
    assert.match(job, /ISCC=[^\n]*GITHUB_ENV|GITHUB_ENV[^\n]*ISCC=/, "el build usa ese ISCC (variable ISCC)");
    assert.doesNotMatch(job, /choco\s+install\s+innosetup(?![^\n]*--version)/i, "nunca la última de choco");
    assert.doesNotMatch(job, /winget\s+install(?![^\n]*--version)/i, "nunca la última de winget");
  });

  test("los pasos en orden: checkout, node 26.14.0, Inno, construir.mjs completo y el script con pwsh -File", () => {
    const job = bloqueJob(leerWorkflow(), "instalar");
    const pos = (re, que) => {
      const m = re.exec(job);
      assert.ok(m, `falta: ${que}`);
      return m.index;
    };
    const checkout = pos(/uses: actions\/checkout@/, "checkout");
    const node = pos(/uses: actions\/setup-node@/, "setup-node");
    assert.match(job, /node-version: 26\.14\.0\s*$/m);
    const inno = pos(/\$env:INNO_SETUP_URL/, "descarga de Inno");
    const build = pos(/run: node installer\/construir\.mjs\s*$/m, "node installer/construir.mjs (sin --sin-iscc)");
    const script = pos(/run: pwsh -File installer\/ci\/prueba-instalacion\.ps1\s*$/m, "pwsh -File installer/ci/prueba-instalacion.ps1");
    assert.ok(checkout < node && node < inno && inno < build && build < script, "orden de los pasos");
    assert.doesNotMatch(job, /construir\.mjs --sin-iscc/, "el job instalar construye completo, con ISCC");
  });
});

// ---------- El script ----------

describe("prueba-instalacion.ps1: la guarda", () => {
  test("la primera instrucción ejecutable es la guarda de GITHUB_ACTIONS y RUNNER_OS (comparación estricta)", () => {
    const lineas = lineasEjecutables(leerScript());
    assert.ok(lineas.length > 0, "el script está vacío");
    assert.match(
      lineas[0].texto,
      /^if\s*\(\s*\$env:GITHUB_ACTIONS\s+-cne\s+'true'\s+-or\s+\$env:RUNNER_OS\s+-cne\s+'Windows'\s*\)\s*\{$/,
      `la primera instrucción ejecutable tiene que ser la guarda; es: ${lineas[0].texto}`,
    );
  });

  test('la guarda sale con 1 sin tocar nada y dice "solo corre en el runner de CI"', () => {
    const lineas = lineasEjecutables(leerScript());
    const guarda = bloqueLlaves(lineas, 0);
    assert.match(guarda, /\n\s*exit 1\s*\n\s*\}$/, "la guarda termina con exit 1");
    assert.match(guarda, /solo corre en el runner de CI/);
    assert.doesNotMatch(guarda.split("\n").slice(1).join("\n"), PELIGROSO, "la guarda no toca nada");
    // exit 1 directo en el bloque, no dentro de otro if.
    assert.equal((guarda.match(/\{/g) ?? []).length, 1, "la guarda no tiene bloques anidados");
  });

  test("nada peligroso antes de la guarda (sin param() con valores por defecto, ni using, ni nada)", () => {
    const ps = leerScript();
    const lineas = lineasEjecutables(ps);
    const primera = lineas[0].n;
    const antes = ps.split(/\r?\n/).slice(0, primera - 1).join("\n");
    // Lo de antes son solo comentarios: ni siquiera #Requires que cargue módulos.
    assert.doesNotMatch(antes.replace(/<#[\s\S]*?#>/g, ""), /^\s*#requires\s+-modules/im);
    assert.doesNotMatch(lineas[0].texto, PELIGROSO);
  });

  test("segunda guarda: se niega si ya hay datos de MiniDeck, programa instalado o valor Run (no es un runner limpio), antes de crear nada", () => {
    const lineas = lineasEjecutables(leerScript());
    const texto = lineas.map((l) => l.texto).join("\n");
    const limpio = /if\s*\(\s*\(Test-Path -LiteralPath \$Datos\)\s+-or\s+\(Test-Path -LiteralPath \$Programa\)\s+-or\s+\$null\s+-ne\s+\(Get-ValorRun\)\s*\)\s*\{\s*\n[^\n]*no es un runner limpio[^\n]*\n\s*exit 1\s*\n\s*\}/;
    const m = limpio.exec(texto);
    assert.ok(m, "falta la guarda de runner limpio (datos, programa o valor Run ya presentes = exit 1)");
    const primeraAccion = texto.search(/netsh[^\n]*add rule|New-Item|WriteAllBytes|Start-Process/);
    assert.ok(primeraAccion > 0, "el script crea algo");
    assert.ok(m.index < primeraAccion, "la guarda de runner limpio va antes de crear cualquier cosa");
  });
});

describe("prueba-instalacion.ps1: instalar, actualizar y desinstalar", () => {
  test('instala con /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /TASKS="desktopicon,inicio,firewall" /LOG', () => {
    const ps = leerScript();
    assert.match(ps, /'\/VERYSILENT \/SUPPRESSMSGBOXES \/NORESTART \/TASKS="desktopicon,inicio,firewall" \/LOG="' \+ \$Log \+ '"'/);
    assert.match(ps, /installer\\Output\\MiniDeck-Setup\.exe/);
  });

  test("solo ejecuta el instalador y el desinstalador (ni la bandeja ni node), y sin red", () => {
    const lineas = lineasEjecutables(leerScript());
    for (const l of lineas.filter((x) => /Start-Process/.test(x.texto))) {
      assert.match(l.texto, /Start-Process -FilePath \$(Exe)\b/, `Start-Process solo con el exe recibido: ${l.texto}`);
    }
    const llamadas = lineas.filter((x) => /Invoke-Proceso\s+-Exe\s/.test(x.texto)).map((x) => x.texto);
    assert.ok(llamadas.length >= 2, "instala y desinstala con Invoke-Proceso");
    for (const l of llamadas) assert.match(l, /-Exe \$(Instalador|Desinstalador)\b/, `solo instalador o desinstalador: ${l}`);
    const texto = lineas.map((l) => l.texto).join("\n");
    // Por línea: un "node.exe" al final de una línea no es una llamada.
    assert.doesNotMatch(texto, /MiniDeck\.exe'?[ \t]*--|node\.exe'?[ \t]+[^ \t\n)]|&[ \t]*\$?\(?Join-Path[^\n]*(MiniDeck|node)\.exe/i, "nunca corre MiniDeck.exe ni node.exe");
    assert.doesNotMatch(texto, /&[ \t]*\$(ExeInstalado|NodeInstalado)\b|Start-Process[^\n]*\$(ExeInstalado|NodeInstalado)\b/, "nunca corre el MiniDeck.exe ni el node.exe instalados");
    assert.doesNotMatch(texto, /Invoke-WebRequest|Invoke-RestMethod|Test-NetConnection|Net\.WebClient|TcpClient|HttpClient|curl/i, "sin pedidos de red");
  });

  test("desinstala con unins000.exe /VERYSILENT /SUPPRESSMSGBOXES y espera hasta 60 s a que la carpeta desaparezca", () => {
    const ps = leerScript();
    assert.match(ps, /Join-Path \$Programa 'unins000\.exe'/);
    assert.match(ps, /'\/VERYSILENT \/SUPPRESSMSGBOXES/);
    assert.match(ps, /\$EsperaDesinstalarSegundos = 60\b/);
    assert.match(ps, /while[^\n]*Test-Path -LiteralPath \$Programa[^\n]*\$EsperaDesinstalarSegundos|\$EsperaDesinstalarSegundos[^\n]*\n[^\n]*Test-Path -LiteralPath \$Programa/);
  });

  test("si falla a mitad, igual intenta desinstalar al final (finally)", () => {
    const texto = lineasEjecutables(leerScript()).map((l) => l.texto).join("\n");
    const m = /\}\s*\n?finally\s*\{([\s\S]*)$/.exec(texto);
    assert.ok(m, "falta el finally");
    assert.match(m[1], /Invoke-Desinstalar/, "el finally desinstala si quedó instalado");
  });

  test("las dos reglas del punto 4 y la vieja, con nombres exactos y una sola regla por nombre", () => {
    const ps = leerScript();
    assert.match(ps, /'MiniDeck iPad'/);
    assert.match(ps, /'MiniDeck bloqueo red publica'/);
    assert.match(ps, /add rule 'name=MiniDeck' 'dir=in' 'action=allow' 'protocol=TCP' 'localport=47800'/);
    assert.match(ps, /Rule Name:/);
    assert.match(ps, /-cne \$Nombre/, "el nombre de la regla se compara estricto");
    assert.match(ps, /\.Count -ne 1/, "exactamente una regla con ese nombre");
    for (const campo of ["Enabled", "Direction", "Profiles", "RemoteIP", "Protocol", "LocalPort", "Program", "Action"]) {
      assert.match(ps, new RegExp(`'${campo}'`), `compara el campo ${campo}`);
    }
    assert.match(ps, /No rules match the specified criteria/, "la regla ausente se reconoce por el mensaje de netsh, no por cualquier error");
  });

  test("datos intactos: compara SHA256 (Get-FileHash), nunca fechas", () => {
    const ps = leerScript();
    assert.match(ps, /Get-FileHash -Algorithm SHA256/);
    assert.doesNotMatch(ps, /LastWriteTime|CreationTime|LastAccessTime/);
    assert.match(ps, /config\.local\.json/);
    assert.match(ps, /buttons\.local\.json/);
    assert.match(ps, /iconos/);
  });

  test("el AppId del script es el de MiniDeck.iss (entrada de Aplicaciones)", () => {
    const iss = leer(ISS, "installer/MiniDeck.iss");
    const appId = /^AppId=\{\{([0-9A-F-]{36})\}\s*$/m.exec(iss)?.[1];
    assert.ok(appId, "AppId del .iss");
    assert.match(leerScript(), new RegExp(`'\\{${appId}\\}_is1'`));
  });
});

describe("prueba-instalacion.ps1: PASA o FALLA por chequeo", () => {
  test('cada chequeo imprime "PASA <chequeo>" o "FALLA <chequeo>: <motivo>"', () => {
    const ps = leerScript();
    assert.match(ps, /"PASA \$Nombre"/);
    assert.match(ps, /"FALLA \$\{Nombre\}: \$motivo"/);
  });

  test("un chequeo esperado que no corrió es FALLA (lista $ChequeosEsperados) y cualquier FALLA sale con 1", () => {
    const texto = lineasEjecutables(leerScript()).map((l) => l.texto).join("\n");
    assert.match(texto, /\$ChequeosEsperados/);
    assert.match(texto, /no corri[óo]/);
    assert.match(texto, /if \(\$script:Fallas -gt 0\) \{\s*\n[^\n]*\n?\s*exit 1/);
    // La última instrucción es la salida.
    assert.match(texto, /exit 0\s*$/);
  });

  test("revisión adversarial: sin Write-Host (saltaría la regla de 'cualquier salida es FALLA')", () => {
    const texto = lineasEjecutables(leerScript()).map((l) => l.texto).join("\n");
    assert.doesNotMatch(texto, /Write-Host|Write-Information|\[Console\]::(Out\.)?Write/);
  });

  test("revisión adversarial: solo tres exit (las dos guardas y el final): ningún chequeo corta el resumen", () => {
    const lineas = lineasEjecutables(leerScript());
    const exits = lineas.filter((l) => /\bexit\b/.test(l.texto));
    assert.deepEqual(
      exits.map((l) => l.texto),
      ["exit 1", "exit 1", "exit 1", "exit 0"],
      "dos guardas, la salida con FALLA y la salida sin FALLA",
    );
    const ultimas = lineas.slice(-6).map((l) => l.texto).join("\n");
    assert.match(ultimas, /if \(\$script:Fallas -gt 0\) \{[\s\S]*exit 1\s*\n\}\s*\nexit 0$/, "las dos últimas salidas son las del resumen");
  });

  test("revisión adversarial: un proceso que no termina se cierra por su PID, nunca por nombre", () => {
    const texto = lineasEjecutables(leerScript()).map((l) => l.texto).join("\n");
    assert.doesNotMatch(texto, /taskkill|Stop-Process\s+-Name|Get-Process/i);
    for (const m of texto.matchAll(/Stop-Process[^\n]*/g)) assert.match(m[0], /Stop-Process -Id \$p\.Id\b/);
    assert.match(texto, /\$p\.WaitForExit\(\$Segundos \* 1000\)/, "espera con plazo");
  });

  test("revisión adversarial: los logs se vuelcan solo con alguna FALLA y si el chequeo del token pasó, sin comandos '::' adentro", () => {
    const texto = lineasEjecutables(leerScript()).map((l) => l.texto).join("\n");
    const volcado = texto.indexOf("::group::");
    const chequeo = texto.indexOf("Test-Chequeo 'logs de Inno sin el token'");
    assert.ok(chequeo > 0 && volcado > chequeo, "el volcado va después del chequeo del token");
    assert.match(texto, /if \(\$script:Fallas -gt 0 -and \$script:Resultados\.Contains\('logs de Inno sin el token'\) -and \$script:Resultados\['logs de Inno sin el token'\]\) \{/);
    assert.match(texto, /::stop-commands::\$marca/);
  });

  test("un chequeo pasa solo si su bloque no devuelve nada: cualquier salida o excepción es FALLA", () => {
    const ps = leerScript();
    assert.match(ps, /\$salida = @\(& \$Prueba\)/);
    assert.match(ps, /if \(\$salida\.Count -eq 0\)/);
    assert.match(ps, /catch \{[^}]*excepci[óo]n/);
  });
});

describe("prueba-instalacion.ps1: el token ficticio nunca sale", () => {
  test("el token se genera con RandomNumberGenerator en el job", () => {
    const ps = leerScript();
    // PowerShell no pasa un byte[] a Fill(Span<byte>): GetBytes(byte[]) del generador criptográfico.
    assert.match(ps, /\[System\.Security\.Cryptography\.RandomNumberGenerator\]::Create\(\)\.GetBytes\(\$bytesToken\)/);
    assert.match(ps, /\$script:TokenFicticio = \[Convert\]::ToHexString\(\$bytesToken\)\.ToLowerInvariant\(\)/);
    assert.match(ps, /\$bytesToken = \[byte\[\]\]::new\(32\)/, "32 bytes aleatorios, como el token real");
  });

  test("ninguna línea que escribe a la salida, a un archivo o al entorno usa la variable del token", () => {
    const lineas = lineasEjecutables(leerScript());
    const conToken = lineas.filter((l) => /TokenFicticio/.test(l.texto));
    assert.ok(conToken.length > 0, "el script usa $TokenFicticio");
    for (const l of conToken) {
      assert.doesNotMatch(
        l.texto,
        /Write-|Out-|echo|\[Console\]|Add-Content|Set-Content|\$env:|GITHUB_ENV|GITHUB_OUTPUT|GITHUB_STEP_SUMMARY|add-mask/i,
        `línea ${l.n}: el token no puede ir a la salida, a un archivo de texto ni al entorno`,
      );
      // Ni dentro de una cadena con comillas dobles (se expandiría). Las de
      // comillas simples son literales: se quitan antes de mirar.
      assert.doesNotMatch(
        l.texto.replace(/'[^']*'/g, "''"),
        /"[^"]*\$(script:)?TokenFicticio/i,
        `línea ${l.n}: el token no puede ir en una cadena con comillas dobles`,
      );
      // Nunca suelta (una expresión sola se imprime).
      assert.doesNotMatch(l.texto, /^\$(script:)?TokenFicticio\s*$/, `línea ${l.n}: el token suelto se imprimiría`);
    }
    // Usos permitidos: generarlo, armar los bytes de config.local.json y buscarlo en los logs.
    for (const l of conToken) {
      assert.match(
        l.texto,
        /^\$script:TokenFicticio = \[Convert\]::ToHexString\(|GetBytes\('\{"port":47800,"token":"' \+ \$script:TokenFicticio \+ '"\}'\)|\.Contains\(\$script:TokenFicticio\)/,
        `línea ${l.n}: uso del token no permitido: ${l.texto}`,
      );
    }
  });

  test("sin trazas que impriman el script ni transcripciones", () => {
    const ps = leerScript();
    assert.doesNotMatch(ps, /Set-PSDebug|Start-Transcript|\$VerbosePreference|\$DebugPreference|-Verbose\b|-Debug\b/);
  });

  test("los logs de Inno se vuelcan solo si no contienen el token, y eso es un chequeo", () => {
    const ps = leerScript();
    assert.match(ps, /logs de Inno sin el token/);
  });
});

describe("installer/README.md: el job instalar", () => {
  test('explica qué prueba el job "instalar" y que el script solo corre en CI', () => {
    const readme = leer(README, "installer/README.md");
    assert.match(readme, /job "instalar"/);
    assert.match(readme, /prueba-instalacion\.ps1/);
    assert.match(readme, /solo corre en el runner de CI/);
  });
});

// Compila la bandeja MiniDeck.exe con el csc.exe del .NET Framework 4.x que
// trae Windows (C# 5), sin dependencias:
//
//   node installer/bandeja/compilar.mjs <MiniDeck.ico> <salida\MiniDeck.exe>
//
// Argumentos fijos y sin shell. Compila a una carpeta temporal junto a la
// salida y solo al final la renombra encima: si csc falla, no queda un exe a
// medias (y uno anterior sigue intacto). Ver docs/plan-instalador.md (I5).
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, win32 } from "node:path";

export const CS_BANDEJA = resolve(import.meta.dirname, "MiniDeck.cs");

/** C:\Windows (o la carpeta de SystemRoot/WINDIR si es una ruta de unidad). */
function windir(env) {
  for (const valor of [env.SystemRoot, env.WINDIR]) {
    if (typeof valor === "string" && /^[A-Za-z]:\\/.test(valor)) return valor;
    if (typeof valor === "string" && isAbsolute(valor)) return valor;
  }
  return "C:\\Windows";
}

/** El csc del .NET Framework 4.x de 64 bits. */
export function rutaCsc(env = process.env) {
  return win32.join(windir(env), "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
}

const ejecutar = (command, args, options) => spawnSync(command, args, options);

function lineas(texto) {
  return String(texto ?? "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l !== "");
}

/**
 * Compila `cs` a `out` con el ícono `ico`.
 * Devuelve { ok: true, salida, advertencias } o { ok: false, motivo, salida }.
 */
export function compilar({ cs = CS_BANDEJA, ico, out, env = process.env, run = ejecutar } = {}) {
  for (const [nombre, ruta] of [
    ["el .cs", cs],
    ["el .ico", ico],
    ["la salida", out],
  ]) {
    if (typeof ruta !== "string" || !isAbsolute(ruta)) {
      return { ok: false, motivo: `Falta la ruta absoluta de ${nombre}.`, salida: "" };
    }
  }
  if (!existsSync(cs)) return { ok: false, motivo: `No existe el código de la bandeja: ${cs}`, salida: "" };
  if (!existsSync(ico)) return { ok: false, motivo: `No existe el ícono (.ico): ${ico}`, salida: "" };
  const csc = rutaCsc(env);
  if (!existsSync(csc)) {
    return {
      ok: false,
      motivo:
        "No se encontró el compilador de C# de Windows (csc.exe del .NET Framework 4.x). " +
        'Actívalo en "Características de Windows" (.NET Framework 4.8).',
      salida: "",
    };
  }
  const carpeta = dirname(out);
  if (!existsSync(carpeta)) return { ok: false, motivo: `No existe la carpeta de salida: ${carpeta}`, salida: "" };
  // Mismo nombre de archivo (el ensamblado se llama como el exe) en una carpeta temporal del mismo disco.
  const temporal = mkdtempSync(join(carpeta, ".compilando-"));
  const tmpExe = join(temporal, basename(out));
  try {
    const args = [
      "/nologo",
      "/target:winexe",
      "/optimize+",
      `/win32icon:${ico}`,
      "/r:System.Windows.Forms.dll",
      "/r:System.Drawing.dll",
      `/out:${tmpExe}`,
      cs,
    ];
    const r = run(csc, args, { encoding: "utf8", windowsHide: true, shell: false });
    const salida = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    if (r.error) {
      const codigo = typeof r.error.code === "string" ? r.error.code : "error";
      return {
        ok: false,
        motivo: `No se pudo ejecutar csc.exe (${codigo}). Puede que un antivirus lo esté bloqueando.`,
        salida,
      };
    }
    if (r.status !== 0) {
      const errores = lineas(salida).filter((l) => /\berror\b/i.test(l));
      return {
        ok: false,
        motivo: `csc.exe terminó con código ${r.status ?? "desconocido"}.${errores.length ? "\n" + errores.join("\n") : ""}`,
        salida,
      };
    }
    if (!existsSync(tmpExe)) {
      return {
        ok: false,
        motivo: "csc.exe terminó pero el exe no aparece: puede que un antivirus lo haya bloqueado o borrado.",
        salida,
      };
    }
    renameSync(tmpExe, out);
    return { ok: true, salida, advertencias: lineas(salida).filter((l) => /\bwarning\b/i.test(l)) };
  } finally {
    rmSync(temporal, { recursive: true, force: true });
  }
}

export function main(args, { error = console.error, log = console.log } = {}) {
  if (args.length !== 2 || args.some((a) => a.startsWith("-"))) {
    error("Uso: node installer/bandeja/compilar.mjs <MiniDeck.ico> <salida\\MiniDeck.exe>");
    return 2;
  }
  const r = compilar({ ico: resolve(args[0]), out: resolve(args[1]) });
  if (!r.ok) {
    error(`compilar: ${r.motivo}`);
    return 1;
  }
  for (const a of r.advertencias) error(a);
  log(`${resolve(args[1])}: compilado${r.advertencias.length ? ` con ${r.advertencias.length} advertencias` : ""}`);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

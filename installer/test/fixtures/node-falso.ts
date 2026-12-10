// node falso para las pruebas de la bandeja (installer/test/bandeja.test.mjs).
//
// La prueba lo copia como app\src\index.ts de una instalación de prueba en una
// carpeta temporal; MiniDeck.exe lo lanza igual que al servidor de verdad:
//   runtime\node.exe "<app>\src\index.ts" --bandeja --data-dir "<datos>"
//
// Qué hace lo decide la prueba con variables de entorno (la bandeja no las
// lee: solo las hereda node):
//   MINIDECK_FALSO_RAIZ  carpeta temporal de la prueba. Si <datos> no está
//                        dentro, sale con 0 sin escribir nada (así nunca toca
//                        una carpeta de datos de verdad).
//   MINIDECK_FALSO_URL   contenido exacto de panel-url.local.json (si falta,
//                        no lo escribe).
//   MINIDECK_FALSO       modo:
//     esperar          espera el cierre de stdin y sale con 0 (por defecto)
//     sale1-al-cerrar  espera el cierre de stdin y sale con 1
//     caida            sale con 1 al tiro
//     otro             sale con 4 al tiro (ya hay otro MiniDeck)
//     sordo            ignora stdin y no sale nunca
//     hijos            lanza un hijo atado y uno suelto (detached), anota sus
//                      PID, espera el cierre de stdin y sale con 0
//
// Anota lo que pasa en <datos>\falso.txt, una cosa por línea:
//   inicio <pid> | args <json> | cwd <carpeta> | atado <pid> | suelto <pid> | stdin-cerrado
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { isAbsolute, join, relative, resolve } from "node:path";

const args = process.argv.slice(2);
const raiz = process.env.MINIDECK_FALSO_RAIZ ?? "";
const datos = args.length === 3 && args[1] === "--data-dir" ? args[2] : "";

function dentroDeLaRaiz(carpeta: string): boolean {
  if (raiz === "" || !isAbsolute(raiz) || !isAbsolute(carpeta)) return false;
  const rel = relative(resolve(raiz), resolve(carpeta));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

if (!dentroDeLaRaiz(datos)) process.exit(0);

mkdirSync(datos, { recursive: true });
const urlFile = join(datos, "panel-url.local.json");
const anotar = (linea: string): void => appendFileSync(join(datos, "falso.txt"), linea + "\n");

anotar(`inicio ${process.pid}`);
anotar(`args ${JSON.stringify(args)}`);
anotar(`cwd ${process.cwd()}`);

process.on("exit", () => {
  rmSync(urlFile, { force: true });
});

const url = process.env.MINIDECK_FALSO_URL;
if (url !== undefined && url !== "") writeFileSync(urlFile, url);

const modo = process.env.MINIDECK_FALSO ?? "esperar";

function alCerrarStdin(codigo: number): void {
  let hecho = false;
  const fin = (): void => {
    if (hecho) return;
    hecho = true;
    anotar("stdin-cerrado");
    process.exit(codigo);
  };
  process.stdin.on("end", fin);
  process.stdin.on("close", fin);
  process.stdin.on("error", fin);
  process.stdin.resume();
}

const quieto = ["-e", "setInterval(function () {}, 1000)"];

switch (modo) {
  case "caida":
    process.exit(1);
    break;
  case "otro":
    process.exit(4);
    break;
  case "sordo":
    setInterval(() => {}, 1000);
    break;
  case "sale1-al-cerrar":
    alCerrarStdin(1);
    break;
  case "hijos": {
    const atado = spawn(process.execPath, quieto, { stdio: "ignore" });
    const suelto = spawn(process.execPath, quieto, { stdio: "ignore", detached: true });
    suelto.unref();
    anotar(`atado ${atado.pid}`);
    anotar(`suelto ${suelto.pid}`);
    alCerrarStdin(0);
    break;
  }
  default:
    alCerrarStdin(0);
}

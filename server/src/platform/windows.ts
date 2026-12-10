import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { userInfo } from "node:os";
import { basename, win32 } from "node:path";
import { assertOnlyMiniDeckFiles } from "../data-files.ts";
import type { EntryKind } from "../data-files.ts";
import { foldCase, sameOrInside, windowsDataDir } from "./data-dir.ts";
import type { Env } from "./data-dir.ts";
import type { Platform } from "./index.ts";
import { defaultSpawnPicker, runPicker } from "./pick-file.ts";
import type { SpawnPicker } from "./pick-file.ts";
import { createRobotKeyboard } from "./robot.ts";
import type { RobotLoader } from "./robot.ts";
import { createWindowsImageTools } from "./windows-icon.ts";
import type { SpawnIcon } from "./windows-icon.ts";
import { createGpuSource } from "./gpu.ts";
import { createWindowsAutostart, defaultRunOutput } from "./windows-autostart.ts";
import type { OutputResult } from "./windows-autostart.ts";
import { createFsDisks, windowsDriveRoots } from "./metrics.ts";
import { createWindowsMic } from "./windows-mic.ts";
import { createWindowsNet } from "./windows-net.ts";
import { nodeProcessStart } from "./windows-process.ts";
import { createWindowsScreen } from "./windows-screen.ts";

export interface RunResult {
  status: number | null;
  error?: Error;
}

/** Ejecuta un programa y espera a que termine. Siempre con array de argumentos. */
export type RunSync = (command: string, args: string[]) => RunResult;

export interface WindowsDeps {
  loadRobot?: RobotLoader;
  runSync?: RunSync;
  /** Lanza el diálogo de "Examinar…". Solo las pruebas lo cambian. */
  spawnPicker?: SpawnPicker;
  /** Lanza la extracción de íconos (PowerShell). Solo las pruebas lo cambian. */
  spawnIcon?: SpawnIcon;
  /** Cuenta que conserva el acceso, como "EQUIPO\\usuario". */
  account?: string;
  /** Variables de entorno para la carpeta de datos (APPDATA). Solo las pruebas las cambian. */
  env?: Env;
  /** Como runSync, pero devuelve la salida (tasklist, hora de inicio de un PID). Solo las pruebas lo cambian. */
  runOutput?: (command: string, args: string[]) => OutputResult;
}

const defaultRunSync: RunSync = (command, args) =>
  spawnSync(command, args, { shell: false, windowsHide: true, stdio: "ignore", timeout: 10_000 });

/** Entradas de `dir` sin seguir enlaces ni junctions (lstat de cada una). */
function listEntries(dir: string): { name: string; kind: EntryKind }[] {
  try {
    return readdirSync(dir).map((name) => {
      const stat = lstatSync(win32.join(dir, name));
      const kind: EntryKind = stat.isSymbolicLink() ? "other" : stat.isDirectory() ? "dir" : stat.isFile() ? "file" : "other";
      return { name, kind };
    });
  } catch {
    // Sin la ruta: el mensaje de node la trae completa.
    throw new Error("No se pudo leer la carpeta de datos.");
  }
}

function currentAccount(): string {
  const user = userInfo().username;
  const domain = process.env.USERDOMAIN;
  return domain ? `${domain}\\${user}` : user;
}

/** Solo rutas con letra de unidad: consultar una ruta de red podría colgar el servidor. */
function drivePath(target: string): string | null {
  return /^[a-zA-Z]:[\\/]/.test(target) ? target : null;
}

/** Ruta completa: así nunca se ejecuta un homónimo que esté en la carpeta de trabajo. */
function system32(...parts: string[]): string {
  return win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", ...parts);
}

/** El target viaja como variable de entorno: PowerShell lo recibe como dato, nunca como código. */
const ELEVATE_SCRIPT =
  "$p = @{ FilePath = $env:MINIDECK_TARGET; Verb = 'RunAs' }; " +
  "if ($env:MINIDECK_DIR) { $p.WorkingDirectory = $env:MINIDECK_DIR }; " +
  "Start-Process @p";

/**
 * Diálogo "Abrir" de Windows. Una ventana dueña invisible y TopMost hace que
 * aparezca encima del navegador. Los accesos directos (.lnk, .url) se
 * devuelven tal cual: conservan sus argumentos. La ruta sale en UTF-8.
 */
export const PICK_FILE_SCRIPT = [
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "Add-Type -AssemblyName System.Windows.Forms",
  "$owner = New-Object System.Windows.Forms.Form",
  "$owner.TopMost = $true",
  "$owner.ShowInTaskbar = $false",
  "$owner.Opacity = 0",
  "$owner.StartPosition = 'CenterScreen'",
  "$owner.Show()",
  "$owner.Activate()",
  "$d = New-Object System.Windows.Forms.OpenFileDialog",
  "$d.Title = 'MiniDeck: elegir programa o archivo'",
  "$d.Filter = 'Programas y accesos directos|*.exe;*.lnk;*.url;*.bat;*.cmd|Todos los archivos|*.*'",
  "$d.DereferenceLinks = $false",
  "$r = $d.ShowDialog($owner)",
  "$owner.Close()",
  "if ($r -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.FileName) }",
].join("; ");

export function createWindowsPlatform(deps: WindowsDeps = {}): Platform {
  const runSync = deps.runSync ?? defaultRunSync;

  /**
   * Deja `target` accesible solo para la cuenta actual. false si icacls falló.
   * `rights` es "F" para un archivo y "(OI)(CI)F" para una carpeta (lo que se
   * cree dentro hereda el mismo acceso).
   */
  function restrictToCurrentUser(target: string, rights: string): boolean {
    const account = deps.account ?? currentAccount();
    // Dos pasos y en este orden: primero se asegura el acceso propio y recién
    // después se quita lo heredado. Si el primero falla no se toca la herencia,
    // así nunca queda sin nadie que lo pueda leer.
    const steps = [
      [target, "/grant:r", `${account}:${rights}`],
      [target, "/inheritance:r"],
    ];
    for (const args of steps) {
      const result = runSync("icacls.exe", args);
      if (result.error || result.status !== 0) return false;
    }
    return true;
  }

  return {
    name: "windows",
    openCommand(target) {
      // rundll32 entrega TODO lo que sigue a la coma+función como un único
      // string a ShellExecute. Con windowsVerbatimArguments Node no agrega
      // comillas, así que no hay nada que escapar ni que partir.
      const args = ["url.dll,FileProtocolHandler", target];
      // Un .exe con ruta se abre desde su carpeta: OBS, por ejemplo, no arranca desde otra.
      if (drivePath(target) !== null && /\.exe$/i.test(target)) {
        return {
          command: system32("rundll32.exe"),
          args,
          options: { windowsVerbatimArguments: true, cwd: win32.dirname(target) },
        };
      }
      return { command: "rundll32.exe", args, options: { windowsVerbatimArguments: true } };
    },
    elevatedCommand(target) {
      // Start-Process -Verb RunAs pide la elevación a Windows: el aviso de UAC lo decide Windows.
      const dir = drivePath(target) !== null ? win32.dirname(target) : "";
      return {
        command: system32("WindowsPowerShell", "v1.0", "powershell.exe"),
        args: ["-NoProfile", "-NonInteractive", "-Command", ELEVATE_SCRIPT],
        options: { env: { ...process.env, MINIDECK_TARGET: target, MINIDECK_DIR: dir } },
        // powershell.exe sin consola (detached) puede terminar sin ejecutar nada.
        attached: true,
      };
    },
    localPath: drivePath,
    createKeyboard: () => createRobotKeyboard(deps.loadRobot),
    createMic: () => createWindowsMic({ powershell: system32("WindowsPowerShell", "v1.0", "powershell.exe") }),
    createMetrics: () => ({
      gpu: createGpuSource(),
      net: createWindowsNet({ powershell: system32("WindowsPowerShell", "v1.0", "powershell.exe") }),
      disks: createFsDisks({ roots: windowsDriveRoots }),
    }),
    createScreen: (options) => createWindowsScreen(options),
    writePrivateFile(file, data, warn) {
      // En Windows el modo 0600 no hace nada: los permisos son ACL. El archivo
      // se crea vacío, se restringe, y recién entonces se escribe el contenido.
      writeFileSync(file, "", { flag: "wx" });
      if (!restrictToCurrentUser(file, "F")) {
        // Solo el nombre: ni el contenido ni la ruta completa.
        warn(
          `Aviso: no se pudieron restringir los permisos de ${basename(file)} (icacls falló). ` +
            "Revisa quién puede leer ese archivo.",
        );
      }
      writeFileSync(file, data);
    },
    defaultDataDir: () => windowsDataDir(deps.env ?? process.env),
    preparePrivateDir(dir, warn) {
      // Solo letra de unidad: ni relativa, ni "\sin-unidad", ni UNC (de red).
      if (drivePath(dir) === null) throw new Error("La carpeta de datos debe ser una ruta absoluta con letra de unidad.");
      // Quitar la herencia en la raíz de la unidad dejaría todo el disco a una sola cuenta.
      if (win32.parse(win32.resolve(dir)).base === "") throw new Error("La carpeta de datos no puede ser la raíz de una unidad.");
      let stat: Stats | undefined;
      try {
        stat = lstatSync(dir);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("No se pudo leer la carpeta de datos.");
      }
      // Un junction o enlace llevaría los permisos a otra carpeta.
      if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
        throw new Error("La carpeta de datos no es una carpeta (es un archivo, un enlace o un junction).");
      }
      // Antes de crear o proteger nada: una carpeta con cosas ajenas no se toca.
      if (stat) assertOnlyMiniDeckFiles(dir, listEntries, win32.join, foldCase);
      if (!stat) {
        try {
          mkdirSync(dir, { recursive: true });
        } catch (err) {
          // El mensaje de node trae la ruta completa: solo el código.
          throw new Error(`No se pudo crear la carpeta de datos (${(err as NodeJS.ErrnoException).code ?? "error"}).`);
        }
      }
      // Exista o no, se aplica igual: reaplicar es idempotente y repara una
      // carpeta que perdió la restricción. No se borra nada.
      if (!restrictToCurrentUser(dir, "(OI)(CI)F")) {
        // Sin la ruta (lleva el nombre de la cuenta) ni el error.
        warn(
          "Aviso: no se pudieron restringir los permisos de la carpeta de datos (icacls falló). " +
            "Revisa quién puede leerla.",
        );
      }
    },
    fileNameKey: foldCase,
    isSameOrInside: (child, parent) => sameOrInside("win32", child, parent),
    // No lanza nada hasta que el panel lo pide.
    imageTools: createWindowsImageTools({
      powershell: system32("WindowsPowerShell", "v1.0", "powershell.exe"),
      spawn: deps.spawnIcon,
    }),
    nodeProcessStart: (pid) =>
      nodeProcessStart(pid, {
        powershell: system32("WindowsPowerShell", "v1.0", "powershell.exe"),
        runOutput: deps.runOutput ?? defaultRunOutput,
      }),
    autostart: createWindowsAutostart({
      runSync,
      runOutput: deps.runOutput ?? defaultRunOutput,
      env: deps.env ?? process.env,
      account: () => deps.account ?? currentAccount(),
    }),
    pickFile() {
      const encoded = Buffer.from(PICK_FILE_SCRIPT, "utf16le").toString("base64");
      return runPicker(deps.spawnPicker ?? defaultSpawnPicker, system32("WindowsPowerShell", "v1.0", "powershell.exe"), [
        "-NoProfile",
        "-STA",
        "-EncodedCommand",
        encoded,
      ]);
    },
  };
}

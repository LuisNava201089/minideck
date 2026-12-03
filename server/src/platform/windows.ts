import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, win32 } from "node:path";
import type { Platform } from "./index.ts";
import { defaultSpawnPicker, runPicker } from "./pick-file.ts";
import type { SpawnPicker } from "./pick-file.ts";
import { createRobotKeyboard } from "./robot.ts";
import type { RobotLoader } from "./robot.ts";
import { createWindowsMic } from "./windows-mic.ts";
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
  /** Cuenta que conserva el acceso, como "EQUIPO\\usuario". */
  account?: string;
}

const defaultRunSync: RunSync = (command, args) =>
  spawnSync(command, args, { shell: false, windowsHide: true, stdio: "ignore", timeout: 10_000 });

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

  /** Deja `file` accesible solo para la cuenta actual. false si icacls falló. */
  function restrictToCurrentUser(file: string): boolean {
    const account = deps.account ?? currentAccount();
    // Dos pasos y en este orden: primero se asegura el acceso propio y recién
    // después se quita lo heredado. Si el primero falla no se toca la herencia,
    // así el archivo nunca queda sin nadie que lo pueda leer.
    const steps = [
      [file, "/grant:r", `${account}:F`],
      [file, "/inheritance:r"],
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
    createScreen: (options) => createWindowsScreen(options),
    writePrivateFile(file, data, warn) {
      // En Windows el modo 0600 no hace nada: los permisos son ACL. El archivo
      // se crea vacío, se restringe, y recién entonces se escribe el contenido.
      writeFileSync(file, "", { flag: "wx" });
      if (!restrictToCurrentUser(file)) {
        // Solo el nombre: ni el contenido ni la ruta completa.
        warn(
          `Aviso: no se pudieron restringir los permisos de ${basename(file)} (icacls falló). ` +
            "Revisa quién puede leer ese archivo.",
        );
      }
      writeFileSync(file, data);
    },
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

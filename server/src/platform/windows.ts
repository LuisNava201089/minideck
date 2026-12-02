import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename } from "node:path";
import type { Platform } from "./index.ts";
import { createRobotKeyboard } from "./robot.ts";
import type { RobotLoader } from "./robot.ts";

export interface RunResult {
  status: number | null;
  error?: Error;
}

/** Ejecuta un programa y espera a que termine. Siempre con array de argumentos. */
export type RunSync = (command: string, args: string[]) => RunResult;

export interface WindowsDeps {
  loadRobot?: RobotLoader;
  runSync?: RunSync;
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
      return {
        command: "rundll32.exe",
        args: ["url.dll,FileProtocolHandler", target],
        options: { windowsVerbatimArguments: true },
      };
    },
    createKeyboard: () => createRobotKeyboard(deps.loadRobot),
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
  };
}

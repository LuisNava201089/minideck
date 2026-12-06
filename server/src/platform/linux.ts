import { homedir } from "node:os";
import { exactCase, linuxDataDir, sameOrInside } from "./data-dir.ts";
import type { Env } from "./data-dir.ts";
import type { Platform } from "./index.ts";
import { createUnixMetrics } from "./metrics.ts";
import { unsupportedMic } from "./mic.ts";
import { ensureOwnerOnlyDir, writeOwnerOnlyFile } from "./posix.ts";
import type { DirFs } from "./posix.ts";
import { unsupportedScreen } from "./screen.ts";
import { createRobotKeyboard } from "./robot.ts";
import type { RobotLoader } from "./robot.ts";

export interface LinuxDeps {
  loadRobot?: RobotLoader;
  /** Variables de entorno. Solo las pruebas las cambian. */
  env?: Env;
  /** Carpeta personal. Solo las pruebas la cambian. */
  home?: string;
  /** Disco para la carpeta de datos. Solo las pruebas lo cambian. */
  dirFs?: DirFs;
}

/** Mínimo: no está probado en Linux, solo se conserva lo que ya había. */
export function createLinuxPlatform(deps: LinuxDeps = {}): Platform {
  return {
    name: "linux",
    openCommand(target) {
      return { command: "xdg-open", args: [target], options: {} };
    },
    localPath: (target) => (target.startsWith("/") ? target : null),
    createKeyboard: () => {
      // Sin typeText: en X11 la librería traduce cada carácter a una tecla de
      // la distribución activa y no garantiza el texto exacto (ni acentos).
      const { tap } = createRobotKeyboard(deps.loadRobot);
      return { tap };
    },
    createMic: () => unsupportedMic("Linux"),
    createMetrics: createUnixMetrics,
    createScreen: () => unsupportedScreen("Linux"),
    writePrivateFile(file, data) {
      writeOwnerOnlyFile(file, data);
    },
    defaultDataDir: () => linuxDataDir(deps.env ?? process.env, deps.home ?? homedir()),
    preparePrivateDir: (dir, warn) => ensureOwnerOnlyDir(dir, warn, exactCase, deps.dirFs),
    fileNameKey: exactCase,
    isSameOrInside: (child, parent) => sameOrInside("posix", child, parent),
  };
}

import { homedir } from "node:os";
import { foldCase, macosDataDir, sameOrInside } from "./data-dir.ts";
import type { Platform } from "./index.ts";
import { createUnixMetrics } from "./metrics.ts";
import { unsupportedMic } from "./mic.ts";
import { defaultSpawnPicker, runPicker } from "./pick-file.ts";
import type { SpawnPicker } from "./pick-file.ts";
import { ensureOwnerOnlyDir, writeOwnerOnlyFile } from "./posix.ts";
import type { DirFs } from "./posix.ts";
import { unsupportedScreen } from "./screen.ts";
import { createRobotKeyboard } from "./robot.ts";
import type { RobotLoader } from "./robot.ts";

export interface MacosDeps {
  loadRobot?: RobotLoader;
  /** Lanza el diálogo de "Examinar…". Solo las pruebas lo cambian. */
  spawnPicker?: SpawnPicker;
  /** Carpeta personal. Solo las pruebas la cambian. */
  home?: string;
  /** Disco para la carpeta de datos. Solo las pruebas lo cambian. */
  dirFs?: DirFs;
}

/** Diálogo "elegir archivo" de macOS. Cancelar sale con código 1 (null). */
const PICK_FILE_SCRIPT = 'POSIX path of (choose file with prompt "MiniDeck: elegir programa o archivo")';

export function createMacosPlatform(deps: MacosDeps = {}): Platform {
  return {
    name: "macos",
    openCommand(target, isUrl) {
      // Sin "/" se interpreta como nombre de app ("Safari"); con "/" es una ruta.
      const args = isUrl || target.includes("/") ? [target] : ["-a", target];
      return { command: "open", args, options: {} };
    },
    localPath: (target) => (target.startsWith("/") ? target : null),
    createKeyboard: () => createRobotKeyboard(deps.loadRobot),
    createMic: () => unsupportedMic("macOS"),
    // Pendiente: avfoundation (ffmpeg -f avfoundation -list_devices). Hasta entonces, un error claro.
    createMetrics: createUnixMetrics,
    createScreen: () => unsupportedScreen("macOS"),
    writePrivateFile(file, data) {
      writeOwnerOnlyFile(file, data);
    },
    defaultDataDir: () => macosDataDir(deps.home ?? homedir()),
    preparePrivateDir: (dir, warn) => ensureOwnerOnlyDir(dir, warn, foldCase, deps.dirFs),
    fileNameKey: foldCase,
    isSameOrInside: (child, parent) => sameOrInside("posix", child, parent),
    async pickFile() {
      const path = await runPicker(deps.spawnPicker ?? defaultSpawnPicker, "/usr/bin/osascript", ["-e", PICK_FILE_SCRIPT]);
      // Una app es una carpeta (Safari.app/): sin la barra final se abre igual y se lee mejor.
      return path === null ? null : path.replace(/(.)\/$/, "$1");
    },
  };
}

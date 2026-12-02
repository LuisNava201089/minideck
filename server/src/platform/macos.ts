import type { Platform } from "./index.ts";
import { unsupportedMic } from "./mic.ts";
import { writeOwnerOnlyFile } from "./posix.ts";
import { createRobotKeyboard } from "./robot.ts";
import type { RobotLoader } from "./robot.ts";

export interface MacosDeps {
  loadRobot?: RobotLoader;
}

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
    writePrivateFile(file, data) {
      writeOwnerOnlyFile(file, data);
    },
  };
}

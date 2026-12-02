import type { Platform } from "./index.ts";
import { unsupportedMic } from "./mic.ts";
import { writeOwnerOnlyFile } from "./posix.ts";
import { unsupportedScreen } from "./screen.ts";
import { createRobotKeyboard } from "./robot.ts";
import type { RobotLoader } from "./robot.ts";

export interface LinuxDeps {
  loadRobot?: RobotLoader;
}

/** Mínimo: no está probado en Linux, solo se conserva lo que ya había. */
export function createLinuxPlatform(deps: LinuxDeps = {}): Platform {
  return {
    name: "linux",
    openCommand(target) {
      return { command: "xdg-open", args: [target], options: {} };
    },
    localPath: (target) => (target.startsWith("/") ? target : null),
    createKeyboard: () => createRobotKeyboard(deps.loadRobot),
    createMic: () => unsupportedMic("Linux"),
    createScreen: () => unsupportedScreen("Linux"),
    writePrivateFile(file, data) {
      writeOwnerOnlyFile(file, data);
    },
  };
}

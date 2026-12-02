import { createRequire } from "node:module";
import type { Keyboard } from "./index.ts";

export interface RobotModule {
  keyTap(key: string, modifier?: string | string[]): void;
}

export type RobotLoader = () => RobotModule;

const loadRobot: RobotLoader = () =>
  createRequire(import.meta.url)("@jitsi/robotjs") as RobotModule;

/**
 * Teclado real sobre @jitsi/robotjs (MIT, binarios precompilados N-API).
 * El módulo nativo se carga recién en la primera pulsación, así el servidor
 * arranca y atiende open/url aunque el binario no esté disponible.
 */
export function createRobotKeyboard(load: RobotLoader = loadRobot): Keyboard {
  let robot: RobotModule | null = null;
  return {
    tap(key, modifiers) {
      robot ??= load();
      if (modifiers.length > 0) robot.keyTap(key, modifiers);
      else robot.keyTap(key);
    },
  };
}

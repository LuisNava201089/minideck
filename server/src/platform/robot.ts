import { createRequire } from "node:module";
import type { Keyboard } from "./index.ts";

export interface RobotModule {
  keyTap(key: string, modifier?: string | string[]): void;
  /**
   * Escribe el texto carácter por carácter como Unicode (Windows:
   * SendInput con KEYEVENTF_UNICODE; macOS: CGEventKeyboardSetUnicodeString),
   * sin pasar por la distribución del teclado. Límites de la librería: fuera
   * del plano básico (emojis) sale mal, y en Windows solo manda "tecla abajo".
   */
  typeString(text: string): void;
}

export type RobotLoader = () => RobotModule;

const loadRobot: RobotLoader = () =>
  createRequire(import.meta.url)("@jitsi/robotjs") as RobotModule;

/**
 * Teclado real sobre @jitsi/robotjs (MIT, binarios precompilados N-API).
 * El módulo nativo se carga recién en la primera pulsación, así el servidor
 * arranca y atiende open/url aunque el binario no esté disponible.
 */
export function createRobotKeyboard(load: RobotLoader = loadRobot): Required<Keyboard> {
  let robot: RobotModule | null = null;
  return {
    tap(key, modifiers) {
      robot ??= load();
      if (modifiers.length > 0) robot.keyTap(key, modifiers);
      else robot.keyTap(key);
    },
    typeText(text) {
      robot ??= load();
      // Tal cual: quien llama ya validó (sin controles ni emojis, nunca un Enter).
      robot.typeString(text);
    },
  };
}

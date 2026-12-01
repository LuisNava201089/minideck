import { createRequire } from "node:module";

/** Lo mínimo que el servidor necesita del teclado. Las pruebas usan uno falso. */
export interface Keyboard {
  /** Pulsa una tecla con modificadores opcionales (nombres de la librería). */
  tap(key: string, modifiers: string[]): void;
}

interface RobotModule {
  keyTap(key: string, modifier?: string | string[]): void;
}

/**
 * Teclado real sobre @jitsi/robotjs (MIT, binarios precompilados N-API).
 * El módulo nativo se carga recién en la primera pulsación, así el servidor
 * arranca y atiende open/url aunque el binario no esté disponible.
 */
export function createKeyboard(): Keyboard {
  let robot: RobotModule | null = null;
  return {
    tap(key, modifiers) {
      robot ??= createRequire(import.meta.url)("@jitsi/robotjs") as RobotModule;
      if (modifiers.length > 0) robot.keyTap(key, modifiers);
      else robot.keyTap(key);
    },
  };
}

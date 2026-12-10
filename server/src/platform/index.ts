// Todo lo que depende del sistema operativo vive en esta carpeta. El resto
// del servidor recibe un Platform y no pregunta nunca en qué sistema corre.
import type { SpawnOptions } from "node:child_process";
import type { ImageTools } from "./image-tools.ts";
import { createLinuxPlatform } from "./linux.ts";
import { createMacosPlatform } from "./macos.ts";
import type { Mic } from "./mic.ts";
import type { MetricsProvider } from "./metrics.ts";
import type { ScreenBackend, ScreenOptions } from "./screen.ts";
import { createWindowsPlatform } from "./windows.ts";

/** Lo mínimo que el servidor necesita del teclado. Las pruebas usan uno falso. */
export interface Keyboard {
  /** Pulsa una tecla con modificadores opcionales (nombres de la librería). */
  tap(key: string, modifiers: string[]): void;
  /**
   * Escribe `text` exacto en la ventana con el foco, como caracteres Unicode
   * (no depende de la distribución del teclado). Ausente si el sistema no
   * puede garantizar los caracteres exactos (Linux).
   */
  typeText?(text: string): void;
}

/** Programa y argumentos para abrir algo. Nunca pasa por un shell. */
export interface OpenCommand {
  command: string;
  args: string[];
  /** Opciones extra de spawn propias del sistema. */
  options: SpawnOptions;
  /** true si el programa lanzador no funciona como proceso suelto (detached). */
  attached?: boolean;
}

/** Lo que necesita autostart:install para crear la tarea. Rutas absolutas. */
export interface AutostartInstall {
  /** node.exe con el que se corre hoy (process.execPath). */
  node: string;
  /** src/index.ts del repo. */
  script: string;
  /** Carpeta del programa (server/). */
  workDir: string;
  /** Fuente C# del lanzador sin ventana. */
  source: string;
}

/** Arranque con la sesión (tarea programada del usuario). Ausente donde no está hecho. */
export interface AutostartTools {
  /** Compila el lanzador y crea la tarea. Si algo falla no deja nada a medias y devuelve el motivo. */
  install(spec: AutostartInstall): { ok: true } | { ok: false; reason: string };
  /** Quita la tarea y el lanzador. existed: si había tarea. error: no se pudo quitar. note: aviso. */
  remove(): { existed: boolean; error?: string; note?: string };
  /**
   * Para el instalador (remove --solo-la-de-minideck): quita la tarea solo si
   * su acción corre el lanzador de MiniDeck. "removed": quitada con su
   * lanzador; "absent": no había tarea (se borra el lanzador si quedó);
   * "foreign": la tarea corre otra cosa o no se pudo confirmar (no se toca
   * nada). error: no se pudo mirar o quitar (no se tocó el lanzador). note: aviso.
   */
  removeOwn?(): { outcome: "removed" | "absent" | "foreign"; note?: string } | { error: string };
  /** true si la tarea está creada (para decir cómo arrancarla). No lanza. */
  isInstalled(): boolean;
  /** Termina la tarea en curso (para que no cuente como caída). No lanza. */
  endTask(): void;
  /** true si el PID es un node.exe vivo. */
  isNodeProcess(pid: number): boolean;
  /** Mata ese proceso y sus hijos. true si se pudo. */
  killTree(pid: number): boolean;
}

export interface Platform {
  readonly name: "windows" | "macos" | "linux";
  /** Cómo abrir `target` (URL, app, archivo o carpeta) con el programa asociado. */
  openCommand(target: string, isUrl: boolean): OpenCommand;
  /**
   * Cómo abrir `target` pidiendo elevación: el sistema muestra su aviso y la
   * persona decide. Ausente si el sistema no lo soporta.
   */
  elevatedCommand?(target: string): OpenCommand;
  /** `target` si es una ruta local absoluta (para comprobar que existe); si no, null. */
  localPath(target: string): string | null;
  /** Teclado real. No carga nada nativo hasta la primera pulsación. */
  createKeyboard(): Keyboard;
  /** Micrófono por defecto. No abre nada hasta la primera llamada. */
  createMic(): Mic;
  /** Métricas del PC (GPU, red, discos). Cada campo ausente o null = no disponible. No lanza nada hasta que se usa. */
  createMetrics(): MetricsProvider;
  /** Captura de pantalla. No lanza ningún proceso hasta que se usa. */
  createScreen(options: ScreenOptions): ScreenBackend;
  /**
   * Crea `file` (falla si ya existe) legible solo por el usuario actual.
   * Si no se pueden restringir los permisos avisa por `warn` (sin el
   * contenido) y el archivo se escribe igual.
   */
  writePrivateFile(file: string, data: string | Uint8Array, warn: (line: string) => void): void;
  /**
   * Carpeta de datos por defecto del modo instalado (Windows: %APPDATA%\MiniDeck).
   * No crea nada. Lanza Error si el sistema no da la base (p. ej. sin APPDATA).
   */
  defaultDataDir(): string;
  /**
   * Deja `dir` accesible solo para el usuario actual: la crea si falta (con
   * los padres) y si ya existe la repara sin borrar nada. Lanza Error si no
   * es una ruta absoluta local, si no es una carpeta de verdad, o si tiene
   * algo que no sea de MiniDeck (assertOnlyMiniDeckFiles): así nunca se
   * cambian los permisos de una carpeta ajena. Si no se
   * pueden restringir los permisos avisa por `warn` (sin la ruta) y sigue.
   */
  preparePrivateDir(dir: string, warn: (line: string) => void): void;
  /** Clave para comparar nombres de archivo: iguales si el sistema los trata como el mismo. */
  fileNameKey(name: string): string;
  /** true si `child` es `parent` o está dentro, con las reglas de rutas del sistema. Solo compara texto. */
  isSameOrInside(child: string, parent: string): boolean;
  /**
   * Abre el diálogo del sistema para elegir un programa o archivo (botón
   * "Examinar…" del panel). null si se canceló. Ausente si no hay diálogo.
   */
  pickFile?(): Promise<string | null>;
  /**
   * Extraer íconos de programas y convertir imágenes a PNG ("Obtener ícono" y
   * "Subir imagen" del panel). Ausente si el sistema no tiene cómo (macOS,
   * Linux): ahí solo se aceptan PNG que ya pasen la validación.
   */
  imageTools?: ImageTools;
  /** Arranque con la sesión (npm run autostart:*). Ausente si el sistema no lo tiene. */
  autostart?: AutostartTools;
  /**
   * Hora de inicio (ms desde 1970) del proceso `pid` si es node.exe; null si no
   * existe, es otro programa o la consulta falló. Confirma que un PID anotado
   * sigue siendo el MiniDeck que lo anotó (C8). Ausente si el sistema no la
   * tiene: entonces ningún PID se da por confirmado.
   */
  nodeProcessStart?(pid: number): number | null;
}

/** `id` con los valores de process.platform. Lo desconocido se trata como Linux. */
export function selectPlatform(id: string): Platform {
  if (id === "win32") return createWindowsPlatform();
  if (id === "darwin") return createMacosPlatform();
  return createLinuxPlatform();
}

/** Único lugar del servidor que mira en qué sistema corre. */
export function currentPlatform(): Platform {
  return selectPlatform(process.platform);
}

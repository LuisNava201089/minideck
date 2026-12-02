// Estado del micrófono del sistema: lo lee al arrancar, tras cada acción y cada
// pocos segundos (puede cambiar desde Windows) y avisa solo cuando cambia.
import { ActionError } from "./actions.ts";
import { MicError } from "./platform/mic.ts";
import type { Mic, MicOp } from "./platform/mic.ts";

export const MIC_POLL_MS = 2000;

export interface MicState {
  /** null: no se sabe (todavía sin leer, sin micrófono o falló la lectura). */
  muted: boolean | null;
}

export interface MicMonitorOptions {
  mic: Mic;
  pollMs?: number;
  log?: (line: string) => void;
}

export class MicMonitor {
  private readonly mic: Mic;
  private readonly pollMs: number;
  private readonly log: (line: string) => void;
  private readonly listeners = new Set<(state: MicState) => void>();
  private muted: boolean | null = null;
  private timer: NodeJS.Timeout | undefined;
  private started = false;
  private stopped = false;
  /** Número de la última llamada hecha y de la última cuyo resultado se aplicó. */
  private asked = 0;
  private applied = 0;
  private lastError: string | null = null;

  constructor(options: MicMonitorOptions) {
    this.mic = options.mic;
    this.pollMs = options.pollMs ?? MIC_POLL_MS;
    this.log = options.log ?? (() => {});
  }

  current(): MicState {
    return { muted: this.muted };
  }

  subscribe(listener: (state: MicState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    void this.poll();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    this.listeners.clear();
    this.mic.close();
  }

  /** La acción de un botón. Lanza ActionError. */
  async run(op: MicOp): Promise<void> {
    const turn = ++this.asked;
    try {
      this.accept(turn, await this.mic.apply(op));
    } catch (err) {
      // Pudo aplicarse a medias: se vuelve a leer lo que quedó.
      void this.read();
      if (err instanceof MicError) throw new ActionError(err.code, err.message);
      throw new ActionError("mic_failed", "falló la llamada al micrófono");
    }
  }

  /** Un solo ciclo a la vez: el siguiente se agenda cuando termina la lectura. */
  private async poll(): Promise<void> {
    await this.read();
    if (!this.stopped) this.timer = setTimeout(() => void this.poll(), this.pollMs);
  }

  private async read(): Promise<void> {
    if (this.stopped) return;
    const turn = ++this.asked;
    try {
      this.accept(turn, await this.mic.read());
    } catch (err) {
      if (this.stopped || turn < this.applied) return;
      const code = err instanceof MicError ? err.code : "mic_failed";
      if (code !== this.lastError) this.log(`micrófono: no se pudo leer el estado (${code})`);
      this.lastError = code;
      this.publish(turn, null);
    }
  }

  private accept(turn: number, muted: boolean): void {
    // Una respuesta más vieja que la ya aplicada no pisa el estado nuevo.
    if (this.stopped || turn < this.applied) return;
    if (this.lastError !== null) this.log("micrófono: estado disponible otra vez");
    this.lastError = null;
    this.publish(turn, muted);
  }

  private publish(turn: number, muted: boolean | null): void {
    this.applied = turn;
    if (muted === this.muted) return;
    this.muted = muted;
    for (const listener of this.listeners) listener({ muted });
  }
}

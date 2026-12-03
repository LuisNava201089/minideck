// H.264 en formato Annex-B (lo que escribe ffmpeg con `-f h264`): NALs
// separados por el código de inicio 00 00 01. Aquí solo se corta y se mira el
// tipo de cada NAL; nada se decodifica.

export const NAL_IDR = 5;
export const NAL_SPS = 7;
export const NAL_PPS = 8;
/** Delimitador de unidad de acceso: va primero en cada cuadro (`-aud 1`). */
export const NAL_AUD = 9;

const START = Buffer.from([0, 0, 1]);

export interface NalRange {
  type: number;
  /** Índice del byte de cabecera del NAL (justo después del código de inicio). */
  start: number;
  /** Fin, sin incluir. Los ceros de relleno que siguen no son del NAL. */
  end: number;
}

/** Los NALs de un trozo Annex-B. Lo que haya antes del primer código de inicio se ignora. */
export function scanNals(data: Buffer): NalRange[] {
  const found: NalRange[] = [];
  let at = data.indexOf(START);
  while (at >= 0) {
    const start = at + 3;
    const next = data.indexOf(START, start);
    let end = next < 0 ? data.length : next;
    // Un NAL nunca termina en 00: esos ceros son relleno o el primer byte de
    // un código de inicio de 4 bytes.
    while (end > start && data[end - 1] === 0) end--;
    if (end > start) found.push({ type: (data[start] as number) & 0x1f, start, end });
    at = next;
  }
  return found;
}

/** Una unidad de acceso (un cuadro) con lo que hace falta saber para repartirla. */
export interface AccessUnit {
  /** Annex-B tal como salió del codificador, empezando por su AUD. */
  data: Buffer;
  /** Trae un cuadro IDR: se puede empezar a decodificar desde aquí. */
  idr: boolean;
  /** Trae al menos un NAL de imagen (tipos 1 a 5). */
  vcl: boolean;
  /** El SPS y el PPS que trae, sin código de inicio; null si no vienen. */
  sps: Buffer | null;
  pps: Buffer | null;
}

export function analyzeUnit(data: Buffer): AccessUnit {
  const unit: AccessUnit = { data, idr: false, vcl: false, sps: null, pps: null };
  for (const nal of scanNals(data)) {
    if (nal.type >= 1 && nal.type <= NAL_IDR) unit.vcl = true;
    if (nal.type === NAL_IDR) unit.idr = true;
    else if (nal.type === NAL_SPS && !unit.sps) unit.sps = Buffer.from(data.subarray(nal.start, nal.end));
    else if (nal.type === NAL_PPS && !unit.pps) unit.pps = Buffer.from(data.subarray(nal.start, nal.end));
  }
  return unit;
}

/** SPS y PPS como Annex-B, para dárselos a un IDR que no los trae. */
export function parameterSets(sps: Buffer, pps: Buffer): Buffer {
  return Buffer.concat([START, sps, START, pps]);
}

/**
 * Mete `params` (de parameterSets) en una unidad de acceso que no los trae:
 * justo después de su AUD, que debe seguir siendo lo primero. Sin AUD, delante.
 */
export function withParameterSets(unit: Buffer, params: Buffer): Buffer {
  const first = scanNals(unit)[0];
  const at = first && first.type === NAL_AUD ? first.end : 0;
  return Buffer.concat([unit.subarray(0, at), params, unit.subarray(at)]);
}

/** Bytes del final que se guardan cuando todavía no hay un AUD: un código de inicio partido y su byte de tipo. */
const TAIL = 4;

/**
 * Corta el stream de ffmpeg en unidades de acceso, por sus AUD. Una unidad se
 * da por completa cuando empieza la siguiente (por eso cada cuadro sale con un
 * cuadro de retraso).
 *
 * Lo que llega antes del primer AUD se descarta. Una unidad que pasa de
 * `maxUnit` se descarta entera, se avisa con `onLost` y se espera el AUD
 * siguiente: nunca se guardan más de `maxUnit` bytes (más un trozo de red).
 */
export class AnnexBSplitter {
  private pending: Buffer = Buffer.alloc(0);
  /** `pending` empieza en un AUD. */
  private synced = false;
  /** Desde dónde seguir buscando el próximo AUD: lo anterior ya se revisó. */
  private scanFrom = 0;
  private readonly maxUnit: number;
  private readonly onUnit: (unit: AccessUnit) => void;
  private readonly onLost: () => void;

  constructor(maxUnit: number, onUnit: (unit: AccessUnit) => void, onLost: () => void = () => {}) {
    this.maxUnit = maxUnit;
    this.onUnit = onUnit;
    this.onLost = onLost;
  }

  /** Bytes guardados a la espera de más datos. */
  get buffered(): number {
    return this.pending.length;
  }

  push(chunk: Buffer): void {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    for (;;) {
      const at = this.findAud(this.scanFrom);
      if (at < 0) {
        if (!this.synced) {
          this.keepTail();
        } else if (this.pending.length > this.maxUnit + TAIL) {
          // (+TAIL: los últimos bytes pueden ser ya el código de inicio del AUD siguiente.)
          // Unidad gigante a medio llegar: se suelta ya, sin esperar su final.
          this.synced = false;
          this.keepTail();
          this.onLost();
        } else {
          this.scanFrom = Math.max(START.length, this.pending.length - TAIL);
        }
        return;
      }
      if (!this.synced) {
        this.pending = this.pending.subarray(at);
        this.synced = true;
        this.scanFrom = START.length;
        continue;
      }
      const data = Buffer.from(this.pending.subarray(0, at));
      this.pending = this.pending.subarray(at);
      this.scanFrom = START.length;
      if (data.length > this.maxUnit) this.onLost();
      else this.onUnit(analyzeUnit(data));
    }
  }

  private keepTail(): void {
    this.pending = Buffer.from(this.pending.subarray(Math.max(0, this.pending.length - TAIL)));
    this.scanFrom = 0;
  }

  /** Dónde empieza (con su código de inicio) el primer AUD desde `from`; -1 si no hay uno completo. */
  private findAud(from: number): number {
    for (let at = this.pending.indexOf(START, from); at >= 0; at = this.pending.indexOf(START, at + START.length)) {
      const header = at + START.length;
      // Falta el byte que dice el tipo: se decide con el próximo trozo.
      if (header >= this.pending.length) return -1;
      if (((this.pending[header] as number) & 0x1f) === NAL_AUD) {
        // Código de inicio de 4 bytes: el cero de adelante va con el AUD.
        return at > 0 && this.pending[at - 1] === 0 ? at - 1 : at;
      }
    }
    return -1;
  }
}

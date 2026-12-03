// H.264 Annex-B (src/h264.ts): corte de NALs, análisis de unidades de acceso y
// el AnnexBSplitter, con el stream de muestra test/fixtures/sample.h264
// (30 unidades de acceso de 64x48, IDR en 0, 10 y 20).
import { describe, expect, it } from "vitest";
import { AnnexBSplitter, NAL_AUD, NAL_IDR, NAL_PPS, NAL_SPS, analyzeUnit, parameterSets, scanNals } from "../src/h264.ts";
import type { AccessUnit } from "../src/h264.ts";
import { AUD, SAMPLE_IDRS, SAMPLE_UNITS, padTo, readSample, sampleData, sampleUnits } from "./h264-helpers.ts";

const sample = readSample();
const expected = sampleData();

/** Parte `bytes` en trozos de `size` bytes. */
function chunks(bytes: Buffer, size: number): Buffer[] {
  const out: Buffer[] = [];
  for (let at = 0; at < bytes.length; at += size) out.push(bytes.subarray(at, at + size));
  return out;
}

interface Run {
  splitter: AnnexBSplitter;
  units: AccessUnit[];
  lost: { count: number };
}

function splitterOf(maxUnit = 1024 * 1024): Run {
  const units: AccessUnit[] = [];
  const lost = { count: 0 };
  const splitter = new AnnexBSplitter(
    maxUnit,
    (unit) => units.push(unit),
    () => lost.count++,
  );
  return { splitter, units, lost };
}

const datas = (units: AccessUnit[]): Buffer[] => units.map((unit) => unit.data);

describe("el sample de prueba", () => {
  it("tiene 30 unidades de acceso, cada una con su AUD, e IDR en 0, 10 y 20", () => {
    const units = sampleUnits();
    expect(units).toHaveLength(SAMPLE_UNITS);
    expect(units.flatMap((unit, i) => (unit.idr ? [i] : []))).toEqual(SAMPLE_IDRS);
    for (const unit of units) expect(scanNals(unit.data)[0]?.type).toBe(NAL_AUD);
    expect(Buffer.concat(datas(units)).equals(sample)).toBe(true);
  });
});

describe("scanNals", () => {
  it("buffer vacío o sin código de inicio: ningún NAL", () => {
    expect(scanNals(Buffer.alloc(0))).toEqual([]);
    expect(scanNals(Buffer.from([1, 2, 3, 4, 5]))).toEqual([]);
    expect(scanNals(Buffer.from([0, 0]))).toEqual([]);
  });

  it("códigos de inicio de 3 bytes", () => {
    const data = Buffer.from([0, 0, 1, 0x67, 0xaa, 0xbb, 0, 0, 1, 0x68, 0xcc]);
    expect(scanNals(data)).toEqual([
      { type: NAL_SPS, start: 3, end: 6 },
      { type: NAL_PPS, start: 9, end: 11 },
    ]);
  });

  it("códigos de inicio de 4 bytes: el cero de adelante no es del NAL anterior", () => {
    const data = Buffer.from([0, 0, 0, 1, 0x09, 0x10, 0, 0, 0, 1, 0x65, 0x88, 0x84]);
    expect(scanNals(data)).toEqual([
      { type: NAL_AUD, start: 4, end: 6 },
      { type: NAL_IDR, start: 10, end: 13 },
    ]);
  });

  it("mezcla de 3 y 4 bytes", () => {
    const data = Buffer.from([0, 0, 0, 1, 0x09, 0x10, 0, 0, 1, 0x41, 0x9a, 0, 0, 0, 1, 0x41, 0x9b]);
    expect(scanNals(data).map((nal) => nal.type)).toEqual([9, 1, 1]);
    expect(scanNals(data).map((nal) => data.subarray(nal.start, nal.end).length)).toEqual([2, 2, 2]);
  });

  it("los ceros de relleno al final no son del último NAL", () => {
    const data = Buffer.from([0, 0, 1, 0x65, 0x88, 0x84, 0, 0, 0, 0, 0]);
    expect(scanNals(data)).toEqual([{ type: NAL_IDR, start: 3, end: 6 }]);
  });

  it("basura antes del primer código de inicio se ignora", () => {
    const data = Buffer.from([0x55, 0x66, 0x77, 0, 0, 1, 0x68, 0x01]);
    expect(scanNals(data)).toEqual([{ type: NAL_PPS, start: 6, end: 8 }]);
  });

  it("el tipo son los 5 bits de abajo del byte de cabecera", () => {
    // 0x29 = ref_idc 1, tipo 9; 0x67 = ref_idc 3, tipo 7; 0xe5 con bit prohibido: tipo 5.
    const data = Buffer.from([0, 0, 1, 0x29, 1, 0, 0, 1, 0x67, 1, 0, 0, 1, 0xe5, 1]);
    expect(scanNals(data).map((nal) => nal.type)).toEqual([9, 7, 5]);
  });

  it("un código de inicio seguido de otro (NAL vacío) no produce un NAL", () => {
    expect(scanNals(Buffer.from([0, 0, 1, 0, 0, 1, 0x65, 0xaa])).map((nal) => nal.type)).toEqual([NAL_IDR]);
    // Código de inicio al final, sin NAL detrás.
    expect(scanNals(Buffer.from([0, 0, 1, 0x65, 0xaa, 0, 0, 1]))).toEqual([{ type: NAL_IDR, start: 3, end: 5 }]);
  });

  it("el sample: 4 NALs en cada IDR (AUD, SPS, PPS, IDR) y 2 en cada cuadro P (AUD, imagen)", () => {
    const units = sampleData();
    for (const [i, unit] of units.entries()) {
      const types = scanNals(unit).map((nal) => nal.type);
      expect(types, `unidad ${i}`).toEqual(SAMPLE_IDRS.includes(i) ? [9, 7, 8, 5] : [9, 1]);
    }
  });
});

describe("analyzeUnit", () => {
  const units = sampleUnits();

  it("un IDR del sample trae idr, vcl, SPS y PPS", () => {
    for (const i of SAMPLE_IDRS) {
      const unit = analyzeUnit(expected[i] as Buffer);
      expect(unit.idr, `unidad ${i}`).toBe(true);
      expect(unit.vcl).toBe(true);
      expect(unit.sps?.[0]).toBe(0x67);
      expect(unit.pps?.[0]).toBe(0x68);
    }
  });

  it("un cuadro P: vcl sin idr, sps ni pps", () => {
    const unit = analyzeUnit(expected[1] as Buffer);
    expect(unit).toMatchObject({ idr: false, vcl: true, sps: null, pps: null });
  });

  it("los tres IDR del sample traen el mismo SPS y PPS", () => {
    const [a, b, c] = SAMPLE_IDRS.map((i) => units[i] as AccessUnit);
    expect(a?.sps?.equals(b?.sps as Buffer)).toBe(true);
    expect(a?.sps?.equals(c?.sps as Buffer)).toBe(true);
    expect(a?.pps?.equals(b?.pps as Buffer)).toBe(true);
  });

  it("un AUD solo, o solo SPS/PPS, no es una imagen (vcl false)", () => {
    expect(analyzeUnit(AUD)).toMatchObject({ idr: false, vcl: false, sps: null, pps: null });
    const params = parameterSets(units[0]?.sps as Buffer, units[0]?.pps as Buffer);
    expect(analyzeUnit(params)).toMatchObject({ idr: false, vcl: false });
    expect(analyzeUnit(params).sps).not.toBeNull();
  });

  it("los tipos 1 a 5 son imagen; 6 (SEI) y 12 (relleno) no", () => {
    for (const type of [1, 2, 3, 4, 5]) expect(analyzeUnit(Buffer.from([0, 0, 1, type, 1])).vcl, `tipo ${type}`).toBe(true);
    for (const type of [6, 7, 8, 9, 12]) expect(analyzeUnit(Buffer.from([0, 0, 1, type, 1])).vcl, `tipo ${type}`).toBe(false);
  });

  it("solo el tipo 5 es idr", () => {
    for (const type of [1, 2, 3, 4]) expect(analyzeUnit(Buffer.from([0, 0, 1, type, 1])).idr).toBe(false);
    expect(analyzeUnit(Buffer.from([0, 0, 1, 5, 1])).idr).toBe(true);
  });

  it("con dos SPS en la unidad, se queda con el primero", () => {
    const data = Buffer.from([0, 0, 1, 0x67, 0x01, 0, 0, 1, 0x67, 0x02, 0, 0, 1, 0x68, 0x03]);
    expect(analyzeUnit(data).sps).toEqual(Buffer.from([0x67, 0x01]));
  });

  it("sps y pps son copias: cambiarlos no toca los datos de la unidad", () => {
    const data = Buffer.from(expected[0] as Buffer);
    const unit = analyzeUnit(data);
    unit.sps?.fill(0xee);
    expect(data.equals(expected[0] as Buffer)).toBe(true);
  });

  it("un buffer vacío no trae nada", () => {
    expect(analyzeUnit(Buffer.alloc(0))).toMatchObject({ idr: false, vcl: false, sps: null, pps: null });
  });
});

describe("parameterSets", () => {
  it("antepone un código de inicio de 3 bytes a cada uno: SPS luego PPS", () => {
    const sps = Buffer.from([0x67, 1, 2]);
    const pps = Buffer.from([0x68, 3]);
    expect(parameterSets(sps, pps)).toEqual(Buffer.from([0, 0, 1, 0x67, 1, 2, 0, 0, 1, 0x68, 3]));
  });

  it("con los del sample se vuelven a leer igual", () => {
    const unit = sampleUnits()[0] as AccessUnit;
    const back = analyzeUnit(parameterSets(unit.sps as Buffer, unit.pps as Buffer));
    expect(back.sps?.equals(unit.sps as Buffer)).toBe(true);
    expect(back.pps?.equals(unit.pps as Buffer)).toBe(true);
    expect(scanNals(parameterSets(unit.sps as Buffer, unit.pps as Buffer)).map((nal) => nal.type)).toEqual([7, 8]);
  });
});

describe("AnnexBSplitter", () => {
  it("el sample entero de una vez: 29 unidades (la última espera al próximo AUD), IDR en 0, 10 y 20", () => {
    const { splitter, units, lost } = splitterOf();
    splitter.push(sample);
    expect(units).toHaveLength(SAMPLE_UNITS - 1);
    expect(units.flatMap((unit, i) => (unit.idr ? [i] : []))).toEqual(SAMPLE_IDRS);
    expect(datas(units)).toEqual(expected.slice(0, SAMPLE_UNITS - 1));
    expect(splitter.buffered).toBe((expected[SAMPLE_UNITS - 1] as Buffer).length);
    expect(lost.count).toBe(0);
  });

  it("el AUD de la siguiente unidad entrega la que esperaba", () => {
    const { splitter, units } = splitterOf();
    splitter.push(sample);
    splitter.push(AUD);
    expect(units).toHaveLength(SAMPLE_UNITS);
    expect(units[SAMPLE_UNITS - 1]?.data.equals(expected[SAMPLE_UNITS - 1] as Buffer)).toBe(true);
  });

  it("byte a byte da exactamente las mismas unidades", () => {
    const whole = splitterOf();
    whole.splitter.push(sample);
    const slow = splitterOf();
    for (const piece of chunks(sample, 1)) slow.splitter.push(piece);
    expect(datas(slow.units)).toEqual(datas(whole.units));
    expect(slow.units.map((unit) => [unit.idr, unit.vcl])).toEqual(whole.units.map((unit) => [unit.idr, unit.vcl]));
    expect(slow.lost.count).toBe(0);
  });

  it("en trozos de 7 bytes (y de otros tamaños) da exactamente las mismas unidades", () => {
    for (const size of [2, 3, 5, 7, 13, 64, 1000]) {
      const run = splitterOf();
      for (const piece of chunks(sample, size)) run.splitter.push(piece);
      expect(datas(run.units), `trozos de ${size}`).toEqual(expected.slice(0, SAMPLE_UNITS - 1));
      expect(run.lost.count).toBe(0);
    }
  });

  it("cortado en cualquier posición en dos trozos: mismas unidades (incluye código de inicio partido y tipo en el trozo siguiente)", () => {
    for (let cut = 1; cut < sample.length; cut++) {
      const run = splitterOf();
      run.splitter.push(sample.subarray(0, cut));
      run.splitter.push(sample.subarray(cut));
      expect(run.units.length, `corte ${cut}`).toBe(SAMPLE_UNITS - 1);
      expect(Buffer.concat(datas(run.units)).equals(sample.subarray(0, sample.length - (expected[SAMPLE_UNITS - 1] as Buffer).length))).toBe(true);
    }
  });

  it("el código de inicio (00 00 00 01) en un trozo y el byte de tipo (09) en el siguiente", () => {
    const run = splitterOf();
    const first = expected[0] as Buffer;
    const second = expected[1] as Buffer;
    run.splitter.push(first);
    run.splitter.push(second.subarray(0, 4)); // 00 00 00 01
    expect(run.units).toHaveLength(0);
    run.splitter.push(second.subarray(4)); // 09 10 ...
    expect(run.units).toHaveLength(1);
    expect(run.units[0]?.data.equals(first)).toBe(true);
    run.splitter.push(AUD);
    expect(run.units[1]?.data.equals(second)).toBe(true);
  });

  it("el código de inicio partido: 00 00 en un trozo, 01 09 en el siguiente", () => {
    const run = splitterOf();
    run.splitter.push(Buffer.concat([expected[0] as Buffer, Buffer.from([0, 0])]));
    run.splitter.push(Buffer.from([1, 0x09, 0x10, 0, 0, 1, 0x41, 0x9a]));
    expect(run.units).toHaveLength(1);
    // Los dos primeros ceros no se pierden dentro de la unidad ni se duplican.
    expect(run.units[0]?.data.equals(expected[0] as Buffer)).toBe(true);
  });

  it("la basura antes del primer AUD se descarta, incluso un SPS/PPS/IDR suelto delante", () => {
    for (const junk of [Buffer.alloc(0), Buffer.alloc(100, 0x55), Buffer.from([0, 0, 1, 0x67, 1, 2, 0, 0, 1, 0x68, 3, 0, 0, 1, 0x65, 9, 9]), Buffer.from([0, 0, 0])]) {
      const run = splitterOf();
      run.splitter.push(Buffer.concat([junk, sample]));
      expect(datas(run.units), `basura de ${junk.length} bytes`).toEqual(expected.slice(0, SAMPLE_UNITS - 1));
      expect(run.lost.count).toBe(0);
    }
  });

  it("solo basura, sin ningún AUD: no entrega nada y no acumula", () => {
    const run = splitterOf(1000);
    for (let i = 0; i < 50; i++) run.splitter.push(Buffer.alloc(500, 0x55));
    expect(run.units).toHaveLength(0);
    expect(run.splitter.buffered).toBeLessThanOrEqual(4);
    expect(run.lost.count).toBe(0);
  });

  it("un 00 00 01 seguido de un NAL que no es AUD no corta la unidad", () => {
    // Un SEI (tipo 6) y un relleno (tipo 12) en medio de la unidad 1.
    const body = expected[1] as Buffer;
    const extra = Buffer.from([0, 0, 1, 0x06, 0x05, 0x01, 0, 0, 0, 1, 0x0c, 0x55, 0x55]);
    const withExtra = Buffer.concat([body, extra]);
    const run = splitterOf();
    run.splitter.push(Buffer.concat([expected[0] as Buffer, withExtra, expected[2] as Buffer, AUD]));
    expect(datas(run.units)).toEqual([expected[0], withExtra, expected[2]]);
    expect(scanNals(run.units[1]?.data as Buffer).map((nal) => nal.type)).toEqual([9, 1, 6, 12]);
  });

  it("un 00 00 01 al final del trozo sin su byte de tipo espera: si luego llega un NAL que no es AUD, no corta", () => {
    const run = splitterOf();
    run.splitter.push(Buffer.concat([expected[0] as Buffer, Buffer.from([0, 0, 1])]));
    expect(run.units).toHaveLength(0);
    run.splitter.push(Buffer.from([0x06, 0x01, 0x02]));
    expect(run.units).toHaveLength(0);
    run.splitter.push(expected[1] as Buffer);
    expect(run.units).toHaveLength(1);
    expect(scanNals(run.units[0]?.data as Buffer).map((nal) => nal.type)).toEqual([9, 7, 8, 5, 6]);
  });

  describe("unidad gigante (más que maxUnit)", () => {
    const MAX = 1000;
    const CHUNK = 100;

    it("llama onLost una sola vez, la siguiente llega bien y buffered nunca pasa de maxUnit + el trozo", () => {
      const giant = padTo(expected[10] as Buffer, 5000);
      const stream = Buffer.concat([expected[0] as Buffer, giant, expected[11] as Buffer, expected[12] as Buffer, AUD]);
      const run = splitterOf(MAX);
      let peak = 0;
      for (const piece of chunks(stream, CHUNK)) {
        run.splitter.push(piece);
        peak = Math.max(peak, run.splitter.buffered);
      }
      expect(run.lost.count).toBe(1);
      expect(datas(run.units)).toEqual([expected[0], expected[11], expected[12]]);
      expect(peak).toBeLessThanOrEqual(MAX + CHUNK);
    });

    it("también con la unidad gigante entera en un solo trozo", () => {
      const giant = padTo(expected[10] as Buffer, 5000);
      const run = splitterOf(MAX);
      run.splitter.push(Buffer.concat([expected[0] as Buffer, giant, expected[11] as Buffer, AUD]));
      expect(run.lost.count).toBe(1);
      expect(datas(run.units)).toEqual([expected[0], expected[11]]);
    });

    it("dos gigantes seguidas avisan dos veces, una por cada una", () => {
      const giant = padTo(expected[10] as Buffer, 3000);
      const run = splitterOf(MAX);
      for (const piece of chunks(Buffer.concat([expected[0] as Buffer, giant, giant, expected[1] as Buffer, AUD]), 250)) {
        run.splitter.push(piece);
      }
      expect(run.lost.count).toBe(2);
      expect(datas(run.units)).toEqual([expected[0], expected[1]]);
    });

    it("la gigante a medio llegar y luego un AUD: no hay segundo aviso", () => {
      const run = splitterOf(MAX);
      run.splitter.push(expected[0] as Buffer);
      run.splitter.push(Buffer.concat([AUD, Buffer.from([0, 0, 1, 0x0c]), Buffer.alloc(2000, 0x55)]));
      expect(run.lost.count).toBe(1);
      run.splitter.push(expected[1] as Buffer);
      expect(run.lost.count).toBe(1);
      expect(datas(run.units)).toEqual([expected[0]]);
      run.splitter.push(AUD);
      expect(datas(run.units)).toEqual([expected[0], expected[1]]);
    });

    it("una unidad de exactamente maxUnit bytes pasa; una de maxUnit + 1 se pierde", () => {
      const exact = padTo(expected[10] as Buffer, MAX);
      const over = padTo(expected[10] as Buffer, MAX + 1);
      const ok = splitterOf(MAX);
      ok.splitter.push(Buffer.concat([exact, expected[1] as Buffer]));
      expect(ok.lost.count).toBe(0);
      expect(ok.units).toHaveLength(1);
      expect(ok.units[0]?.data.length).toBe(MAX);
      const bad = splitterOf(MAX);
      bad.splitter.push(Buffer.concat([over, expected[1] as Buffer]));
      expect(bad.lost.count).toBe(1);
      expect(bad.units).toHaveLength(0);
    });

    // Bug en src/h264.ts: `push` compara pending.length con maxUnit sin descontar los
    // bytes del código de inicio del AUD que ya empezó a llegar (hasta 4), así que una
    // unidad de maxUnit-3..maxUnit bytes se da por perdida si el trozo termina justo
    // después del 00 00 00 01 del siguiente AUD.
    it("una unidad de exactamente maxUnit no se pierde si el trozo termina en el código de inicio del AUD que sigue", () => {
      const exact = padTo(expected[10] as Buffer, MAX);
      const run = splitterOf(MAX);
      run.splitter.push(Buffer.concat([exact, Buffer.from([0, 0, 0, 1])]));
      run.splitter.push(Buffer.from([0x09, 0x10]));
      expect(run.lost.count).toBe(0);
      expect(run.units).toHaveLength(1);
    });
  });

  it("un buffer vacío no cambia nada", () => {
    const run = splitterOf();
    run.splitter.push(Buffer.alloc(0));
    run.splitter.push(expected[0] as Buffer);
    run.splitter.push(Buffer.alloc(0));
    run.splitter.push(AUD);
    expect(datas(run.units)).toEqual([expected[0]]);
  });

  it("onLost es opcional", () => {
    const units: AccessUnit[] = [];
    const splitter = new AnnexBSplitter(100, (unit) => units.push(unit));
    expect(() => splitter.push(Buffer.concat([padTo(expected[10] as Buffer, 2000), AUD]))).not.toThrow();
    expect(units).toHaveLength(0);
  });
});

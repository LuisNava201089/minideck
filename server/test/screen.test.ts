// Espejo de pantalla: unidad (corte de JPEG, validación, comandos, config) e
// integración con sockets reales en 127.0.0.1 y un ffmpeg falso. No se usa el
// ffmpeg real ni se captura la pantalla.
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_FILE, loadOrCreateConfig } from "../src/config.ts";
import { FRAME_JPEG, MAX_PAYLOAD, encodeFrame } from "../src/framing.ts";
import { createLinuxPlatform } from "../src/platform/linux.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import { ScreenError } from "../src/platform/screen.ts";
import type { ScreenBackend } from "../src/platform/screen.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { createWindowsScreen, h264Level, mjpegQscale, parseProbe } from "../src/platform/windows-screen.ts";
import type { ProbeResult } from "../src/platform/windows-screen.ts";
import { JpegSplitter, jpegSize, parseScreenRequest } from "../src/screen.ts";
import { fakeJpeg, readFakeJpeg } from "./fixtures/fake-jpeg.ts";
import { newToken, sleep, startServer, until } from "./helpers.ts";
import { MISSING_EXECUTABLE, TWO_MONITORS, loginScreen, openScreenClient, pidAlive, startRig } from "./screen-helpers.ts";
import type { Rig, ScreenClient } from "./screen-helpers.ts";

// ---------------------------------------------------------------- unidad

/** Parte `bytes` en trozos de `size` bytes. */
function chunks(bytes: Buffer, size: number): Buffer[] {
  const out: Buffer[] = [];
  for (let at = 0; at < bytes.length; at += size) out.push(bytes.subarray(at, at + size));
  return out;
}

function splitterOf(maxFrame: number): { splitter: JpegSplitter; frames: Buffer[] } {
  const frames: Buffer[] = [];
  return { splitter: new JpegSplitter(maxFrame, (jpeg) => frames.push(jpeg)), frames };
}

const seqOf = (jpeg: Buffer): number => readFakeJpeg(jpeg)?.seq ?? -1;

describe("JpegSplitter", () => {
  it("dos JPEG en un solo chunk salen como dos imágenes", () => {
    const { splitter, frames } = splitterOf(MAX_PAYLOAD);
    const a = fakeJpeg({ monitor: 0, seq: 1, width: 64, height: 48 }, 300);
    const b = fakeJpeg({ monitor: 0, seq: 2, width: 64, height: 48 }, 500);
    splitter.push(Buffer.concat([a, b]));
    expect(frames).toEqual([a, b]);
    expect(splitter.buffered).toBe(0);
  });

  it("un JPEG que llega byte a byte sale entero y una sola vez", () => {
    const { splitter, frames } = splitterOf(MAX_PAYLOAD);
    const jpeg = fakeJpeg({ monitor: 1, seq: 7, width: 64, height: 48 }, 200);
    for (const piece of chunks(jpeg, 1)) splitter.push(piece);
    expect(frames).toEqual([jpeg]);
  });

  it("la basura antes del inicio se descarta (también la que trae algún FF suelto)", () => {
    const { splitter, frames } = splitterOf(MAX_PAYLOAD);
    const jpeg = fakeJpeg({ monitor: 0, seq: 3, width: 64, height: 48 }, 200);
    splitter.push(Buffer.concat([Buffer.alloc(50, 0x55), Buffer.from([0xff, 0xd8, 0x00, 0xff, 0xd9]), jpeg]));
    expect(frames).toEqual([jpeg]);
  });

  it("el marcador de inicio o de fin partido entre chunks no se pierde (todos los cortes posibles)", () => {
    const jpeg = fakeJpeg({ monitor: 0, seq: 4, width: 64, height: 48 }, 120);
    for (const junk of [0, 1, 2, 3]) {
      const stream = Buffer.concat([Buffer.alloc(junk, 0x55), jpeg]);
      for (let cut = 1; cut < stream.length; cut++) {
        const { splitter, frames } = splitterOf(MAX_PAYLOAD);
        splitter.push(stream.subarray(0, cut));
        splitter.push(stream.subarray(cut));
        expect(frames, `junk=${junk} corte=${cut}`).toEqual([jpeg]);
      }
    }
  });

  it("un frame mayor que el tope se descarta y el siguiente válido sale", () => {
    const { splitter, frames } = splitterOf(1000);
    const big = fakeJpeg({ monitor: 0, seq: 1, width: 64, height: 48 }, 5000);
    const small = fakeJpeg({ monitor: 0, seq: 2, width: 64, height: 48 }, 400);
    splitter.push(Buffer.concat([big, small]));
    expect(frames.map(seqOf)).toEqual([2]);

    // Lo mismo si el grande llega en trozos y sin su fin a la vista.
    const second = splitterOf(1000);
    for (const piece of chunks(Buffer.concat([big, small]), 333)) second.splitter.push(piece);
    expect(second.frames.map(seqOf)).toEqual([2]);
  });

  it("buffered nunca pasa de tope + tamaño del chunk aunque llegue basura infinita sin fin", () => {
    const max = 1000;
    const piece = 4096;
    const { splitter, frames } = splitterOf(max);
    // Un inicio válido y después relleno sin ningún marcador de fin.
    splitter.push(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(piece, 0x2a)]));
    for (let i = 0; i < 200; i++) {
      splitter.push(Buffer.alloc(piece, 0x2a));
      expect(splitter.buffered).toBeLessThanOrEqual(max + piece);
    }
    expect(frames).toEqual([]);
    // Y sin ni siquiera inicio: solo quedan los últimos bytes.
    const idle = splitterOf(max);
    for (let i = 0; i < 50; i++) {
      idle.splitter.push(Buffer.alloc(piece, 0x55));
      expect(idle.splitter.buffered).toBeLessThanOrEqual(2);
    }
    // Después de tanta basura, un JPEG bueno sigue saliendo.
    const jpeg = fakeJpeg({ monitor: 0, seq: 9, width: 64, height: 48 }, 200);
    splitter.push(jpeg);
    idle.splitter.push(jpeg);
    expect(idle.frames).toEqual([jpeg]);
  });
});

describe("jpegSize", () => {
  const good = fakeJpeg({ monitor: 0, seq: 0, width: 640, height: 360 }, 200);

  it("lee ancho y alto de un JPEG válido", () => {
    expect(jpegSize(good)).toEqual({ width: 640, height: 360 });
  });

  it("truncado antes de terminar el SOF: null", () => {
    expect(jpegSize(good.subarray(0, 10))).toBeNull();
    expect(jpegSize(good.subarray(0, 3))).toBeNull();
    expect(jpegSize(Buffer.alloc(0))).toBeNull();
  });

  it("sin SOF (llega la imagen comprimida sin cabecera): null", () => {
    const noSof = Buffer.from([0xff, 0xd8, 0xff, 0xfe, 0x00, 0x04, 0x61, 0x62, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]);
    expect(jpegSize(noSof)).toBeNull();
  });

  it("bytes al azar: null", () => {
    expect(jpegSize(Buffer.alloc(64, 0x41))).toBeNull();
    const random = randomBytes(256);
    random[0] = 0x00;
    expect(jpegSize(random)).toBeNull();
  });
});

describe("parseScreenRequest", () => {
  it("sin nada: monitor 0 y sin fps ni quality (los pone el servidor)", () => {
    expect(parseScreenRequest({})).toEqual({ monitor: 0 });
    expect(parseScreenRequest({ action: "start" })).toEqual({ monitor: 0 });
  });

  it("acepta valores buenos tal cual", () => {
    expect(parseScreenRequest({ monitor: 15, fps: 20, quality: 50 })).toEqual({ monitor: 15, fps: 20, quality: 50 });
  });

  it("acota fps a 1..30 y quality a 1..100, redondeando", () => {
    expect(parseScreenRequest({ fps: 0 })?.fps).toBe(1);
    expect(parseScreenRequest({ fps: -5 })?.fps).toBe(1);
    expect(parseScreenRequest({ fps: 999 })?.fps).toBe(30);
    expect(parseScreenRequest({ fps: 14.6 })?.fps).toBe(15);
    expect(parseScreenRequest({ quality: 0 })?.quality).toBe(1);
    expect(parseScreenRequest({ quality: 500 })?.quality).toBe(100);
    expect(parseScreenRequest({ quality: 55.4 })?.quality).toBe(55);
  });

  it("tipos o valores inválidos: null", () => {
    const bad: Record<string, unknown>[] = [
      { monitor: "0" },
      { monitor: null },
      { monitor: Number.NaN },
      { monitor: Number.POSITIVE_INFINITY },
      { monitor: -1 },
      { monitor: 1.5 },
      { monitor: 16 },
      { fps: "10" },
      { fps: Number.NaN },
      { fps: Number.POSITIVE_INFINITY },
      { fps: null },
      { quality: "80" },
      { quality: Number.NaN },
      { quality: Number.NEGATIVE_INFINITY },
    ];
    for (const msg of bad) expect(parseScreenRequest(msg), JSON.stringify(msg)).toBeNull();
  });
});

describe("windows-screen: mjpegQscale y parseProbe", () => {
  it("mjpegQscale: 1 es 31, 100 es 2 y nunca sube con la calidad", () => {
    expect(mjpegQscale(1)).toBe(31);
    expect(mjpegQscale(100)).toBe(2);
    let previous = Number.POSITIVE_INFINITY;
    for (let q = 1; q <= 100; q++) {
      const scale = mjpegQscale(q);
      expect(scale).toBeLessThanOrEqual(previous);
      expect(scale).toBeGreaterThanOrEqual(2);
      expect(scale).toBeLessThanOrEqual(31);
      previous = scale;
    }
    // Fuera de rango se acota.
    expect(mjpegQscale(0)).toBe(31);
    expect(mjpegQscale(500)).toBe(2);
  });

  it("parseProbe saca la resolución de la línea de stream", () => {
    const line = "  Stream #0:0: Video: wrapped_avframe, d3d11, 2560x1440 [SAR 1:1 DAR 16:9], 1 fps";
    expect(parseProbe(`ffmpeg version x\n${line}\nOutput #0`)).toEqual({ width: 2560, height: 1440 });
  });

  it("parseProbe con un texto de error: null", () => {
    expect(parseProbe("Error opening input: Invalid argument\nError opening input files")).toBeNull();
    expect(parseProbe("  Stream #0:0: Video: wrapped_avframe, d3d11, 1 fps")).toBeNull();
    expect(parseProbe("")).toBeNull();
  });
});

describe("createWindowsScreen con run falso", () => {
  const STREAM = (w: number, h: number): string =>
    `  Stream #0:0: Video: wrapped_avframe, d3d11, ${w}x${h} [SAR 1:1 DAR 16:9], 1 fps`;

  /** ffmpeg falso: las salidas 0..(n-1) existen. */
  function probeWith(outputs: [number, number][]) {
    const calls: { command: string; args: string[] }[] = [];
    const run = (command: string, args: string[]): Promise<ProbeResult> => {
      calls.push({ command, args });
      const index = Number(/output_idx=(\d+)/.exec(args.join(" "))?.[1]);
      const size = outputs[index];
      return Promise.resolve(
        size ? { outcome: "ok", stderr: STREAM(size[0], size[1]) } : { outcome: "failed", stderr: "Error opening input" },
      );
    };
    return { run, calls };
  }

  it("lista 2 monitores y se detiene en el primer índice que falla", async () => {
    const { run, calls } = probeWith([
      [1920, 1080],
      [2560, 1440],
    ]);
    const backend = createWindowsScreen({ ffmpegPath: "ffmpeg", run });
    expect(await backend.listMonitors()).toEqual([
      { index: 0, name: "Pantalla 1", width: 1920, height: 1080 },
      { index: 1, name: "Pantalla 2", width: 2560, height: 1440 },
    ]);
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.command).toBe("ffmpeg");
      expect(Array.isArray(call.args)).toBe(true);
    }
  });

  it("ffmpeg que no existe: ScreenError ffmpeg_missing", async () => {
    const backend = createWindowsScreen({ ffmpegPath: "ffmpeg", run: () => Promise.resolve({ outcome: "missing", stderr: "" }) });
    const err = await backend.listMonitors().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScreenError);
    expect((err as ScreenError).code).toBe("ffmpeg_missing");
  });

  it("falla el índice 0: ScreenError capture_failed", async () => {
    const { run } = probeWith([]);
    const backend = createWindowsScreen({ ffmpegPath: "ffmpeg", run });
    const err = await backend.listMonitors().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScreenError);
    expect((err as ScreenError).code).toBe("capture_failed");
  });

  it("la primera pantalla se reintenta una vez: un fallo pasajero no deja la lista vacía", async () => {
    let calls = 0;
    const run = (): Promise<ProbeResult> => {
      calls++;
      // Falla el primer intento del índice 0; después existe solo esa pantalla.
      return Promise.resolve(
        calls === 2 ? { outcome: "ok", stderr: STREAM(1920, 1080) } : { outcome: "failed", stderr: "Error opening input" },
      );
    };
    const backend = createWindowsScreen({ ffmpegPath: "ffmpeg", run });
    expect(await backend.listMonitors()).toEqual([{ index: 0, name: "Pantalla 1", width: 1920, height: 1080 }]);
    // 0 (falla), 0 (ok), 1 (falla y no se reintenta).
    expect(calls).toBe(3);
  });

  it("captureCommand lleva el monitor y los fps, y es un array (nunca pasa por shell)", () => {
    const backend = createWindowsScreen({ ffmpegPath: "ffmpeg", run: () => Promise.resolve({ outcome: "ok", stderr: "" }) });
    const { command, args } = backend.captureCommand({ monitor: 1, fps: 20, quality: 70, maxWidth: 1024, maxHeight: 768 });
    expect(command).toBe("ffmpeg");
    expect(Array.isArray(args)).toBe(true);
    expect(args).toContain("ddagrab=output_idx=1:framerate=20");
    expect(args[args.indexOf("-q:v") + 1]).toBe(String(mjpegQscale(70)));
    for (const arg of args) expect(typeof arg).toBe("string");
  });

  it("una ruta con espacios o metacaracteres sigue siendo UN solo comando", () => {
    const odd = "mi ffmpeg; calc & echo";
    const backend = createWindowsScreen({ ffmpegPath: odd, run: () => Promise.resolve({ outcome: "ok", stderr: "" }) });
    const { command, args } = backend.captureCommand({ monitor: 0, fps: 15, quality: 80, maxWidth: 1024, maxHeight: 768 });
    expect(command).toBe(odd);
    expect(args.some((arg) => arg.includes(odd))).toBe(false);
  });
});

describe("macOS y Linux: sin espejo", () => {
  for (const [name, platform] of [
    ["macOS", createMacosPlatform()],
    ["Linux", createLinuxPlatform()],
  ] as const) {
    it(`${name}: listMonitors rechaza con screen_unsupported y captureCommand lanza`, async () => {
      const backend: ScreenBackend = platform.createScreen({ ffmpegPath: "ffmpeg" });
      const err = await backend.listMonitors().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ScreenError);
      expect((err as ScreenError).code).toBe("screen_unsupported");
      let thrown: unknown;
      try {
        backend.captureCommand({ monitor: 0, fps: 15, quality: 80, maxWidth: 1024, maxHeight: 768 });
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(ScreenError);
      expect((thrown as ScreenError).code).toBe("screen_unsupported");
    });
  }
});

// ---------------------------------------------------------------- config

describe("config: allowScreen y screen", () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const platform = createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    runSync: () => ({ status: 0 }),
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
  });

  /** Carpeta con un config.local.json que tiene `extra` además del token. */
  function dirWith(extra: Record<string, unknown>): string {
    const dir = mkdtempSync(join(tmpdir(), "minideck-screen-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ token: newToken(), ...extra }));
    return dir;
  }
  const load = (extra: Record<string, unknown>) => loadOrCreateConfig(dirWith(extra), platform).config;

  it("un archivo nuevo trae allowScreen true y los ajustes por defecto", () => {
    const dir = mkdtempSync(join(tmpdir(), "minideck-screen-"));
    tempDirs.push(dir);
    const { config, created } = loadOrCreateConfig(dir, platform);
    expect(created).toBe(true);
    expect(config.allowScreen).toBe(true);
    const written = JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8")) as Record<string, unknown>;
    expect(written.allowScreen).toBe(true);
    expect(written.screen).toEqual({ fps: 15, quality: 80, ffmpegPath: "ffmpeg", h264: { width: 1440, height: 1080, fps: 30 } });
  });

  it("sin el campo allowScreen: true; con false: false", () => {
    expect(load({}).allowScreen).toBe(true);
    expect(load({ allowScreen: true }).allowScreen).toBe(true);
    expect(load({ allowScreen: false }).allowScreen).toBe(false);
  });

  it('"false" entre comillas (u otro tipo) es un error que nombra allowScreen', () => {
    for (const value of ["false", 0, null, 1]) {
      expect(() => load({ allowScreen: value }), JSON.stringify(value)).toThrow(/allowScreen/);
    }
  });

  it("screen.fps fuera de 1..30, no entero o de otro tipo: error que nombra screen.fps", () => {
    for (const fps of [0, 31, 1.5, "15"]) expect(() => load({ screen: { fps } }), String(fps)).toThrow(/screen\.fps/);
    expect(load({ screen: { fps: 30 } }).screen.fps).toBe(30);
    expect(load({ screen: { fps: 1 } }).screen.fps).toBe(1);
  });

  it("screen.quality fuera de 1..100: error que nombra screen.quality", () => {
    for (const quality of [0, 101, 50.5]) expect(() => load({ screen: { quality } }), String(quality)).toThrow(/screen\.quality/);
    expect(load({ screen: { quality: 100 } }).screen.quality).toBe(100);
  });

  it("screen.ffmpegPath vacío o de otro tipo: error que nombra screen.ffmpegPath", () => {
    for (const ffmpegPath of ["", 7, null]) {
      expect(() => load({ screen: { ffmpegPath } }), String(ffmpegPath)).toThrow(/screen\.ffmpegPath/);
    }
    expect(load({ screen: { ffmpegPath: "mi-ffmpeg" } }).screen.ffmpegPath).toBe("mi-ffmpeg");
  });

  it("el mensaje de error nunca incluye el valor de ffmpegPath", () => {
    for (const ffmpegPath of ["VALOR-SECRETO-".repeat(100), 123456789, { x: "VALOR-SECRETO" }]) {
      let message = "";
      try {
        load({ screen: { ffmpegPath } });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toMatch(/screen\.ffmpegPath/);
      expect(message).not.toContain("VALOR-SECRETO");
      expect(message).not.toContain("123456789");
    }
  });

  it("screen que no es un objeto: error", () => {
    expect(() => load({ screen: "x" })).toThrow(/screen/);
    expect(() => load({ screen: [] })).toThrow(/screen/);
  });
});

// ---------------------------------------------------------------- integración

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

/** Manda start y devuelve el primer screenState. */
async function startWatching(client: ScreenClient, request: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  client.sendJson({ type: "screen", action: "start", ...request });
  const state = await client.nextJsonOfType("screenState");
  if (!state) throw new Error("la conexión se cerró sin screenState");
  return state;
}

/** Espera a que el cliente haya recibido al menos `count` JPEG. */
const untilJpegs = (client: ScreenClient, count: number, ms = 5000): Promise<void> =>
  until(() => client.jpegCount >= count, ms);

/** Todos los pid lanzados terminaron. */
const allDead = (r: Rig): boolean => r.spawned.every((pid) => !pidAlive(pid));

describe("espejo: protocolo con sockets reales", () => {
  it("binario mezclado con JSON: ping y press siguen andando y los JPEG llegan enteros y en orden", async () => {
    rig = await startRig({ backend: { fps: 30, size: 4096 } });
    const client = await rig.connect();
    const state = await startWatching(client);
    expect(state).toMatchObject({ type: "screenState", active: true, monitor: 0, fps: 15, quality: 80 });
    await untilJpegs(client, 3);

    for (let i = 0; i < 15; i++) {
      client.sendJson({ type: "ping" });
      expect(await client.nextJsonOfType("pong")).toMatchObject({ type: "pong" });
      client.sendJson({ type: "press", id: "copiar" });
      expect(await client.nextJsonOfType("result")).toEqual({ type: "result", id: "copiar", ok: true });
      await sleep(10);
    }
    await untilJpegs(client, 20);

    let previous = -1;
    for (const jpeg of client.jpegs) {
      expect(jpeg.monitor).toBe(0);
      expect(jpeg.size).toBe(4096);
      expect(jpeg.seq).toBeGreaterThan(previous);
      previous = jpeg.seq;
    }
    expect(client.maxJpegSize).toBeLessThanOrEqual(MAX_PAYLOAD);
  });

  it("los JPEG y screenState solo llegan a quien pidió start; sin autenticar no arranca nada", async () => {
    rig = await startRig();
    const watcher = await rig.connect();
    const other = await rig.connect();
    await startWatching(watcher);
    await untilJpegs(watcher, 10);

    other.sendJson({ type: "ping" });
    expect(await other.nextJsonOfType("pong")).toMatchObject({ type: "pong" });
    expect(other.jpegCount).toBe(0);
    expect(other.events.filter((e) => e.kind === "json" && e.msg.type === "screenState")).toEqual([]);
    expect(other.jsonCount).toBe(2); // welcome + pong

    expect(rig.hub.activePids).toHaveLength(1); // solo el del cliente que lo pidió
    expect(rig.spawned).toHaveLength(1);
  });

  it("sin autenticar: screen start no lanza ningún proceso", async () => {
    rig = await startRig();
    const stranger = await openScreenClient(rig.harness.port);
    stranger.sendJson({ type: "screen", action: "start" });
    expect(await stranger.nextJson()).toEqual({ type: "error", error: "auth_failed" });
    await stranger.closed;
    expect(rig.hub.activePids).toEqual([]);
    expect(rig.spawned).toEqual([]);
  });

  it("start lanza un proceso, stop lo mata y no llegan más JPEG; otro start lanza otro", async () => {
    rig = await startRig();
    const client = await rig.connect();
    expect(await startWatching(client)).toMatchObject({ active: true, monitor: 0 });
    await until(() => rig!.hub.activePids.length === 1);
    const first = rig.hub.activePids[0]!;
    expect(pidAlive(first)).toBe(true);
    await untilJpegs(client, 3);

    client.sendJson({ type: "screen", action: "stop" });
    expect(await client.nextJsonWhere((m) => m.type === "screenState" && m.active === false)).toMatchObject({
      active: false,
      monitor: null,
    });
    await until(() => !pidAlive(first));
    expect(rig.hub.activePids).toEqual([]);
    const seen = client.jpegCount;
    await sleep(250);
    expect(client.jpegCount).toBe(seen);

    expect(await startWatching(client)).toMatchObject({ active: true });
    await until(() => rig!.hub.activePids.length === 1);
    const second = rig.hub.activePids[0]!;
    expect(second).not.toBe(first);
    expect(pidAlive(second)).toBe(true);
    await untilJpegs(client, seen + 3);
  });

  it("dos clientes en el mismo monitor comparten un proceso; muere con el último y el segundo hereda fps y calidad", async () => {
    rig = await startRig();
    const a = await rig.connect();
    const b = await rig.connect();
    expect(await startWatching(a, { fps: 10, quality: 50 })).toMatchObject({ active: true, fps: 10, quality: 50 });
    expect(await startWatching(b, { fps: 25, quality: 90 })).toMatchObject({ active: true, fps: 10, quality: 50 });
    expect(rig.hub.activePids).toHaveLength(1);
    expect(rig.spawned).toHaveLength(1);
    const pid = rig.hub.activePids[0]!;
    await untilJpegs(a, 3);
    await untilJpegs(b, 3);

    a.destroy();
    await a.closed;
    // Se va uno: sigue vivo y el otro sigue recibiendo.
    const before = b.jpegCount;
    await untilJpegs(b, before + 3);
    expect(pidAlive(pid)).toBe(true);
    expect(rig.hub.activePids).toEqual([pid]);

    b.destroy();
    await until(() => !pidAlive(pid));
    expect(rig.hub.activePids).toEqual([]);
  });

  it("dos clientes en monitores distintos: dos procesos y cada uno recibe solo lo suyo", async () => {
    rig = await startRig();
    const a = await rig.connect();
    const b = await rig.connect();
    await startWatching(a, { monitor: 0 });
    await startWatching(b, { monitor: 1 });
    expect(rig.hub.activePids).toHaveLength(2);
    await untilJpegs(a, 5);
    await untilJpegs(b, 5);
    expect(new Set(a.jpegs.map((j) => j.monitor))).toEqual(new Set([0]));
    expect(new Set(b.jpegs.map((j) => j.monitor))).toEqual(new Set([1]));
  });

  it("cambio de monitor en caliente: muere el del 0, nace el del 1 y no llega más del 0", async () => {
    rig = await startRig();
    const client = await rig.connect();
    await startWatching(client, { monitor: 0 });
    await untilJpegs(client, 3);
    const zero = rig.hub.activePids[0]!;

    client.sendJson({ type: "screen", action: "start", monitor: 1 });
    await client.nextJsonWhere((m) => m.type === "screenState" && m.monitor === 1);
    await until(() => !pidAlive(zero));
    expect(rig.hub.activePids).toHaveLength(1);
    expect(rig.hub.activePids[0]).not.toBe(zero);
    expect(rig.hub.activeMonitors).toEqual([1]);

    const mark = client.events.findIndex((e) => e.kind === "json" && e.msg.type === "screenState" && e.msg.monitor === 1);
    expect(mark).toBeGreaterThan(0);
    await until(() => client.jpegs.some((j) => j.monitor === 1));
    const after = client.events.slice(mark + 1).filter((e) => e.kind === "jpeg");
    expect(after.length).toBeGreaterThan(0);
    for (const event of after) expect(event.kind === "jpeg" && event.info?.monitor).toBe(1);
  });

  it("segundo screenState con el tamaño real cuando llega el primer JPEG", async () => {
    rig = await startRig();
    const client = await rig.connect();
    const first = await startWatching(client);
    expect(first).toMatchObject({ width: 0, height: 0 });
    expect(await client.nextJsonWhere((m) => m.type === "screenState" && m.width === 640)).toMatchObject({
      active: true,
      width: 640,
      height: 360,
    });
  });
});

describe("espejo: cliente lento", () => {
  it("un cliente que lee a ~200 KB/s no frena el ping (PONG_LENTO_MS) y la memoria pendiente no crece", async () => {
    const FRAME = 60_000;
    rig = await startRig({ backend: { fps: 15, size: FRAME } });
    const serverSide: Socket[] = [];
    rig.harness.server.on("connection", (socket: Socket) => serverSide.push(socket));

    // --- lector lento
    const slow = await rig.connect();
    await startWatching(slow);
    await untilJpegs(slow, 2);
    slow.setReadRate(200 * 1024);
    await sleep(3000);

    const pongs: number[] = [];
    for (let i = 0; i < 3; i++) {
      const sentAt = performance.now();
      slow.sendJson({ type: "ping" });
      expect(await slow.nextJsonOfType("pong")).toMatchObject({ type: "pong" });
      pongs.push(Math.round(performance.now() - sentAt));
      await sleep(800);
    }
    console.log(`PONG_LENTO_MS=${pongs.join(",")}`);
    for (const ms of pongs) expect(ms).toBeLessThan(5000);
    slow.destroy();
    await slow.closed;

    // --- el que no lee nada
    const mute = await rig.connect();
    const side = serverSide[serverSide.length - 1]!;
    await startWatching(mute);
    await untilJpegs(mute, 3);
    const lastBefore = mute.jpegs[mute.jpegs.length - 1]!.seq;
    mute.pause();
    let worst = 0;
    const stop = Date.now() + 3000;
    while (Date.now() < stop) {
      worst = Math.max(worst, side.writableLength);
      await sleep(20);
    }
    console.log(`PENDIENTE_MAX_BYTES=${worst}`);
    expect(worst).toBeLessThanOrEqual(FRAME + 5 + 1024);

    // Vuelve a leer: lo guardado sale primero; después tiene que haber un salto grande de seq.
    const countAtResume = mute.jpegCount;
    mute.resume();
    await until(() => mute.jpegs.some((j) => j.seq > lastBefore + 30), 8000);
    const seqs = mute.jpegs.map((j) => j.seq);
    let bigGap = 0;
    for (let i = 1; i < seqs.length; i++) bigGap = Math.max(bigGap, seqs[i]! - seqs[i - 1]!);
    console.log(`SALTO_MAX_SEQ=${bigGap} recibidos_tras_reanudar=${mute.jpegCount - countAtResume}`);
    expect(bigGap).toBeGreaterThan(10);
    // Los frames nunca se desordenan ni se repiten.
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBeGreaterThan(seqs[i - 1]!);
  }, 40_000);
});

describe("espejo: ffmpeg falso", () => {
  it("ffmpeg inexistente: ffmpeg_missing, el servidor sigue y otro start vuelve a responder", async () => {
    rig = await startRig({ backend: { missing: true } });
    const client = await rig.connect();
    client.sendJson({ type: "screen", action: "start" });
    expect(await client.nextJsonWhere((m) => m.type === "screenState" && m.error !== undefined)).toMatchObject({
      active: false,
      error: "ffmpeg_missing",
    });
    expect(rig.hub.activePids).toEqual([]);
    client.sendJson({ type: "ping" });
    expect(await client.nextJsonOfType("pong")).toMatchObject({ type: "pong" });

    client.sendJson({ type: "screen", action: "start" });
    expect(await client.nextJsonWhere((m) => m.type === "screenState" && m.error !== undefined)).toMatchObject({
      error: "ffmpeg_missing",
    });
    expect(MISSING_EXECUTABLE).not.toMatch(/[\\/]/);
  });

  it("ffmpeg que muere: capture_failed, el cliente recibió lo previo y un start posterior relanza", async () => {
    rig = await startRig({ backend: { mode: "die", fps: 30, extraArgs: ["--die-after", "5"] } });
    const client = await rig.connect();
    client.sendJson({ type: "screen", action: "start" });
    const failed = await client.nextJsonWhere((m) => m.type === "screenState" && m.error !== undefined);
    expect(failed).toMatchObject({ active: false, error: "capture_failed" });
    expect(client.jpegCount).toBeGreaterThanOrEqual(3);
    await until(() => rig!.hub.activePids.length === 0);
    await until(() => allDead(rig!));

    const before = rig.spawned.length;
    client.sendJson({ type: "screen", action: "start" });
    await until(() => rig!.spawned.length === before + 1);
    expect(rig.spawned).toHaveLength(before + 1);
  });
});

describe("espejo: lista de monitores", () => {
  it("list responde la lista y dos list seguidos sondean una sola vez", async () => {
    rig = await startRig();
    const client = await rig.connect();
    client.sendJson({ type: "screen", action: "list" });
    expect(await client.nextJsonOfType("screenList")).toEqual({ type: "screenList", monitors: TWO_MONITORS });
    client.sendJson({ type: "screen", action: "list" });
    expect(await client.nextJsonOfType("screenList")).toEqual({ type: "screenList", monitors: TWO_MONITORS });
    expect(rig.backend.listCalls).toBe(1);
  });

  it("refresh:true vuelve a sondear", async () => {
    rig = await startRig();
    const client = await rig.connect();
    client.sendJson({ type: "screen", action: "list" });
    await client.nextJsonOfType("screenList");
    client.sendJson({ type: "screen", action: "list", refresh: true });
    await client.nextJsonOfType("screenList");
    expect(rig.backend.listCalls).toBe(2);
    // Solo el booleano true cuenta.
    client.sendJson({ type: "screen", action: "list", refresh: "true" });
    await client.nextJsonOfType("screenList");
    expect(rig.backend.listCalls).toBe(2);
  });

  it("start a un monitor que no está en la lista ya sondeada: no_monitor y nada se lanza", async () => {
    rig = await startRig();
    const client = await rig.connect();
    client.sendJson({ type: "screen", action: "list" });
    await client.nextJsonOfType("screenList");
    expect(await startWatching(client, { monitor: 5 })).toMatchObject({ active: false, error: "no_monitor" });
    expect(rig.spawned).toEqual([]);
    expect(await startWatching(client, { monitor: 1 })).toMatchObject({ active: true, monitor: 1 });
  });

  it("error del backend: screenList con monitors vacío y error", async () => {
    rig = await startRig({ backend: { listError: new ScreenError("ffmpeg_missing", "no se encontró ffmpeg") } });
    const client = await rig.connect();
    client.sendJson({ type: "screen", action: "list" });
    expect(await client.nextJsonOfType("screenList")).toEqual({ type: "screenList", monitors: [], error: "ffmpeg_missing" });

    // Un error cualquiera sale como capture_failed y no filtra su texto.
    const other = await startRig({ backend: { listError: new Error("C:\\ruta\\secreta falló") } });
    const second = await other.connect();
    second.sendJson({ type: "screen", action: "list", refresh: true });
    const answer = await second.nextJsonOfType("screenList");
    await other.close();
    expect(answer).toEqual({ type: "screenList", monitors: [], error: "capture_failed" });
  });
});

describe("espejo: desactivado", () => {
  it("sin screen en el servidor, start y list responden screen_disabled", async () => {
    const harness = await startServer();
    const client = await loginScreen(harness.port, harness.token);
    client.sendJson({ type: "screen", action: "start" });
    expect(await client.nextJsonOfType("screenState")).toMatchObject({ active: false, error: "screen_disabled" });
    client.sendJson({ type: "screen", action: "list" });
    expect(await client.nextJsonOfType("screenList")).toEqual({ type: "screenList", monitors: [], error: "screen_disabled" });
    client.destroy();
    await harness.close();
  });
});

describe("espejo: adversarial", () => {
  it("start y desconexión en el mismo tick (x20): ningún proceso queda vivo", async () => {
    rig = await startRig();
    for (let i = 0; i < 20; i++) {
      const client = await rig.connect();
      client.sendJson({ type: "screen", action: "start", monitor: i % 2 });
      client.destroy();
    }
    await until(() => rig!.hub.activePids.length === 0, 8000);
    await until(() => allDead(rig!), 8000);
    expect(rig.hub.activePids).toEqual([]);
  }, 30_000);

  it("50 start seguidos al mismo monitor: un solo proceso", async () => {
    rig = await startRig();
    const client = await rig.connect();
    for (let i = 0; i < 50; i++) client.sendJson({ type: "screen", action: "start", monitor: 0 });
    client.sendJson({ type: "ping" });
    await client.nextJsonOfType("pong");
    expect(rig.spawned).toHaveLength(1);
    expect(rig.hub.activePids).toHaveLength(1);
    const states = client.events.filter((e) => e.kind === "json" && e.msg.type === "screenState");
    expect(states.length).toBeGreaterThanOrEqual(50);
  });

  it("alternar monitor 0/1 50 veces: al final exactamente un proceso vivo", async () => {
    rig = await startRig();
    const client = await rig.connect();
    for (let i = 0; i < 50; i++) client.sendJson({ type: "screen", action: "start", monitor: i % 2 });
    client.sendJson({ type: "ping" });
    await client.nextJsonOfType("pong");
    expect(rig.hub.activePids).toHaveLength(1);
    const keeper = rig.hub.activePids[0]!;
    await until(() => rig!.spawned.filter(pidAlive).length === 1, 8000);
    expect(pidAlive(keeper)).toBe(true);
    expect(rig.spawned.filter((pid) => pid !== keeper).every((pid) => !pidAlive(pid))).toBe(true);
    expect(rig.hub.activeMonitors).toEqual([1]);
  }, 30_000);

  it("frame gigante (3 MB): nunca llega más de 1 MB, la conexión sigue y los cuadros normales llegan", async () => {
    rig = await startRig({ backend: { mode: "giant", fps: 30, extraArgs: ["--giant", String(3 * 1024 * 1024)] } });
    const client = await rig.connect();
    await startWatching(client);
    await untilJpegs(client, 3);
    expect(client.maxJpegSize).toBeLessThanOrEqual(MAX_PAYLOAD);
    expect(client.jpegs.every((j) => j.seq >= 1)).toBe(true); // el 0 era el gigante
    client.sendJson({ type: "ping" });
    expect(await client.nextJsonOfType("pong")).toMatchObject({ type: "pong" });
  });

  it("ffmpeg que escribe basura: no llega ningún JPEG y el servidor sigue respondiendo", async () => {
    rig = await startRig({ backend: { mode: "garbage", fps: 30 } });
    const client = await rig.connect();
    await startWatching(client);
    await sleep(300);
    for (let i = 0; i < 3; i++) {
      client.sendJson({ type: "ping" });
      expect(await client.nextJsonOfType("pong")).toMatchObject({ type: "pong" });
    }
    expect(client.jpegCount).toBe(0);
    expect(rig.hub.activePids).toHaveLength(1);
  });

  it("ffmpeg que mezcla basura y JPEG: solo llegan los válidos, en orden", async () => {
    rig = await startRig({ backend: { mode: "mixed", fps: 30 } });
    const client = await rig.connect();
    await startWatching(client);
    await untilJpegs(client, 5);
    let previous = -1;
    for (const event of client.events) {
      if (event.kind !== "jpeg") continue;
      expect(event.info, "llegó un JPEG que no es de los válidos").not.toBeNull();
      expect(event.info!.seq).toBeGreaterThan(previous);
      previous = event.info!.seq;
    }
  });

  it("el cliente manda un frame 0x02: bad_frame, se corta y su ffmpeg muere", async () => {
    rig = await startRig();
    const client = await rig.connect();
    await startWatching(client);
    await untilJpegs(client, 1);
    const pid = rig.hub.activePids[0]!;
    client.sendRaw(encodeFrame(FRAME_JPEG, fakeJpeg({ monitor: 0, seq: 0, width: 64, height: 48 }, 100)));
    expect(await client.nextJsonOfType("error")).toEqual({ type: "error", error: "bad_frame" });
    await client.closed;
    await until(() => !pidAlive(pid));
    expect(rig.hub.activePids).toEqual([]);
  });

  it("action desconocida, sin action o monitor como texto: bad_request y no se lanza nada", async () => {
    rig = await startRig();
    const client = await rig.connect();
    const bad: Record<string, unknown>[] = [
      { type: "screen", action: "explotar" },
      { type: "screen" },
      { type: "screen", action: 7 },
      { type: "screen", action: "start", monitor: "0" },
      { type: "screen", action: "start", monitor: 16 },
      { type: "screen", action: "start", fps: "rápido" },
    ];
    for (const msg of bad) {
      client.sendJson(msg);
      expect(await client.nextJsonOfType("screenState"), JSON.stringify(msg)).toMatchObject({
        active: false,
        error: "bad_request",
      });
    }
    expect(rig.spawned).toEqual([]);
    expect(rig.backend.captureCalls).toBe(0);
  });
});


// ---------------------------------------------------------------- H.264: config y comando

describe("config: screen.h264", () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const platform = createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    runSync: () => ({ status: 0 }),
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
  });
  const load = (h264: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), "minideck-h264-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ token: newToken(), screen: { h264 } }));
    return loadOrCreateConfig(dir, platform).config.screen.h264;
  };

  it("sin screen.h264 salen los valores por defecto (1440x1080 a 30 fps, sin bitrate fijo)", () => {
    const dir = mkdtempSync(join(tmpdir(), "minideck-h264-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ token: newToken() }));
    expect(loadOrCreateConfig(dir, platform).config.screen.h264).toEqual({ width: 1440, height: 1080, fps: 30 });
  });

  it("valores buenos, incluidos los extremos, se aceptan; los que faltan se completan", () => {
    expect(load({ width: 160, height: 4096, fps: 1, bitrateKbps: 1000 })).toEqual({
      width: 160,
      height: 4096,
      fps: 1,
      bitrateKbps: 1000,
    });
    expect(load({ fps: 60, bitrateKbps: 30000 })).toEqual({ width: 1440, height: 1080, fps: 60, bitrateKbps: 30000 });
    expect(load({})).toEqual({ width: 1440, height: 1080, fps: 30 });
  });

  it("width y height: impares, fuera de 160..4096, no enteros o de otro tipo => error que nombra el campo", () => {
    for (const name of ["width", "height"]) {
      for (const value of [159, 158, 4098, 1441, 1080.5, "1440", null, 0, -2]) {
        expect(() => load({ [name]: value }), `${name}=${String(value)}`).toThrow(new RegExp(`screen\\.h264\\.${name}`));
      }
    }
  });

  it("fps fuera de 1..60, no entero o de otro tipo => error que nombra screen.h264.fps", () => {
    for (const fps of [0, 61, 29.5, "30", null]) expect(() => load({ fps }), String(fps)).toThrow(/screen\.h264\.fps/);
  });

  it("bitrateKbps fuera de 1000..30000, no entero o de otro tipo => error que nombra screen.h264.bitrateKbps", () => {
    for (const bitrateKbps of [999, 30001, 8000.5, "8000", null, 0]) {
      expect(() => load({ bitrateKbps }), String(bitrateKbps)).toThrow(/screen\.h264\.bitrateKbps/);
    }
  });

  it("screen.h264 que no es un objeto (texto, lista, null, número) => error que nombra screen.h264", () => {
    for (const value of ["x", [], null, 7, true]) expect(() => load(value), JSON.stringify(value)).toThrow(/screen\.h264/);
  });

  it("el error no incluye el valor recibido", () => {
    let message = "";
    try {
      load({ width: "VALOR-SECRETO" });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/screen\.h264\.width/);
    expect(message).not.toContain("VALOR-SECRETO");
  });
});

describe("windows-screen: h264Level", () => {
  const table: [number, number, number, number, string | null][] = [
    // ancho, alto, fps, kbps, nivel
    [1440, 1080, 30, 8000, "4.0"],
    [1920, 1080, 30, 8000, "4.0"], // 8160 MB x 30 = 244800: justo dentro
    [1920, 1080, 30, 20000, "4.0"], // el tope de bitrate del 4.0 es inclusive
    [1920, 1080, 30, 20001, "4.2"], // pasa el bitrate: sube a 4.2
    [1440, 1080, 60, 12000, "4.2"],
    [1920, 1080, 60, 12000, "4.2"], // 8160 x 60 = 489600 <= 522240
    [1920, 1088, 60, 12000, "4.2"], // 8160 MB
    [2048, 1152, 60, 12000, null], // 9216 MB: pasa de 4.2
    [2560, 1440, 30, 8000, null], // 14400 MB
    [3840, 2160, 30, 8000, null],
    [160, 160, 1, 1000, "4.0"],
  ];
  for (const [w, h, fps, kbps, level] of table) {
    it(`${w}x${h} a ${fps} fps y ${kbps} kbps => ${level ?? "sin -level"}`, () => {
      expect(h264Level(w, h, fps, kbps)).toBe(level);
    });
  }

  it("a 1440x1080, 31 fps pasa del 4.0 por macrobloques por segundo y cae en 4.2", () => {
    // 90 x 68 = 6120 MB; 6120 x 31 = 189720 (cabe en 4.0). 1920x1080 a 31: 252960 > 245760.
    expect(h264Level(1440, 1080, 31, 8000)).toBe("4.0");
    expect(h264Level(1920, 1080, 31, 8000)).toBe("4.2");
  });

  it("macrobloques por cuadro: pasar de 8192 sale del 4.0 y de 8704 sale del 4.2", () => {
    // 4096x2048 = 256x128 = 32768 MB.
    expect(h264Level(4096, 2048, 1, 1000)).toBeNull();
    // 2048x1024 = 128x64 = 8192 MB: aún 4.0 a 30 fps? 8192 x 30 = 245760: justo.
    expect(h264Level(2048, 1024, 30, 8000)).toBe("4.0");
    expect(h264Level(2048, 1024, 31, 8000)).toBe("4.2");
  });

  it("los lados que no son múltiplos de 16 se redondean hacia arriba", () => {
    // 1090 de alto = 69 filas de MB, no 68.
    expect(Math.ceil(1090 / 16)).toBe(69);
    expect(h264Level(2048, 1090, 30, 8000)).toBeNull(); // 128 x 69 = 8832 MB: pasa de 8704
  });
});

describe("windows-screen: captureCommand H.264", () => {
  const backend = createWindowsScreen({ ffmpegPath: "ffmpeg", run: () => Promise.resolve({ outcome: "ok", stderr: "" }) });
  const h264 = (over: Partial<Parameters<typeof backend.captureCommand>[0]> = {}) =>
    backend.captureCommand({
      monitor: 1,
      fps: 30,
      quality: 80,
      codec: "h264",
      bitrateKbps: 8000,
      maxWidth: 1440,
      maxHeight: 1080,
      ...over,
    });
  const after = (args: string[], flag: string): string => args[args.indexOf(flag) + 1] as string;

  it("usa h264_nvenc, sin B-frames, un IDR por segundo (-g = fps), AUD y salida Annex-B por stdout", () => {
    const { command, args } = h264();
    expect(command).toBe("ffmpeg");
    expect(after(args, "-c:v")).toBe("h264_nvenc");
    expect(after(args, "-bf")).toBe("0");
    expect(after(args, "-g")).toBe("30");
    expect(after(args, "-aud")).toBe("1");
    expect(after(args, "-forced-idr")).toBe("1");
    expect(after(args, "-f")).toBe("lavfi"); // el primero es la entrada
    expect(args.slice(-3)).toEqual(["-f", "h264", "-"]);
    expect(args).toContain("ddagrab=output_idx=1:framerate=30");
    expect(args).not.toContain("mjpeg");
    for (const arg of args) expect(typeof arg).toBe("string");
  });

  it("-g sigue a los fps", () => {
    expect(after(h264({ fps: 60 }).args, "-g")).toBe("60");
    expect(after(h264({ fps: 24 }).args, "-g")).toBe("24");
  });

  it("-level 4.0 a 1440x1080@30 y 4.2 a 60 fps", () => {
    expect(after(h264().args, "-level")).toBe("4.0");
    expect(after(h264({ fps: 60, bitrateKbps: 12000 }).args, "-level")).toBe("4.2");
  });

  it("sin -level si la caja pasa de lo que cubre el 4.2", () => {
    expect(h264({ maxWidth: 2560, maxHeight: 1440 }).args).not.toContain("-level");
  });

  it("bitrate y maxrate salen del pedido; sin bitrate, 8000k", () => {
    const { args } = h264({ bitrateKbps: 12000, fps: 60 });
    expect(after(args, "-b:v")).toBe("12000k");
    expect(after(args, "-maxrate")).toBe("12000k");
    expect(after(args, "-bufsize")).toBe("3000k");
    const { args: sinBitrate } = h264({ bitrateKbps: undefined });
    expect(after(sinBitrate, "-b:v")).toBe("8000k");
  });

  it("la escala usa la caja pedida, nunca agranda y deja lados pares", () => {
    const { args } = h264({ maxWidth: 800, maxHeight: 600 });
    const vf = after(args, "-vf");
    expect(vf).toContain("min(800,iw)");
    expect(vf).toContain("min(600,ih)");
    expect(vf).toContain("force_divisible_by=2");
    expect(vf).toContain("format=nv12");
  });

  it("el comando JPEG no cambió: mjpeg por image2pipe, sin opciones de H.264", () => {
    const { args } = backend.captureCommand({ monitor: 0, fps: 15, quality: 80, maxWidth: 1024, maxHeight: 768 });
    expect(after(args, "-c:v")).toBe("mjpeg");
    expect(args.slice(-3)).toEqual(["-f", "image2pipe", "-"]);
    for (const flag of ["-bf", "-g", "-aud", "-forced-idr", "-level", "-b:v", "h264_nvenc"]) {
      expect(args, flag).not.toContain(flag);
    }
    // codec "jpeg" explícito es lo mismo.
    const explicit = backend.captureCommand({ monitor: 0, fps: 15, quality: 80, codec: "jpeg", maxWidth: 1024, maxHeight: 768 });
    expect(explicit.args).toEqual(args);
  });
});

describe("parseScreenRequest: H.264", () => {
  it("sin codec o con jpeg: no aparece codec en el pedido", () => {
    expect(parseScreenRequest({ codec: "jpeg" })).toEqual({ monitor: 0 });
    expect(parseScreenRequest({})).toEqual({ monitor: 0 });
  });

  it("codec h264 válido", () => {
    expect(parseScreenRequest({ codec: "h264" })).toEqual({ monitor: 0, codec: "h264" });
  });

  it("codec desconocido o de otro tipo: null", () => {
    for (const codec of ["H264", "hevc", "", null, 264, true, {}, []]) {
      expect(parseScreenRequest({ codec }), JSON.stringify(codec)).toBeNull();
    }
  });

  it("width y height se acotan a 160..4096 y a par", () => {
    expect(parseScreenRequest({ codec: "h264", width: 100, height: 99999 })).toMatchObject({ width: 160, height: 4096 });
    expect(parseScreenRequest({ codec: "h264", width: 1441, height: 1079 })).toMatchObject({ width: 1440, height: 1078 });
    expect(parseScreenRequest({ codec: "h264", width: 1440.6 })).toMatchObject({ width: 1440 }); // 1441 -> par
    expect(parseScreenRequest({ codec: "h264", width: 4095 })).toMatchObject({ width: 4094 });
    expect(parseScreenRequest({ codec: "h264", width: 161 })).toMatchObject({ width: 160 });
    expect(parseScreenRequest({ codec: "h264", width: 160, height: 4096 })).toMatchObject({ width: 160, height: 4096 });
  });

  it("width o height de otro tipo (o no finitos): null", () => {
    for (const bad of ["1440", null, Number.NaN, Number.POSITIVE_INFINITY, {}, [], true]) {
      expect(parseScreenRequest({ codec: "h264", width: bad }), `width ${String(bad)}`).toBeNull();
      expect(parseScreenRequest({ codec: "h264", height: bad }), `height ${String(bad)}`).toBeNull();
    }
  });

  it("con jpeg, width y height se ignoran (pero siguen validándose de tipo)", () => {
    expect(parseScreenRequest({ width: 500, height: 400 })).toEqual({ monitor: 0 });
    expect(parseScreenRequest({ width: "500" })).toBeNull();
  });

  it("fps: hasta 60 con h264 y hasta 30 con jpeg", () => {
    expect(parseScreenRequest({ codec: "h264", fps: 60 })?.fps).toBe(60);
    expect(parseScreenRequest({ codec: "h264", fps: 999 })?.fps).toBe(60);
    expect(parseScreenRequest({ codec: "h264", fps: 0 })?.fps).toBe(1);
    expect(parseScreenRequest({ codec: "jpeg", fps: 60 })?.fps).toBe(30);
    expect(parseScreenRequest({ fps: 60 })?.fps).toBe(30);
  });
});

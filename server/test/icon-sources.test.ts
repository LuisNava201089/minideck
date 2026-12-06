// De dónde sale la imagen de un botón (app, Steam, web, subida) hasta el
// almacén. Herramientas del sistema y descargador falsos; almacén real en una
// carpeta temporal.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { IconError } from "../src/icon-error.ts";
import { MAX_UPLOAD_BYTES, createIconSources } from "../src/icon-sources.ts";
import type { IconSourcesDeps } from "../src/icon-sources.ts";
import { createIconStore } from "../src/icon-store.ts";
import type { ImageTools } from "../src/platform/image-tools.ts";
import { GIF_BYTES, HTML_BYTES, ICO_BYTES, JPEG_BYTES, makePng } from "./png-helpers.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "minideck-fuentes-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const PNG128 = makePng({ width: 128, height: 128 });

interface ToolCall {
  op: string;
  args: string[];
  inputBytes?: Buffer;
}

/** Herramientas falsas: escriben `output` en el archivo de salida (o fallan). */
function fakeTools(output: Buffer | IconError = PNG128, steamDir: string | null = "C:\\Steam") {
  const calls: ToolCall[] = [];
  const write = (out: string) => {
    if (output instanceof IconError) throw output;
    writeFileSync(out, output);
  };
  const tools: ImageTools = {
    async extractFileIcon(path, out) {
      calls.push({ op: "extract", args: [path, out] });
      write(out);
    },
    async convertImage(input, kind, out) {
      calls.push({ op: "convert", args: [input, kind, out], inputBytes: readFileSync(input) });
      write(out);
    },
    async steamDir() {
      calls.push({ op: "steamDir", args: [] });
      return steamDir;
    },
  };
  return { tools, calls };
}

function setup(extra: Partial<IconSourcesDeps> & { withTools?: boolean; output?: Buffer | IconError; steamDir?: string | null } = {}) {
  const dir = tempDir();
  const store = createIconStore(dir);
  const fake = fakeTools(extra.output, extra.steamDir === undefined ? "C:\\Steam" : extra.steamDir);
  const fetched: string[] = [];
  const sources = createIconSources({
    store,
    tools: extra.withTools === false ? undefined : fake.tools,
    fetchFavicon: extra.fetchFavicon ?? (async (url) => {
      fetched.push(url);
      return ICO_BYTES;
    }),
    findSteamIcon: extra.findSteamIcon,
  });
  return { dir, store, sources, calls: fake.calls, fetched };
}

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (err) {
    return err instanceof IconError ? err.code : `otro: ${(err as Error).message}`;
  }
}

/** Lo que queda en iconos/: solo imágenes por hash, ningún temporal. */
function leftovers(store: { dir: string }): string[] {
  return existsSync(store.dir) ? readdirSync(store.dir).sort() : [];
}

describe("subir imagen", () => {
  it("un PNG válido y chico se guarda tal cual, sin herramientas del sistema", async () => {
    const { sources, store, calls } = setup();
    const png = makePng({ width: 48, height: 48 });
    expect(await sources.obtain({ source: "upload", data: png })).toBe(sha(png));
    expect(calls).toEqual([]);
    expect(leftovers(store)).toEqual([`${sha(png)}.png`]);
  });

  it("JPEG, GIF, ICO y PNG grande se convierten (ico con kind 'ico'); temporales borrados", async () => {
    const { sources, store, calls } = setup();
    for (const [bytes, kind] of [[JPEG_BYTES, "other"], [GIF_BYTES, "other"], [ICO_BYTES, "ico"], [makePng({ width: 512, height: 512 }), "other"]] as const) {
      expect(await sources.obtain({ source: "upload", data: bytes })).toBe(sha(PNG128));
      const call = calls.at(-1)!;
      expect(call.op).toBe("convert");
      expect(call.args[1]).toBe(kind);
      // La entrada es una copia propia dentro de iconos/, con los bytes subidos.
      expect(call.args[0]!.startsWith(store.dir)).toBe(true);
      expect(call.inputBytes?.equals(bytes)).toBe(true);
    }
    expect(leftovers(store)).toEqual([`${sha(PNG128)}.png`]);
  });

  it("basura (HTML, vacío): invalid_image sin herramientas ni archivos", async () => {
    const { sources, store, calls } = setup();
    for (const data of [HTML_BYTES, Buffer.alloc(0), makePng({ noEnd: true })]) {
      expect(await codeOf(sources.obtain({ source: "upload", data }))).toBe("invalid_image");
    }
    expect(calls).toEqual([]);
    expect(leftovers(store)).toEqual([]);
  });

  it(`más de ${MAX_UPLOAD_BYTES} bytes: too_large`, async () => {
    const { sources, calls } = setup();
    expect(MAX_UPLOAD_BYTES).toBe(512 * 1024);
    expect(await codeOf(sources.obtain({ source: "upload", data: Buffer.concat([JPEG_BYTES, Buffer.alloc(MAX_UPLOAD_BYTES)]) }))).toBe("too_large");
    expect(calls).toEqual([]);
  });

  it("la herramienta devuelve algo inválido (IHDR falso, enorme, vacío): se descarta sin crash ni restos", async () => {
    for (const output of [makePng({ ihdrCrc: 1 }), makePng({ width: 300 }), makePng({ noise: 300 * 1024 }), Buffer.alloc(0), HTML_BYTES]) {
      const { sources, store } = setup({ output });
      expect(await codeOf(sources.obtain({ source: "upload", data: JPEG_BYTES }))).toBe("invalid_image");
      expect(leftovers(store)).toEqual([]);
    }
  });

  it("si la herramienta falla, su código sale tal cual y no quedan temporales", async () => {
    const { sources, store } = setup({ output: new IconError("timeout") });
    expect(await codeOf(sources.obtain({ source: "upload", data: JPEG_BYTES }))).toBe("timeout");
    expect(leftovers(store)).toEqual([]);
  });

  it("sin herramientas (macOS, Linux): PNG válido sí; lo demás convert_unsupported", async () => {
    const { sources, calls } = setup({ withTools: false });
    const png = makePng({ width: 64, height: 64 });
    expect(await sources.obtain({ source: "upload", data: png })).toBe(sha(png));
    for (const data of [JPEG_BYTES, ICO_BYTES, makePng({ width: 512, height: 512 })]) {
      expect(await codeOf(sources.obtain({ source: "upload", data }))).toBe("convert_unsupported");
    }
    expect(calls).toEqual([]);
  });
});

describe("obtener ícono", () => {
  it("app: extrae el .exe a un temporal propio y guarda el PNG", async () => {
    const { sources, store, calls } = setup();
    expect(await sources.obtain({ source: "app", target: "C:\\Juegos\\juego.exe" })).toBe(sha(PNG128));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.op).toBe("extract");
    expect(calls[0]!.args[0]).toBe("C:\\Juegos\\juego.exe");
    expect(calls[0]!.args[1]!.startsWith(store.dir)).toBe(true);
    expect(leftovers(store)).toEqual([`${sha(PNG128)}.png`]);
  });

  it("app sin herramientas: unsupported", async () => {
    const { sources } = setup({ withTools: false });
    expect(await codeOf(sources.obtain({ source: "app", target: "/Applications/Safari.app" }))).toBe("unsupported");
  });

  it("steam: carpeta de Steam → ícono de la caché → conversión", async () => {
    const dir = tempDir();
    const cached = join(dir, "440_icon.jpg");
    writeFileSync(cached, JPEG_BYTES);
    const asked: string[][] = [];
    const { sources, calls } = setup({
      findSteamIcon: (steamDir, appId) => {
        asked.push([steamDir, appId]);
        return cached;
      },
    });
    expect(await sources.obtain({ source: "steam", url: "steam://rungameid/440" })).toBe(sha(PNG128));
    expect(asked).toEqual([["C:\\Steam", "440"]]);
    expect(calls.map((c) => c.op)).toEqual(["steamDir", "convert"]);
    expect(calls[1]!.inputBytes?.equals(JPEG_BYTES)).toBe(true);
  });

  it("steam: URL que no es rungameid/<número> da bad_target sin tocar nada", async () => {
    const { sources, calls } = setup({ findSteamIcon: () => "no" });
    for (const url of ["steam://rungameid/440;calc", "steam://rungameid/../x", "steam://run/440", "http://ejemplo.com/"]) {
      expect(await codeOf(sources.obtain({ source: "steam", url })), url).toBe("bad_target");
    }
    expect(calls).toEqual([]);
  });

  it("steam: sin Steam o sin ícono en la caché: not_found", async () => {
    const noSteam = setup({ steamDir: null, findSteamIcon: () => "x" });
    expect(await codeOf(noSteam.sources.obtain({ source: "steam", url: "steam://rungameid/440" }))).toBe("not_found");
    const noIcon = setup({ findSteamIcon: () => null });
    expect(await codeOf(noIcon.sources.obtain({ source: "steam", url: "steam://rungameid/440" }))).toBe("not_found");
  });

  it("web: descarga el favicon (solo cuando se pide) y lo convierte; los errores del descargador salen tal cual", async () => {
    const { sources, fetched, calls } = setup();
    expect(fetched).toEqual([]);
    expect(await sources.obtain({ source: "web", url: "https://ejemplo.com/" })).toBe(sha(PNG128));
    expect(fetched).toEqual(["https://ejemplo.com/"]);
    expect(calls.map((c) => c.op)).toEqual(["convert"]);
    const blocked = setup({
      fetchFavicon: async () => {
        throw new IconError("blocked");
      },
    });
    expect(await codeOf(blocked.sources.obtain({ source: "web", url: "http://interno/" }))).toBe("blocked");
  });

  it("una a la vez: mientras una corre, otra da busy", async () => {
    let release = (): void => {};
    const { sources } = setup({
      fetchFavicon: () => new Promise((done) => (release = () => done(ICO_BYTES))),
    });
    const first = sources.obtain({ source: "web", url: "https://ejemplo.com/" });
    expect(await codeOf(sources.obtain({ source: "upload", data: makePng() }))).toBe("busy");
    release();
    expect(await first).toBe(sha(PNG128));
    expect(await codeOf(sources.obtain({ source: "upload", data: makePng() }))).toBeNull();
  });
});

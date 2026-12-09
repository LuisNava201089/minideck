// De dónde sale la imagen de un botón (app, Steam, web, subida) hasta el
// almacén. Herramientas del sistema y descargador falsos; almacén real en una
// carpeta temporal.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IconError } from "../src/icon-error.ts";
import { MAX_UPLOAD_BYTES, createIconSources } from "../src/icon-sources.ts";
import type { IconSourcesDeps } from "../src/icon-sources.ts";
import { createIconStore } from "../src/icon-store.ts";
import type { ImageTools } from "../src/platform/image-tools.ts";
import { createWindowsImageTools } from "../src/platform/windows-icon.ts";
import type { SpawnIcon } from "../src/platform/windows-icon.ts";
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
    async extractIconFile(path, index, out) {
      calls.push({ op: "extractIconFile", args: [path, String(index), out] });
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

function setup(
  extra: Partial<IconSourcesDeps> & { withTools?: boolean; output?: Buffer | IconError; steamDir?: string | null; realTools?: ImageTools } = {},
) {
  const dir = tempDir();
  const store = createIconStore(dir);
  const fake = fakeTools(extra.output, extra.steamDir === undefined ? "C:\\Steam" : extra.steamDir);
  const fetched: string[] = [];
  const sources = createIconSources({
    store,
    tools: extra.withTools === false ? undefined : (extra.realTools ?? fake.tools),
    fetchFavicon: extra.fetchFavicon ?? (async (url) => {
      fetched.push(url);
      return ICO_BYTES;
    }),
    findSteamIcon: extra.findSteamIcon,
    readUrlBytes: extra.readUrlBytes,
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

describe("obtener ícono de un acceso .url", () => {
  function urlFile(name: string, content: string | Buffer): string {
    const path = join(tempDir(), name);
    writeFileSync(path, content);
    return path;
  }

  /** Herramientas de Windows REALES con un spawn espía: si algo llega a PowerShell, queda anotado. */
  function spyTools() {
    const spawned: Record<string, string>[] = [];
    const spawn: SpawnIcon = (_command, _args, env) => {
      spawned.push({ ...env });
      throw new Error("spawn espía: no lanza nada");
    };
    return { tools: createWindowsImageTools({ powershell: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", spawn }), spawned };
  }

  it(".url de Steam: usa la fuente Steam con ese appid (ni extracción ni PowerShell para leerlo)", async () => {
    const cached = join(tempDir(), "440_icon.jpg");
    writeFileSync(cached, JPEG_BYTES);
    const asked: string[][] = [];
    const { sources, calls, store } = setup({
      findSteamIcon: (steamDir, appId) => {
        asked.push([steamDir, appId]);
        return cached;
      },
    });
    const path = urlFile("Team Fortress 2.url", "[InternetShortcut]\r\nURL=steam://rungameid/440\r\nIconFile=C:\\Steam\\steam\\games\\x.ico\r\n");
    expect(await sources.obtain({ source: "app", target: path })).toBe(sha(PNG128));
    expect(asked).toEqual([["C:\\Steam", "440"]]);
    expect(calls.map((c) => c.op)).toEqual(["steamDir", "convert"]);
    expect(calls[1]!.inputBytes?.equals(JPEG_BYTES)).toBe(true);
    expect(leftovers(store)).toEqual([`${sha(PNG128)}.png`]);
  });

  it(".url con IconFile local: se extrae ese ícono con su índice", async () => {
    const { sources, calls, store } = setup();
    const path = urlFile("web.URL", "[InternetShortcut]\nURL=https://ejemplo.com/\nIconFile=D:\\Iconos\\web.ico\nIconIndex=2\n");
    expect(await sources.obtain({ source: "app", target: path })).toBe(sha(PNG128));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.op).toBe("extractIconFile");
    expect(calls[0]!.args.slice(0, 2)).toEqual(["D:\\Iconos\\web.ico", "2"]);
    expect(calls[0]!.args[2]!.startsWith(store.dir)).toBe(true);
    expect(leftovers(store)).toEqual([`${sha(PNG128)}.png`]);
  });

  it(".url con IconFile UNC: bad_target sin lanzar ningún proceso", async () => {
    const spy = spyTools();
    const { sources, store } = setup({ realTools: spy.tools });
    for (const icon of ["\\\\servidor\\compartido\\icono.ico", "//servidor/compartido/icono.ico", "\\\\?\\UNC\\servidor\\x\\icono.ico"]) {
      const path = urlFile("red.url", `[InternetShortcut]\r\nURL=https://ejemplo.com/\r\nIconFile=${icon}\r\nIconIndex=0\r\n`);
      expect(await codeOf(sources.obtain({ source: "app", target: path })), icon).toBe("bad_target");
    }
    expect(spy.spawned).toEqual([]);
    expect(leftovers(store)).toEqual([]);
    // Contraste: el mismo .url con IconFile local SÍ llega a la extracción (el rechazo de arriba es por el UNC).
    const local = urlFile("local.url", "[InternetShortcut]\r\nURL=https://ejemplo.com/\r\nIconFile=C:\\Iconos\\web.ico\r\nIconIndex=1\r\n");
    expect(await codeOf(sources.obtain({ source: "app", target: local }))).toBe("extract_failed");
    expect(spy.spawned).toHaveLength(1);
    expect(spy.spawned[0]!.MINIDECK_ICON_IN).toBe("C:\\Iconos\\web.ico");
    expect(spy.spawned[0]!.MINIDECK_ICON_INDEX).toBe("1");
    expect(leftovers(store)).toEqual([]);
  });

  it(".url basura o enorme: rechazo sin crash, sin herramientas ni restos", async () => {
    const spy = spyTools();
    const { sources, store } = setup({ realTools: spy.tools });
    const junk = urlFile("basura.url", Buffer.from([0, 1, 2, 0xff, 0xfe, 0xfd, 0]));
    expect(await codeOf(sources.obtain({ source: "app", target: junk }))).toBe("bad_target");
    const huge = urlFile("enorme.url", Buffer.concat([Buffer.from("[InternetShortcut]\nURL=steam://rungameid/440\n"), Buffer.alloc(10 * 1024 * 1024, 0x3b)]));
    expect(await codeOf(sources.obtain({ source: "app", target: huge }))).toBe("too_large");
    expect(await codeOf(sources.obtain({ source: "app", target: join(tempDir(), "no-existe.url") }))).toBe("not_found");
    expect(spy.spawned).toEqual([]);
    expect(leftovers(store)).toEqual([]);
    // Después de un rechazo se puede seguir usando (no queda "busy").
    expect(await sources.obtain({ source: "upload", data: makePng({ width: 32, height: 32 }) })).toMatch(/^[0-9a-f]{64}$/);
  });

  it(".url en una unidad de red que no contesta: timeout a los 3 s, sin herramientas; mientras siga colgada, otro .url es busy sin volver a leer", async () => {
    // Disco falso: la primera lectura nunca contesta (unidad mapeada caída) hasta que la prueba la suelta.
    const reads: string[] = [];
    let release: ((bytes: Buffer) => void) | undefined;
    const readUrlBytes = (path: string): Promise<Buffer> => {
      reads.push(path);
      if (reads.length === 1) return new Promise<Buffer>((resolve) => (release = resolve));
      return Promise.resolve(Buffer.from("[InternetShortcut]\r\nURL=https://ejemplo.com/\r\nIconFile=C:\\Iconos\\web.ico\r\n"));
    };
    const { sources, calls, store } = setup({ readUrlBytes });
    const target = join(tempDir(), "juego.url");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let settled = false;
      const first = codeOf(sources.obtain({ source: "app", target })).finally(() => (settled = true));
      await vi.advanceTimersByTimeAsync(2999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await first).toBe("timeout");
      // La lectura sigue colgada: no se apila otra (cada una ocuparía un hilo de libuv).
      expect(await codeOf(sources.obtain({ source: "app", target }))).toBe("busy");
      expect(reads).toEqual([target]);
      // Lo demás sigue funcionando.
      expect(await sources.obtain({ source: "upload", data: makePng({ width: 32, height: 32 }) })).toMatch(/^[0-9a-f]{64}$/);
      // Cuando la unidad por fin contesta, el siguiente .url se lee de nuevo.
      release!(Buffer.from("basura"));
      await vi.advanceTimersByTimeAsync(0);
      expect(await sources.obtain({ source: "app", target })).toBe(sha(PNG128));
      expect(reads).toEqual([target, target]);
      expect(calls.map((c) => c.op)).toEqual(["extractIconFile"]);
      expect(leftovers(store).every((name) => /^[0-9a-f]{64}\.png$/.test(name))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it(".url sin herramientas (macOS): unsupported sin leer nada", async () => {
    const { sources } = setup({ withTools: false });
    expect(await codeOf(sources.obtain({ source: "app", target: "C:\\no\\existe.url" }))).toBe("unsupported");
  });
});

describe("imágenes grandes: se convierten a 128×128, no se rechazan", () => {
  const bigIco = Buffer.concat([ICO_BYTES, Buffer.alloc(400 * 1024, 3)]);
  const png300k = makePng({ width: 200, height: 200, noise: 300 * 1024 });
  const cases: [string, Buffer, "ico" | "other"][] = [
    ["PNG de 512×512", makePng({ width: 512, height: 512 }), "other"],
    ["PNG de 300 KB", png300k, "other"],
    ["ICO multi-tamaño de 400 KB", bigIco, "ico"],
    ["JPEG de 400 KB", Buffer.concat([JPEG_BYTES, Buffer.alloc(400 * 1024)]), "other"],
  ];

  it("subida: entran y salen como el PNG de 128×128", async () => {
    for (const [name, data, kind] of cases) {
      const { sources, calls } = setup();
      expect(await sources.obtain({ source: "upload", data }), name).toBe(sha(PNG128));
      expect(calls.at(-1)?.args[1], name).toBe(kind);
    }
  });

  it("favicon: lo mismo con lo que baja el descargador", async () => {
    for (const [name, data, kind] of cases) {
      const { sources, calls } = setup({ fetchFavicon: async () => data });
      expect(await sources.obtain({ source: "web", url: "https://ejemplo.com/" }), name).toBe(sha(PNG128));
      expect(calls.at(-1)?.args[1], name).toBe(kind);
    }
  });

  it("subida de 2 MB: rechazada, sin herramientas", async () => {
    const { sources, calls } = setup();
    expect(await codeOf(sources.obtain({ source: "upload", data: Buffer.concat([JPEG_BYTES, Buffer.alloc(2 * 1024 * 1024)]) }))).toBe("too_large");
    expect(calls).toEqual([]);
  });

  it("al almacén (y al iPad) solo llega PNG validado ≤256×256 y ≤256 KB, venga lo que venga de la herramienta", async () => {
    for (const output of [makePng({ width: 300 }), makePng({ noise: 300 * 1024 }), bigIco, JPEG_BYTES]) {
      const { sources, store } = setup({ output });
      expect(await codeOf(sources.obtain({ source: "upload", data: bigIco }))).toBe("invalid_image");
      expect(leftovers(store)).toEqual([]);
    }
  });
});

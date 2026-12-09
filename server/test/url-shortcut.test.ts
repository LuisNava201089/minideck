// Accesos .url (los que Steam deja en el escritorio): se leen como INI desde
// node, sin PowerShell, y como mucho 16 KB. Archivos reales en una carpeta temporal.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { IconError } from "../src/icon-error.ts";
import { MAX_URL_FILE_BYTES, createUrlShortcutReader, isUrlShortcutPath, parseUrlShortcut, readUrlShortcut } from "../src/url-shortcut.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "minideck-url-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function codeOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    return err instanceof IconError ? err.code : `otro: ${(err as Error).message}`;
  }
}

async function codeOfAsync(fn: () => unknown): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    return err instanceof IconError ? err.code : `otro: ${(err as Error).message}`;
  }
}

/** Un .url como los que crea Steam (CRLF, sección GUID antes). */
export const STEAM_URL_TEXT = [
  "[{000214A0-0000-0000-C000-000000000046}]",
  "Prop3=19,0",
  "[InternetShortcut]",
  "IDList=",
  "IconIndex=0",
  "URL=steam://rungameid/440",
  "IconFile=C:\\Program Files (x86)\\Steam\\steam\\games\\0123456789abcdef0123456789abcdef01234567.ico",
  "",
].join("\r\n");

const ascii = (text: string): Buffer => Buffer.from(text, "utf8");

describe("parseUrlShortcut", () => {
  it(".url de Steam: el appid de URL=steam://rungameid/N (aunque traiga IconFile)", () => {
    expect(parseUrlShortcut(ascii(STEAM_URL_TEXT))).toEqual({ kind: "steam", appId: "440" });
    expect(parseUrlShortcut(ascii("[InternetShortcut]\nURL=steam://rungameid/1091500/\n"))).toEqual({ kind: "steam", appId: "1091500" });
  });

  it("UTF-16 con BOM y UTF-8 con BOM también se leen", () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(STEAM_URL_TEXT, "utf16le")]);
    expect(parseUrlShortcut(utf16)).toEqual({ kind: "steam", appId: "440" });
    const utf8 = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), ascii(STEAM_URL_TEXT)]);
    expect(parseUrlShortcut(utf8)).toEqual({ kind: "steam", appId: "440" });
  });

  it("sin Steam: IconFile local con su IconIndex (claves sin importar mayúsculas, espacios recortados)", () => {
    const text = "[InternetShortcut]\r\nURL=https://ejemplo.com/\r\n iconfile = D:\\Iconos\\app.ico \r\nICONINDEX=3\r\n";
    expect(parseUrlShortcut(ascii(text))).toEqual({ kind: "icon", path: "D:\\Iconos\\app.ico", index: 3 });
    expect(parseUrlShortcut(ascii("[internetshortcut]\nIconFile=C:\\Windows\\System32\\shell32.dll\nIconIndex=-25\n"))).toEqual({
      kind: "icon",
      path: "C:\\Windows\\System32\\shell32.dll",
      index: -25,
    });
    // IconIndex ausente o absurdo: 0.
    for (const index of ["", "IconIndex=abc\n", "IconIndex=99999999999\n", "IconIndex=1e3\n"]) {
      expect(parseUrlShortcut(ascii(`[InternetShortcut]\nIconFile=C:\\a.exe\n${index}`)), index).toEqual({ kind: "icon", path: "C:\\a.exe", index: 0 });
    }
  });

  it("un steam:// que no es rungameid/<número> no cuenta como Steam: se usa IconFile o nada", () => {
    expect(parseUrlShortcut(ascii("[InternetShortcut]\nURL=steam://rungameid/440;calc\nIconFile=C:\\a.ico\n"))).toEqual({
      kind: "icon",
      path: "C:\\a.ico",
      index: 0,
    });
    expect(codeOf(() => parseUrlShortcut(ascii("[InternetShortcut]\nURL=steam://run/440\n")))).toBe("not_found");
  });

  it("solo cuenta la sección [InternetShortcut]: URL e IconFile de otra sección se ignoran", () => {
    const text = "[Otra]\nURL=steam://rungameid/440\nIconFile=C:\\otra.ico\n[InternetShortcut]\nURL=https://ejemplo.com/\n";
    expect(codeOf(() => parseUrlShortcut(ascii(text)))).toBe("not_found");
    const after = "[InternetShortcut]\nURL=https://ejemplo.com/\n[Despues]\nURL=steam://rungameid/440\n";
    expect(codeOf(() => parseUrlShortcut(ascii(after)))).toBe("not_found");
  });

  it("IconFile UNC, relativo, sin unidad, con flujo alterno, .lnk u otra extensión: bad_target", () => {
    for (const path of [
      "\\\\servidor\\compartido\\icono.ico",
      "//servidor/compartido/icono.ico",
      "\\\\?\\C:\\icono.ico",
      "\\\\.\\C:\\icono.ico",
      "icono.ico",
      "..\\icono.ico",
      "\\icono.ico",
      "C:icono.ico",
      "C:\\icono.ico:oculto",
      "C:\\atajo.lnk",
      "C:\\icono.png",
      "C:\\script.ps1",
      "%USERPROFILE%\\icono.ico",
      "file://servidor/icono.ico",
      `C:\\${"a".repeat(1100)}.ico`,
    ]) {
      expect(codeOf(() => parseUrlShortcut(ascii(`[InternetShortcut]\r\nURL=https://ejemplo.com/\r\nIconFile=${path}\r\n`))), path).toBe("bad_target");
    }
  });

  it("basura, binario, vacío o sin sección: bad_target sin crash", () => {
    for (const bytes of [
      Buffer.alloc(0),
      Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x00]),
      Buffer.alloc(4000, 0xff),
      ascii("hola, no soy un .url"),
      ascii("URL=steam://rungameid/440\n"),
      ascii("[InternetShortcut\nURL=steam://rungameid/440\n"),
      ascii("[InternetShortcut]\u0000\nURL=steam://rungameid/440\n"),
    ]) {
      expect(codeOf(() => parseUrlShortcut(bytes)), bytes.subarray(0, 20).toString("hex")).toBe("bad_target");
    }
  });

  it("sección bien formada pero sin Steam ni IconFile: not_found", () => {
    expect(codeOf(() => parseUrlShortcut(ascii("[InternetShortcut]\nURL=https://ejemplo.com/\n")))).toBe("not_found");
    expect(codeOf(() => parseUrlShortcut(ascii("[InternetShortcut]\nIconFile=\n")))).toBe("not_found");
  });
});

describe("readUrlShortcut: el archivo", () => {
  it("lee un .url de Steam del disco", async () => {
    const dir = tempDir();
    const path = join(dir, "Team Fortress 2.url");
    writeFileSync(path, STEAM_URL_TEXT);
    expect(await readUrlShortcut(path)).toEqual({ kind: "steam", appId: "440" });
  });

  it(`hasta ${MAX_URL_FILE_BYTES} bytes se lee; uno más es too_large; uno enorme no se lee entero`, async () => {
    expect(MAX_URL_FILE_BYTES).toBe(16 * 1024);
    const dir = tempDir();
    const exact = join(dir, "justo.url");
    const body = "[InternetShortcut]\nURL=steam://rungameid/440\n";
    writeFileSync(exact, body + ";".repeat(MAX_URL_FILE_BYTES - body.length));
    expect(await readUrlShortcut(exact)).toEqual({ kind: "steam", appId: "440" });
    const over = join(dir, "pasado.url");
    writeFileSync(over, body + ";".repeat(MAX_URL_FILE_BYTES - body.length + 1));
    expect(await codeOfAsync(() => readUrlShortcut(over))).toBe("too_large");
    const huge = join(dir, "enorme.url");
    writeFileSync(huge, Buffer.alloc(8 * 1024 * 1024, 0x41));
    expect(await codeOfAsync(() => readUrlShortcut(huge))).toBe("too_large");
  });

  it("no existe: not_found; carpeta con nombre .url: bad_target; basura: bad_target", async () => {
    const dir = tempDir();
    expect(await codeOfAsync(() => readUrlShortcut(join(dir, "no-existe.url")))).toBe("not_found");
    const folder = join(dir, "carpeta.url");
    mkdirSync(folder);
    expect(await codeOfAsync(() => readUrlShortcut(folder))).toBe("bad_target");
    const junk = join(dir, "basura.url");
    writeFileSync(junk, Buffer.from([0, 1, 2, 3, 0xff, 0xfe, 0xfd]));
    expect(await codeOfAsync(() => readUrlShortcut(junk))).toBe("bad_target");
  });

  it("la ruta del .url sigue las reglas de siempre: UNC, relativa, flujo alterno u otra extensión dan bad_target", async () => {
    for (const path of [
      "\\\\servidor\\compartido\\juego.url",
      "//servidor/compartido/juego.url",
      "\\\\?\\C:\\juego.url",
      "juego.url",
      "..\\juego.url",
      "C:juego.url",
      "C:\\juego.url:oculto.url",
      "C:\\juego.txt",
      "C:\\jue\ngo.url",
      "",
    ]) {
      expect(isUrlShortcutPath(path), JSON.stringify(path)).toBe(false);
      expect(await codeOfAsync(() => readUrlShortcut(path)), JSON.stringify(path)).toBe("bad_target");
    }
    for (const path of ["C:\\Users\\Public\\Desktop\\Juego.url", "d:/atajos/x.URL"]) expect(isUrlShortcutPath(path), path).toBe(true);
  });
});

describe("readUrlShortcut: un .url en una unidad mapeada o de red que no contesta", () => {
  // La lectura es un disco falso que nunca responde (como una unidad de red
  // caída): nada toca unidades reales.
  it("rechaza con timeout al plazo y el hilo principal sigue libre mientras espera", async () => {
    const path = join(tempDir(), "juego.url");
    const asked: string[] = [];
    const hung = (p: string): Promise<Buffer> => {
      asked.push(p);
      return new Promise<Buffer>(() => {});
    };
    let ticks = 0;
    const ticker = setInterval(() => ticks++, 5);
    try {
      const code = await codeOfAsync(() => readUrlShortcut(path, { readBytes: hung, timeoutMs: 80 }));
      expect(code).toBe("timeout");
    } finally {
      clearInterval(ticker);
    }
    expect(asked).toEqual([path]);
    expect(ticks).toBeGreaterThan(2);
  });

  it("una lectura que falla en el acto (incluso síncrona) rechaza sin dejar el lector en busy", async () => {
    const path = join(tempDir(), "juego.url");
    let calls = 0;
    const read = createUrlShortcutReader({
      readBytes: (): Promise<Buffer> => {
        calls++;
        if (calls === 1) throw new IconError("not_found");
        return Promise.resolve(Buffer.from(STEAM_URL_TEXT));
      },
    });
    expect(await codeOfAsync(() => read(path))).toBe("not_found");
    expect(await read(path)).toEqual({ kind: "steam", appId: "440" });
  });

  it("lo que devuelve la lectura pasa por el mismo análisis; la ruta se valida antes de leer", async () => {
    const path = join(tempDir(), "juego.url");
    const asked: string[] = [];
    const disk = async (p: string): Promise<Buffer> => (asked.push(p), Buffer.from(STEAM_URL_TEXT));
    expect(await readUrlShortcut(path, { readBytes: disk })).toEqual({ kind: "steam", appId: "440" });
    expect(await codeOfAsync(() => readUrlShortcut("\\\\servidor\\x\\juego.url", { readBytes: disk }))).toBe("bad_target");
    expect(asked).toEqual([path]);
  });
});

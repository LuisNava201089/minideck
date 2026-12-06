// Modelo del panel (model.js) para las imágenes de los botones: validación
// del hash y qué fuente usa "Obtener ícono" según la acción.
import { describe, expect, it } from "vitest";
import { ERROR_TEXT, ICON_HASH_RE, iconFetchRequest, iconImageProblem } from "../src/panel/public/model.js";
import type { RawItem } from "../src/panel/public/model.js";

const H = "a".repeat(64);
const item = (extra: Record<string, unknown>): RawItem => ({ id: "x", label: "X", color: "#000000", ...extra });

describe("iconImageProblem", () => {
  it("sin imagen o con hash bien formado: null", () => {
    expect(ICON_HASH_RE.test(H)).toBe(true);
    expect(iconImageProblem(item({}))).toBeNull();
    expect(iconImageProblem(item({ iconImage: H }))).toBeNull();
  });

  it("hash mal formado: un motivo en palabras", () => {
    for (const bad of ["A".repeat(64), "a".repeat(63), "../x", 5, null, ""]) {
      const problem = iconImageProblem(item({ iconImage: bad }));
      expect(typeof problem === "string" && /imagen/i.test(problem), String(bad)).toBe(true);
    }
  });
});

describe("iconFetchRequest: qué pide Obtener ícono", () => {
  it("open con .exe o .lnk local (Windows): app", () => {
    expect(iconFetchRequest(item({ action: { type: "open", target: "C:\\Juegos\\juego.exe" } }), "windows")).toEqual({
      source: "app",
      target: "C:\\Juegos\\juego.exe",
    });
    expect(iconFetchRequest(item({ action: { type: "open", target: "D:/Atajos/juego.LNK" } }), "windows")).toEqual({
      source: "app",
      target: "D:/Atajos/juego.LNK",
    });
  });

  it("open con un acceso .url local (Windows, los que crea Steam): app", () => {
    expect(iconFetchRequest(item({ action: { type: "open", target: "C:\\Users\\Public\\Desktop\\Juego.url" } }), "windows")).toEqual({
      source: "app",
      target: "C:\\Users\\Public\\Desktop\\Juego.url",
    });
    expect(iconFetchRequest(item({ action: { type: "open", target: "\\\\servidor\\Juego.url" } }), "windows")).toBeNull();
    expect(iconFetchRequest(item({ action: { type: "open", target: "C:\\Juego.url" } }), "macos")).toBeNull();
  });

  it("steam://rungameid/N en open o url: steam", () => {
    for (const action of [{ type: "url", url: "steam://rungameid/440" }, { type: "open", target: "steam://rungameid/440" }]) {
      expect(iconFetchRequest(item({ action }), "windows")).toEqual({ source: "steam", url: "steam://rungameid/440" });
    }
  });

  it("http(s) en url u open: web", () => {
    expect(iconFetchRequest(item({ action: { type: "url", url: "https://ejemplo.com/" } }), "macos")).toEqual({ source: "web", url: "https://ejemplo.com/" });
    expect(iconFetchRequest(item({ action: { type: "open", target: "http://ejemplo.com" } }), "windows")).toEqual({ source: "web", url: "http://ejemplo.com" });
  });

  it("lo demás: null (no hay de dónde sacar un ícono)", () => {
    for (const [extra, platform] of [
      [{ action: { type: "hotkey", keys: ["ctrl", "c"] } }, "windows"],
      [{ action: { type: "open", target: "notepad" } }, "windows"],
      [{ action: { type: "open", target: "\\\\servidor\\a.exe" } }, "windows"],
      [{ action: { type: "open", target: "C:\\a.exe" } }, "macos"],
      [{ action: { type: "open", target: "C:\\doc.txt" } }, "windows"],
      [{ action: { type: "url", url: "steam://run/440" } }, "windows"],
      [{ action: { type: "multi", steps: [{ type: "url", url: "https://ejemplo.com/" }] } }, "windows"],
      [{ type: "folder", buttons: [] }, "windows"],
      [{}, "windows"],
    ] as const) {
      expect(iconFetchRequest(item(extra), platform), JSON.stringify(extra)).toBeNull();
    }
  });
});

describe("textos de error de las imágenes", () => {
  it("cada código del servidor tiene su texto", () => {
    for (const code of [
      "invalid_image", "too_large", "unsupported", "convert_unsupported", "not_found", "timeout", "blocked",
      "bad_url", "too_many_redirects", "http_error", "extract_failed", "store_full", "bad_target",
    ]) {
      expect(ERROR_TEXT[code], code).toBeTypeOf("string");
    }
  });
});

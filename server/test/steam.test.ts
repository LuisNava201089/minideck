// Ícono de un juego de Steam desde la caché local. Disco falso.
import { win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { findSteamIcon, steamAppId } from "../src/platform/steam.ts";
import type { SteamFs } from "../src/platform/steam.ts";

const STEAM = "C:\\Program Files (x86)\\Steam";
const CACHE = win32.join(STEAM, "appcache", "librarycache");
const SHA1 = "0123456789abcdef0123456789abcdef01234567";

function fakeFs(files: string[]) {
  const calls: string[] = [];
  const set = new Set(files.map((file) => file.toLowerCase()));
  const fs: SteamFs = {
    isFile(path) {
      calls.push(`isFile ${path}`);
      return set.has(path.toLowerCase());
    },
    list(dir) {
      calls.push(`list ${dir}`);
      const prefix = `${dir.toLowerCase()}\\`;
      return files.filter((file) => file.toLowerCase().startsWith(prefix) && !file.slice(prefix.length).includes("\\")).map((file) => file.slice(prefix.length));
    },
  };
  return { fs, calls };
}

describe("steamAppId", () => {
  it("solo steam://rungameid/<1 a 10 dígitos>", () => {
    expect(steamAppId("steam://rungameid/440")).toBe("440");
    expect(steamAppId("steam://rungameid/440/")).toBe("440");
    expect(steamAppId("steam://rungameid/1234567890")).toBe("1234567890");
    for (const url of [
      "steam://rungameid/440;calc",
      "steam://rungameid/440&calc",
      "steam://rungameid/../../Windows",
      "steam://rungameid/..%2f..%2fx",
      "steam://rungameid/",
      "steam://rungameid/12345678901",
      "steam://rungameid/-1",
      "steam://rungameid/44 0",
      "steam://rungameid/440?x=1",
      "steam://run/440",
      "http://rungameid/440",
      " steam://rungameid/440",
      "STEAM://RUNGAMEID/440",
    ]) {
      expect(steamAppId(url), url).toBeNull();
    }
  });
});

describe("findSteamIcon", () => {
  it("formato viejo: <appid>_icon.jpg", () => {
    const icon = win32.join(CACHE, "440_icon.jpg");
    expect(findSteamIcon(STEAM, "440", fakeFs([icon]).fs)).toBe(icon);
  });

  it("formato nuevo: carpeta <appid> con el ícono nombrado por su sha1", () => {
    const dir = win32.join(CACHE, "440");
    const files = [win32.join(dir, "header.jpg"), win32.join(dir, "library_600x900.jpg"), win32.join(dir, `${SHA1}.jpg`), win32.join(dir, "logo.png")];
    expect(findSteamIcon(STEAM, "440", fakeFs(files).fs)).toBe(win32.join(dir, `${SHA1}.jpg`));
  });

  it("sin caché para ese juego: null", () => {
    expect(findSteamIcon(STEAM, "440", fakeFs([win32.join(CACHE, "570_icon.jpg"), win32.join(CACHE, "440", "header.jpg")]).fs)).toBeNull();
  });

  it("appid que no es solo dígitos: null sin mirar el disco", () => {
    for (const appId of ["..", "..\\..\\Windows", "440\\..\\..", "", "12345678901", "4a"]) {
      const { fs, calls } = fakeFs([]);
      expect(findSteamIcon(STEAM, appId, fs), appId).toBeNull();
      expect(calls, appId).toEqual([]);
    }
  });
});

// tokensEqual vive en su propio archivo porque necesita espiar node:crypto.
import * as crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FailureTracker, tokensEqual } from "../src/auth.ts";
import { hello, newToken, openClient, startServer } from "./helpers.ts";

// El módulo real, con timingSafeEqual envuelto en un espía que sigue
// llamando a la función de verdad.
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

const spy = vi.mocked(crypto.timingSafeEqual);

beforeEach(() => {
  spy.mockClear();
});

describe("tokensEqual", () => {
  it("acepta el mismo token", () => {
    const token = newToken();
    expect(tokensEqual(token, token)).toBe(true);
    expect(tokensEqual(token, token.slice())).toBe(true);
  });

  it("decide con crypto.timingSafeEqual, una vez por comparación", () => {
    const token = newToken();
    expect(tokensEqual(token, token)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(tokensEqual(newToken(), token)).toBe(false);
    expect(spy).toHaveBeenCalledTimes(2);
    // El resultado es exactamente el de timingSafeEqual.
    expect(spy.mock.results.map((result) => result.value)).toEqual([true, false]);

    spy.mockReturnValueOnce(false);
    expect(tokensEqual(token, token)).toBe(false);
    spy.mockReturnValueOnce(true);
    expect(tokensEqual("uno", "otro")).toBe(true);
  });

  it("distingue tokens de distinto largo sin saltarse la comparación en tiempo constante", () => {
    const token = newToken();
    const others = [token.slice(0, -1), token + "0", token + token, token.slice(0, 1), "", "x".repeat(10_000)];
    for (const other of others) {
      spy.mockClear();
      expect(tokensEqual(other, token), `largo ${other.length}`).toBe(false);
      expect(tokensEqual(token, other), `largo ${other.length}`).toBe(false);
      // Nada de atajos por largo: se compara igual, y siempre 32 bytes
      // contra 32 bytes (si no, timingSafeEqual lanzaría).
      expect(spy).toHaveBeenCalledTimes(2);
      for (const [a, b] of spy.mock.calls) {
        expect((a as Buffer).length).toBe(32);
        expect((b as Buffer).length).toBe(32);
      }
    }
  });

  it("rechaza tokens distintos del mismo largo, mayúsculas y casi iguales", () => {
    const token = newToken();
    expect(tokensEqual(newToken(), token)).toBe(false);
    expect(tokensEqual(token.toUpperCase(), token.replace(/[a-f]/, "0").toUpperCase() + "x")).toBe(false);
    const flipped = (token.startsWith("0") ? "1" : "0") + token.slice(1);
    expect(tokensEqual(flipped, token)).toBe(false);
    expect(tokensEqual(` ${token}`, token)).toBe(false);
    expect(tokensEqual(`${token}\n`, token)).toBe(false);
  });

  it("no compara los tokens en crudo: lo que llega a timingSafeEqual son sus hashes", () => {
    const token = newToken();
    tokensEqual(token, token);
    const [a, b] = spy.mock.calls[0] ?? [];
    expect((a as Buffer).toString("utf8")).not.toContain(token);
    expect((a as Buffer).equals(crypto.createHash("sha256").update(token, "utf8").digest())).toBe(true);
    expect((b as Buffer).equals(a as Buffer)).toBe(true);
  });
});

describe("servidor: cuándo se compara el token", () => {
  let close: () => Promise<void> = async () => {};
  afterEach(() => close());

  it("cada hello bien formado se compara una vez, en tiempo constante", async () => {
    const h = await startServer();
    close = h.close;
    for (const token of [newToken(), "corto", h.token]) {
      spy.mockClear();
      const client = await openClient(h.port);
      client.sendJson(hello(token));
      await client.next();
      client.destroy();
      await client.closed;
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it("desde una IP bloqueada el token ni siquiera se compara", async () => {
    const h = await startServer({ tracker: new FailureTracker(1) });
    close = h.close;
    const parked = await openClient(h.port);
    const bad = await openClient(h.port);
    bad.sendJson(hello(newToken()));
    await bad.next();
    await bad.closed;
    expect(h.tracker.isBlocked("127.0.0.1")).toBe(true);

    spy.mockClear();
    parked.sendJson(hello(h.token));
    expect(await parked.next()).toBeNull();
    await parked.closed;
    expect(spy).not.toHaveBeenCalled();
  });
});

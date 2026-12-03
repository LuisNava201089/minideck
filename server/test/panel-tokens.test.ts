// El token del panel y el código de emparejamiento se comparan en tiempo
// constante (tokensEqual → crypto.timingSafeEqual), nunca con ===. Por
// comportamiento no se puede medir: se espía node:crypto, igual que en
// tokens.test.ts para el token del iPad.
import * as crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { guard } from "../src/panel/http.ts";
import { PairingSession } from "../src/pairing.ts";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

const spy = vi.mocked(crypto.timingSafeEqual);

beforeEach(() => {
  spy.mockClear();
});

const TOKEN = "t".repeat(43);

function request(url: string) {
  return {
    socket: { remoteAddress: "127.0.0.1" },
    headers: { host: "127.0.0.1:5000" },
    method: "GET",
    url,
  } as unknown as Parameters<typeof guard>[0];
}

describe("panel: el token de sesión se compara en tiempo constante", () => {
  it("el token correcto pasa por timingSafeEqual (con los dos lados de 32 bytes)", () => {
    expect(guard(request(`/${TOKEN}/api/deck`), 5000, TOKEN)).toBe("/api/deck");
    expect(spy).toHaveBeenCalledTimes(1);
    const [a, b] = spy.mock.calls[0] as [Buffer, Buffer];
    expect(a.length).toBe(32);
    expect(b.length).toBe(32);
  });

  it("uno de otro largo (más corto, más largo, vacío) no lanza, da null y también se compara en tiempo constante", () => {
    for (const given of ["t", TOKEN + "t", "", TOKEN.slice(0, -1)]) {
      spy.mockClear();
      expect(() => guard(request(`/${given}/api/deck`), 5000, TOKEN)).not.toThrow();
      expect(guard(request(`/${given}/api/deck`), 5000, TOKEN), given).toBeNull();
      expect(spy, given).toHaveBeenCalled();
    }
  });

  it("uno del mismo largo con un carácter distinto: null", () => {
    expect(guard(request(`/${TOKEN.slice(0, -1)}u/api/deck`), 5000, TOKEN)).toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("emparejamiento: el código se compara en tiempo constante", () => {
  it("el código correcto y uno equivocado pasan por timingSafeEqual", () => {
    const session = new PairingSession({ generate: () => "424242" });
    const code = session.newCode();
    expect(session.tryConsume("000000")).toBe("invalid");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(session.tryConsume(code)).toBe("ok");
    expect(spy).toHaveBeenCalledTimes(2);
    session.stop();
  });
});

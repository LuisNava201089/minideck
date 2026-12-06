// Bordes exactos de las redes bloqueadas: la primera y la última dirección de
// cada red, y la vecina de afuera a cada lado.
import { describe, expect, it } from "vitest";
import { isBlockedAddress } from "../src/net-guard.ts";

describe("net-guard: bordes de las redes", () => {
  it("10.0.0.0/8: 10.0.0.0 y 10.255.255.255 bloqueadas; 11.0.0.0 y 9.255.255.255 permitidas", () => {
    expect(isBlockedAddress("10.0.0.0")).toBe(true);
    expect(isBlockedAddress("10.255.255.255")).toBe(true);
    expect(isBlockedAddress("11.0.0.0")).toBe(false);
    expect(isBlockedAddress("9.255.255.255")).toBe(false);
  });

  it("172.16.0.0/12: 172.15.255.255 permitida, 172.16.0.0 y 172.31.255.255 bloqueadas, 172.32.0.0 permitida", () => {
    expect(isBlockedAddress("172.15.255.255")).toBe(false);
    expect(isBlockedAddress("172.16.0.0")).toBe(true);
    expect(isBlockedAddress("172.31.255.255")).toBe(true);
    expect(isBlockedAddress("172.32.0.0")).toBe(false);
  });

  it("100.64.0.0/10 (CGNAT): 100.63.255.255 permitida, 100.64.0.0 y 100.127.255.255 bloqueadas, 100.128.0.0 permitida", () => {
    expect(isBlockedAddress("100.63.255.255")).toBe(false);
    expect(isBlockedAddress("100.64.0.0")).toBe(true);
    expect(isBlockedAddress("100.127.255.255")).toBe(true);
    expect(isBlockedAddress("100.128.0.0")).toBe(false);
  });

  it("192.168.0.0/16 y 127.0.0.0/8: bordes", () => {
    expect(isBlockedAddress("192.167.255.255")).toBe(false);
    expect(isBlockedAddress("192.168.0.0")).toBe(true);
    expect(isBlockedAddress("192.168.255.255")).toBe(true);
    expect(isBlockedAddress("192.169.0.0")).toBe(false);
    expect(isBlockedAddress("126.255.255.255")).toBe(false);
    expect(isBlockedAddress("127.0.0.0")).toBe(true);
    expect(isBlockedAddress("127.255.255.255")).toBe(true);
    expect(isBlockedAddress("128.0.0.0")).toBe(false);
  });

  it("link-local, mapeadas a IPv4 privadas y loopback, IPv6 locales: bloqueadas", () => {
    for (const address of [
      "169.254.0.1",
      "169.254.0.0",
      "169.254.255.255",
      "::ffff:10.0.0.1",
      "::ffff:192.168.1.1",
      "::ffff:127.0.0.1",
      "::FFFF:127.0.0.1",
      "[::ffff:127.0.0.1]",
      "fe80::1",
      "febf:ffff::1",
      "fc00::1",
      "fdff:ffff::1",
      "::1",
      "[::1]",
      "0:0:0:0:0:0:0:1",
    ]) {
      expect(isBlockedAddress(address), address).toBe(true);
    }
  });

  it("vecinas de afuera de link-local y de las IPv6 locales: permitidas", () => {
    for (const address of ["169.253.255.255", "169.255.0.0", "fe7f:ffff::1", "fbff:ffff::1", "fe00::1"]) {
      expect(isBlockedAddress(address), address).toBe(false);
    }
  });

  it("públicas: 1.1.1.1, 2606:4700::1111 y la mapeada ::ffff:1.1.1.1 permitidas", () => {
    expect(isBlockedAddress("1.1.1.1")).toBe(false);
    expect(isBlockedAddress("2606:4700::1111")).toBe(false);
    expect(isBlockedAddress("[2606:4700::1111]")).toBe(false);
    expect(isBlockedAddress("::ffff:1.1.1.1")).toBe(false);
  });
});

// La guarda de red (test/setup/red-real.ts) funciona: DNS real y conexiones
// fuera de loopback fallan antes de salir; loopback sigue andando.
import dns from "node:dns";
import { connect, createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { takeNetworkAttempts } from "./setup/red-real.ts";

describe("guarda de red real", () => {
  it("DNS del sistema para un nombre de afuera: bloqueado (callback y promesa)", async () => {
    expect(() => dns.lookup("ejemplo.invalid", () => {})).toThrow(/red real/);
    await expect(async () => dns.promises.lookup("ejemplo.invalid")).rejects.toThrow(/red real/);
    expect(takeNetworkAttempts()).toHaveLength(2);
  });

  it("conexión a una IP que no es loopback: bloqueada antes de abrir el socket", () => {
    for (const host of ["192.0.2.1", "10.0.0.1", "8.8.8.8", "::ffff:192.0.2.1"]) {
      expect(() => connect({ host, port: 9 }), host).toThrow(/red real/);
    }
    expect(takeNetworkAttempts()).toHaveLength(4);
  });

  it("nombre con lookup propio que entrega una IP de afuera: la conexión falla", async () => {
    const socket = connect({
      host: "ejemplo.invalid",
      port: 9,
      lookup: (_host, _opts, callback) => (callback as (e: null, a: string, f: number) => void)(null, "192.0.2.1", 4),
    });
    const [err] = (await new Promise((done) => socket.once("error", (e) => done([e])))) as [Error];
    expect(err.message).toMatch(/fuera de loopback/);
    expect(takeNetworkAttempts()).toHaveLength(1);
  });

  it("loopback sigue funcionando", async () => {
    const server = createServer((socket) => socket.end("hola"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as AddressInfo).port;
    const text = await new Promise<string>((done, fail) => {
      const socket = connect({ host: "127.0.0.1", port });
      let data = "";
      socket.on("data", (chunk) => (data += chunk));
      socket.on("end", () => done(data));
      socket.on("error", fail);
    });
    server.close();
    expect(text).toBe("hola");
    expect(takeNetworkAttempts()).toEqual([]);
  });
});

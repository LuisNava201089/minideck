// Paso 4 del verificador: casos que bloquean a un cliente legítimo. SIN arreglar.
import { afterEach, describe, expect, it } from "vitest";
import { MAX_CONNECTIONS, MAX_UNAUTH_TOTAL } from "../src/server.ts";
import { hello, openClient, startServer, until } from "./helpers.ts";
import type { Client, Harness } from "./helpers.ts";

let h: Harness;
afterEach(async () => {
  await h.close();
});

describe("verificador: el cliente legítimo no debe quedar afuera", () => {
  it("conexiones autenticadas que quedaron colgadas (teléfono que se durmió / cambió de Wi-Fi, sin FIN) no deben dejar afuera al cliente para siempre", async () => {
    h = await startServer();
    // Cada reconexión del teléfono deja una conexión vieja que el servidor no
    // puede distinguir de una ociosa: no hay keepalive ni timeout después de autenticar.
    const ghosts: Client[] = [];
    for (let i = 0; i < MAX_CONNECTIONS; i++) {
      const c = await openClient(h.port);
      c.sendJson(hello(h.token));
      expect((await c.next())?.type).toBe("welcome");
      ghosts.push(c);
    }
    // Pasa un rato (en la vida real: horas). El cliente legítimo vuelve a conectar.
    const legit = await openClient(h.port);
    legit.sendJson(hello(h.token));
    const answer = await legit.next();
    for (const g of ghosts) g.destroy();
    legit.destroy();
    await Promise.all([...ghosts, legit].map((c) => c.closed));
    expect(answer?.type).toBe("welcome"); // falla: null (el servidor la corta en silencio)
  });

  it("8 IPs privadas con 2 conexiones mudas cada una (que no cuentan como fallo) llenan el servidor y el cliente legítimo de OTRA IP no entra", async () => {
    const pending: string[] = [];
    h = await startServer({ remoteAddressOf: () => pending.shift() });
    const open = (ip: string) => {
      pending.push(ip);
      return openClient(h.port);
    };
    const mute: Client[] = [];
    for (let n = 0; n < MAX_CONNECTIONS / 2; n++) {
      mute.push(await open(`192.168.60.${10 + n}`), await open(`192.168.60.${10 + n}`));
    }
    await until(
      // El servidor llegó a su tope de no autenticadas (ya no deja acumular 16 mudas).
      () => new Promise<boolean>((r) => h.server.getConnections((_e, k) => r(k === MAX_UNAUTH_TOTAL))),
    );
    const legit = await open("192.168.60.200");
    legit.sendJson(hello(h.token));
    const answer = await legit.next();
    // Ninguna IP atacante quedó bloqueada: el ataque no cuesta nada y se repite cada 3 s.
    const anyBlocked = mute.some((_c, i) => h.tracker.isBlocked(`192.168.60.${10 + (i >> 1)}`));
    for (const c of mute) c.destroy();
    legit.destroy();
    await Promise.all([...mute, legit].map((c) => c.closed));
    expect(anyBlocked).toBe(false);
    expect(answer?.type).toBe("welcome"); // falla: null
  });
});

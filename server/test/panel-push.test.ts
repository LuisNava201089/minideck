// Panel → iPad: al guardar, cada cliente autenticado recibe un welcome nuevo
// (y los estados que lo siguen) sin que se corte su conexión.
import { describe, expect, it } from "vitest";
import type { Action, Profile } from "../src/buttons.ts";
import type { MicState } from "../src/mic.ts";
import { replaceDeckProfiles } from "../src/server.ts";
import type { MicFeed } from "../src/server.ts";
import { hello, openClient, sleep, startServer } from "./helpers.ts";

const A: Profile[] = [
  { id: "general", name: "General", buttons: [{ id: "viejo", label: "Viejo", color: "#111111", action: { type: "media", key: "mute" } }] },
];
const B: Profile[] = [
  { id: "general", name: "General", buttons: [{ id: "nuevo", label: "Nuevo", color: "#222222", action: { type: "media", key: "volup" } }] },
  {
    id: "stream",
    name: "Stream",
    buttons: [{ id: "carpeta", label: "Carpeta", color: "#333333", type: "folder", buttons: [{ id: "adentro", label: "Adentro", color: "#444444", action: { type: "media", key: "next" } }] }],
  },
];

async function authed(port: number, token: string) {
  const client = await openClient(port);
  client.sendJson(hello(token));
  const welcome = await client.next();
  expect(welcome?.type).toBe("welcome");
  return client;
}

describe("replaceDeckProfiles", () => {
  it("manda el welcome nuevo a los autenticados, sin cortarlos, y los botones nuevos funcionan", async () => {
    const ran: Action[] = [];
    const h = await startServer({ profiles: A, runAction: async (action) => void ran.push(action) });
    const one = await authed(h.port, h.token);
    const two = await authed(h.port, h.token);

    expect(replaceDeckProfiles(h.server, B)).toBe(2);
    for (const client of [one, two]) {
      const welcome = await client.next();
      expect(welcome).toMatchObject({ type: "welcome", host: "equipo-de-prueba" });
      expect((welcome!.profiles as { id: string }[]).map((p) => p.id)).toEqual(["general", "stream"]);
      expect(welcome!.buttons).toEqual([{ id: "nuevo", label: "Nuevo", color: "#222222" }]);
      // Nunca la acción.
      expect(JSON.stringify(welcome)).not.toContain("volup");
    }

    // La conexión sigue viva: ping, botón nuevo (también dentro de una carpeta) y el borrado.
    one.sendJson({ type: "ping" });
    expect(await one.next()).toMatchObject({ type: "pong" });
    one.sendJson({ type: "press", id: "nuevo" });
    expect(await one.next()).toEqual({ type: "result", id: "nuevo", ok: true });
    one.sendJson({ type: "press", id: "adentro" });
    expect(await one.next()).toEqual({ type: "result", id: "adentro", ok: true });
    one.sendJson({ type: "press", id: "viejo" });
    expect(await one.next()).toEqual({ type: "result", id: "viejo", ok: false, error: "unknown_button" });
    expect(ran).toEqual([{ type: "media", key: "volup" }, { type: "media", key: "next" }]);

    one.destroy();
    two.destroy();
    await h.close();
  });

  it("una conexión sin autenticar no recibe nada; al autenticar ve los botones nuevos", async () => {
    const h = await startServer({ profiles: A });
    const waiting = await openClient(h.port);
    expect(replaceDeckProfiles(h.server, B)).toBe(0);
    await sleep(30);
    waiting.sendJson(hello(h.token));
    const first = await waiting.next();
    expect(first?.type).toBe("welcome");
    expect((first!.profiles as unknown[]).length).toBe(2);
    waiting.sendJson({ type: "ping" });
    // Lo siguiente es el pong: no había un welcome viejo encolado.
    expect((await waiting.next())?.type).toBe("pong");
    waiting.destroy();
    await h.close();
  });

  it("tras el welcome nuevo van obsState, y micState solo si ahora hay botones de micrófono", async () => {
    const listeners = new Set<(state: MicState) => void>();
    const mic: MicFeed = {
      current: () => ({ muted: true }),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const obs = { current: () => ({ connected: true, streaming: false, recording: false, paused: false, scene: "Juego", scenes: ["Juego"], muted: {} }), subscribe: () => () => {} };
    const h = await startServer({ profiles: A, mic, obs });
    const client = await authed(h.port, h.token);
    // Sin botones mic no hay micState (solo obsState tras el welcome).
    expect((await client.next())?.type).toBe("obsState");
    for (const listener of listeners) listener({ muted: false });

    const withMic: Profile[] = [{ id: "g", name: "G", buttons: [{ id: "m", label: "M", color: "#000000", action: { type: "mic", op: "toggle" } }] }];
    replaceDeckProfiles(h.server, withMic);
    expect((await client.next())?.type).toBe("welcome");
    expect((await client.next())?.type).toBe("obsState");
    expect(await client.next()).toEqual({ type: "micState", muted: true });
    // Ahora los cambios del micrófono sí llegan.
    for (const listener of listeners) listener({ muted: false });
    expect(await client.next()).toEqual({ type: "micState", muted: false });

    replaceDeckProfiles(h.server, A);
    expect((await client.next())?.type).toBe("welcome");
    expect((await client.next())?.type).toBe("obsState");
    for (const listener of listeners) listener({ muted: true });
    client.sendJson({ type: "ping" });
    expect((await client.next())?.type).toBe("pong");
    client.destroy();
    await h.close();
  });

  it("el candado de multi es compartido: con otra multi corriendo (p. ej. Probar del panel) responde busy", async () => {
    const lock = { running: false };
    const profiles: Profile[] = [
      { id: "g", name: "G", buttons: [{ id: "multi", label: "M", color: "#000000", action: { type: "multi", steps: [{ type: "media", key: "mute" }] } }] },
    ];
    const h = await startServer({ profiles, multiLock: lock });
    const client = await authed(h.port, h.token);
    lock.running = true;
    client.sendJson({ type: "press", id: "multi" });
    expect(await client.next()).toEqual({ type: "result", id: "multi", ok: false, error: "busy" });
    lock.running = false;
    client.sendJson({ type: "press", id: "multi" });
    // El runAction de prueba no manda progress: llega directo el resultado.
    expect(await client.next()).toEqual({ type: "result", id: "multi", ok: true });
    expect(lock.running).toBe(false);
    client.destroy();
    await h.close();
  });

  it("una multi en curso cuando se borra su botón termina igual (con la acción vieja)", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const profiles: Profile[] = [
      { id: "g", name: "G", buttons: [{ id: "larga", label: "L", color: "#000000", action: { type: "multi", steps: [{ type: "media", key: "mute" }] } }] },
    ];
    const h = await startServer({ profiles, runAction: () => gate });
    const client = await authed(h.port, h.token);
    client.sendJson({ type: "press", id: "larga" });
    await sleep(20);
    replaceDeckProfiles(h.server, A);
    expect((await client.next())?.type).toBe("welcome");
    release();
    expect(await client.next()).toEqual({ type: "result", id: "larga", ok: true });
    // Y ya no se puede volver a presionar.
    client.sendJson({ type: "press", id: "larga" });
    expect(await client.next()).toEqual({ type: "result", id: "larga", ok: false, error: "unknown_button" });
    client.destroy();
    await h.close();
  });

  it("una conexión que ya cerró su lado (FIN) no recibe ni cuenta", async () => {
    const h = await startServer({ profiles: A });
    const alive = await authed(h.port, h.token);
    const leaving = await authed(h.port, h.token);
    leaving.socket.end();
    await sleep(50);
    expect(replaceDeckProfiles(h.server, B)).toBe(1);
    expect((await alive.next())?.type).toBe("welcome");
    alive.destroy();
    leaving.destroy();
    await h.close();
  });

  it("no es un servidor de MiniDeck: error claro", async () => {
    const { createServer } = await import("node:net");
    expect(() => replaceDeckProfiles(createServer(), A)).toThrow(/no es un servidor de MiniDeck/);
  });
});

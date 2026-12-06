// Campo iconImage (hash de la imagen) en buttons.local.json y en el protocolo.
// Prioridad en el cliente: imagen > ícono Lucide > genérico. El welcome manda
// los dos (iconImage solo si el archivo existe) y la imagen se pide aparte.
import { describe, expect, it } from "vitest";
import { legacyButtons, parseDeck, serializeDeck, toPublic, toPublicProfile } from "../src/buttons.ts";
import type { Profile } from "../src/buttons.ts";
import { ICON_REQUESTS_PER_WINDOW, replaceDeckProfiles } from "../src/server.ts";
import { hello, openClient, startServer } from "./helpers.ts";
import type { Client } from "./helpers.ts";
import { makePng } from "./png-helpers.ts";

const H1 = "1".repeat(64);
const H2 = "2".repeat(64);
const H3 = "3".repeat(64);
const PNG1 = makePng({ width: 32, height: 32 });

const button = (extra: Record<string, unknown> = {}) => ({
  id: "boton",
  label: "Botón",
  color: "#112233",
  action: { type: "hotkey", keys: ["ctrl", "c"] },
  ...extra,
});
const deck = (...buttons: unknown[]) => ({ version: 2, profiles: [{ id: "general", name: "General", buttons }] });

describe("iconImage en buttons.local.json", () => {
  it("lenient (leer el archivo): acepta un hash bien formado aunque no exista", () => {
    const [profile] = parseDeck(deck(button({ iconImage: H1, icon: "star" })), "lenient");
    expect(profile?.buttons[0]).toMatchObject({ iconImage: H1, icon: "star" });
  });

  it("formato malo: error en lenient y en strict", () => {
    for (const bad of ["A".repeat(64), "1".repeat(63), "1".repeat(65), "../../x", 5, null, "", `${H1}.png`]) {
      for (const mode of ["lenient", "strict"] as const) {
        expect(() => parseDeck(deck(button({ iconImage: bad })), mode, () => true), `${String(bad)} ${mode}`).toThrow(/iconImage/);
      }
    }
  });

  it("strict (guardar): el hash tiene que estar en la carpeta de imágenes; sin comprobador, ninguno vale", () => {
    const has = (hash: string) => hash === H1;
    expect(() => parseDeck(deck(button({ iconImage: H1 })), "strict", has)).not.toThrow();
    expect(() => parseDeck(deck(button({ iconImage: H2 })), "strict", has)).toThrow(/iconImage/);
    expect(() => parseDeck(deck(button({ iconImage: H1 })), "strict")).toThrow(/iconImage/);
    // Carpetas también.
    const folder = { id: "carpeta", label: "C", color: "#000000", type: "folder", iconImage: H2, buttons: [] };
    expect(() => parseDeck(deck(folder), "strict", has)).toThrow(/iconImage/);
    expect(parseDeck(deck({ ...folder, iconImage: H1 }), "strict", has)[0]?.buttons[0]).toMatchObject({ iconImage: H1 });
  });

  it("serializeDeck lo conserva: parseDeck(serializeDeck(p)) da p", () => {
    const profiles = parseDeck(deck(button({ iconImage: H1 })), "lenient");
    const doc = serializeDeck(profiles);
    expect(doc.profiles[0]?.buttons[0]).toMatchObject({ iconImage: H1 });
    expect(parseDeck(doc, "lenient")).toEqual(profiles);
  });

  it("al cliente: iconImage solo si el archivo existe; icon (Lucide o por defecto) siempre", () => {
    const [profile] = parseDeck(deck(button({ iconImage: H1 }), button({ id: "otro", iconImage: H2, icon: "star" }), button({ id: "sin" })), "lenient") as Profile[];
    const has = (hash: string) => hash === H1;
    const items = profile!.buttons;
    expect(toPublic(items[0]!, has)).toMatchObject({ iconImage: H1, icon: "keyboard" });
    expect(toPublic(items[1]!, has)).not.toHaveProperty("iconImage");
    expect(toPublic(items[1]!, has)).toMatchObject({ icon: "star" });
    expect(toPublic(items[2]!, has)).not.toHaveProperty("iconImage");
    expect(toPublic(items[0]!)).not.toHaveProperty("iconImage");
    expect(toPublicProfile(profile!, has).buttons[0]).toMatchObject({ iconImage: H1 });
    // La lista vieja del welcome no lleva campos nuevos.
    expect(legacyButtons([profile!])[0]).toEqual({ id: "boton", label: "Botón", color: "#112233" });
  });
});

/** Almacén falso: H1 y H3 existen; H2 no. */
function fakeImages() {
  const files = new Map([[H1, PNG1], [H3, makePng({ width: 20, height: 20 })]]);
  const reads: string[] = [];
  return {
    reads,
    has: (hash: string) => files.has(hash),
    get: (hash: string) => {
      reads.push(hash);
      return files.get(hash) ?? null;
    },
  };
}

const PROFILES = parseDeck(deck(button({ iconImage: H1 }), button({ id: "roto", iconImage: H2 }), button({ id: "simple" })), "lenient");

/** Clientes abiertos: se cierran antes que el servidor aunque una aserción falle a mitad de camino. */
const openClients: Client[] = [];

async function closeAll(h: { close(): Promise<void> }): Promise<void> {
  for (const client of openClients.splice(0)) client.destroy();
  await h.close();
}

async function connect(port: number, token: string): Promise<{ client: Client; welcome: Record<string, unknown> }> {
  const client = await openClient(port);
  openClients.push(client);
  client.sendJson(hello(token));
  const welcome = (await client.next())!;
  return { client, welcome };
}

describe("protocolo: iconImage", () => {
  it("el welcome lleva el hash de las imágenes que existen", async () => {
    const h = await startServer({ profiles: PROFILES, iconImages: fakeImages() });
    try {
      const { client, welcome } = await connect(h.port, h.token);
      const buttons = (welcome.profiles as { buttons: Record<string, unknown>[] }[])[0]!.buttons;
      expect(buttons[0]).toMatchObject({ id: "boton", iconImage: H1, icon: "keyboard" });
      expect(buttons[1]).not.toHaveProperty("iconImage");
      expect(buttons[2]).not.toHaveProperty("iconImage");
      client.destroy();
    } finally {
      await closeAll(h);
    }
  });

  it("pedir una imagen del deck por hash: llega en base64, igual byte a byte", async () => {
    const h = await startServer({ profiles: PROFILES, iconImages: fakeImages() });
    try {
      const { client } = await connect(h.port, h.token);
      client.sendJson({ type: "iconImage", hash: H1 });
      const reply = await client.next();
      expect(reply).toEqual({ type: "iconImage", hash: H1, png: PNG1.toString("base64") });
      client.destroy();
    } finally {
      await closeAll(h);
    }
  });

  it("hash que no existe, o que existe pero ningún botón usa: not_found (sin leer el disco en el segundo caso)", async () => {
    const images = fakeImages();
    const h = await startServer({ profiles: PROFILES, iconImages: images });
    try {
      const { client } = await connect(h.port, h.token);
      for (const hash of [H2, H3, "f".repeat(64)]) {
        client.sendJson({ type: "iconImage", hash });
        expect(await client.next(), hash).toEqual({ type: "iconImage", hash, error: "not_found" });
      }
      expect(images.reads).not.toContain(H3);
      client.destroy();
    } finally {
      await closeAll(h);
    }
  });

  it("hash mal formado: bad_request sin repetir lo recibido; la conexión sigue", async () => {
    const h = await startServer({ profiles: PROFILES, iconImages: fakeImages() });
    try {
      const { client } = await connect(h.port, h.token);
      for (const hash of ["../../config.local.json", "1".repeat(65), "A".repeat(64), 42, null, undefined, { a: 1 }]) {
        client.sendJson({ type: "iconImage", hash });
        expect(await client.next(), String(hash)).toEqual({ type: "iconImage", hash: null, error: "bad_request" });
      }
      client.sendJson({ type: "ping" });
      expect((await client.next())?.type).toBe("pong");
      client.destroy();
    } finally {
      await closeAll(h);
    }
  });

  it("pedir una imagen sin autenticar: auth_failed y cierre, nunca la imagen", async () => {
    const images = fakeImages();
    const h = await startServer({ profiles: PROFILES, iconImages: images });
    try {
      const client = await openClient(h.port);
      client.sendJson({ type: "iconImage", hash: H1 });
      expect(await client.next()).toEqual({ type: "error", error: "auth_failed" });
      await client.closed;
      expect(images.reads).toEqual([]);
    } finally {
      await closeAll(h);
    }
  });

  it(`límite de frecuencia: el pedido ${ICON_REQUESTS_PER_WINDOW + 1} del minuto da rate_limited y la conexión sigue`, async () => {
    expect(ICON_REQUESTS_PER_WINDOW).toBe(300);
    const h = await startServer({ profiles: PROFILES, iconImages: fakeImages() });
    try {
      const { client } = await connect(h.port, h.token);
      for (let i = 0; i < ICON_REQUESTS_PER_WINDOW; i++) client.sendJson({ type: "iconImage", hash: H2 });
      for (let i = 0; i < ICON_REQUESTS_PER_WINDOW; i++) expect((await client.next())?.error).toBe("not_found");
      client.sendJson({ type: "iconImage", hash: H1 });
      expect(await client.next()).toEqual({ type: "iconImage", hash: H1, error: "rate_limited" });
      client.sendJson({ type: "ping" });
      expect((await client.next())?.type).toBe("pong");
      client.destroy();
    } finally {
      await closeAll(h);
    }
  });

  it("al reemplazar los botones (panel), el welcome nuevo y los pedidos usan los hashes nuevos", async () => {
    const h = await startServer({ profiles: PROFILES, iconImages: fakeImages() });
    try {
      const { client } = await connect(h.port, h.token);
      replaceDeckProfiles(h.server, parseDeck(deck(button({ iconImage: H3 })), "lenient"));
      const welcome = await client.next();
      expect((welcome?.profiles as { buttons: Record<string, unknown>[] }[])[0]!.buttons[0]).toMatchObject({ iconImage: H3 });
      client.sendJson({ type: "iconImage", hash: H1 });
      expect(await client.next()).toEqual({ type: "iconImage", hash: H1, error: "not_found" });
      client.sendJson({ type: "iconImage", hash: H3 });
      expect((await client.next())?.png).toBeTypeOf("string");
      client.destroy();
    } finally {
      await closeAll(h);
    }
  });
});

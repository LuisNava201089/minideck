// Panel: vista previa, "Obtener ícono", "Subir imagen" y "Quitar imagen", con
// las mismas guardias (token, Host, Origin, Sec-Fetch-Site, CSP). Y con el
// arranque completo: cargar, guardar y arrancar nunca llaman a PowerShell, a
// Steam ni al descargador; el welcome y el pedido por TCP usan el almacén.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUTTONS_FILE, serializeDeck } from "../src/buttons.ts";
import { CONFIG_FILE } from "../src/config.ts";
import { ICON_IMAGES_DIR } from "../src/data-files.ts";
import { IconError } from "../src/icon-error.ts";
import { MAX_UPLOAD_BYTES, createIconSources } from "../src/icon-sources.ts";
import type { IconRequest } from "../src/icon-sources.ts";
import { createIconStore } from "../src/icon-store.ts";
import { panelOf, start } from "../src/index.ts";
import type { StartOptions } from "../src/index.ts";
import { migrate } from "../src/migrate.ts";
import { createPanelServer } from "../src/panel/http.ts";
import type { PanelBackend, PanelServer } from "../src/panel/http.ts";
import type { ImageTools } from "../src/platform/image-tools.ts";
import type { Platform } from "../src/platform/index.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { hello, openClient } from "./helpers.ts";
import { post, raw, sameOrigin } from "./panel-helpers.ts";
import { HTML_BYTES, makePng } from "./png-helpers.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(prefix = "minideck-iconos-panel-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** GET que devuelve el cuerpo en bytes (raw() lo pasa a texto). */
function getBytes(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, headers: { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin", ...headers }, setHost: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const PNG = makePng({ width: 64, height: 64 });

async function panelWith(options: { obtain?: boolean; fetchError?: IconError } = {}) {
  const dir = tempDir();
  const store = createIconStore(dir);
  const fetched: string[] = [];
  const sources = createIconSources({
    store,
    fetchFavicon: async (url) => {
      fetched.push(url);
      if (options.fetchError) throw options.fetchError;
      return PNG;
    },
  });
  const requests: IconRequest[] = [];
  const backend: PanelBackend = {
    allowShell: false,
    platform: "windows",
    readDeck: () => ({ doc: serializeDeck([{ id: "general", name: "General", buttons: [] }]), rev: "r1" }),
    saveDeck: async () => ({ rev: "r2", notified: 0 }),
    status: () => ({
      clients: 0,
      obs: { configured: false, connected: false, scenes: [] },
      screen: { active: false, captures: 0 },
      pairing: { active: false, remainingMs: 0, gen: 0, end: null },
    }),
    newPairCode: () => ({ code: "123456", ttlMs: 120_000, gen: 1 }),
    async test() {},
    iconImage: (hash) => store.get(hash),
    iconSources: ["web", "upload"],
    ...(options.obtain === false
      ? {}
      : {
          obtainIcon: (req: IconRequest) => {
            requests.push(req);
            return sources.obtain(req);
          },
        }),
  };
  const server: PanelServer = createPanelServer({ backend, sleep: async () => {} });
  cleanups.push(() => server.close());
  await server.listen(0);
  const port = (server.server.address() as AddressInfo).port;
  return { server, port, token: server.token, store, requests, fetched };
}

describe("panel: vista previa (GET api/icon-image/<hash>)", () => {
  it("entrega el PNG con image/png, nosniff y la CSP del panel", async () => {
    const p = await panelWith();
    const hash = p.store.put(PNG);
    const res = await getBytes(p.port, `/${p.token}/api/icon-image/${hash}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(res.body.equals(PNG)).toBe(true);
  });

  it("hash que no existe o mal formado: 404 sin contenido de imagen", async () => {
    const p = await panelWith();
    p.store.put(PNG);
    for (const hash of ["f".repeat(64), "F".repeat(64), "../config.local.json", "..%2fconfig.local.json", "a".repeat(63), `${"a".repeat(64)}/x`, ""]) {
      const res = await getBytes(p.port, `/${p.token}/api/icon-image/${hash}`);
      expect(res.status, hash).toBe(404);
      expect(res.headers["content-type"], hash).not.toBe("image/png");
    }
  });

  it("sin token, con Host ajeno o desde otro origen: 403", async () => {
    const p = await panelWith();
    const hash = p.store.put(PNG);
    expect((await getBytes(p.port, `/otro-token/api/icon-image/${hash}`)).status).toBe(403);
    expect((await getBytes(p.port, `/${p.token}/api/icon-image/${hash}`, { host: `evil.example:${p.port}` })).status).toBe(403);
    expect((await getBytes(p.port, `/${p.token}/api/icon-image/${hash}`, { origin: "http://evil.example" })).status).toBe(403);
    expect((await getBytes(p.port, `/${p.token}/api/icon-image/${hash}`, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  });
});

describe("panel: Obtener ícono (POST api/icon/fetch)", () => {
  it("web: llama al descargador recién ahora y devuelve el hash", async () => {
    const p = await panelWith();
    expect(p.fetched).toEqual([]);
    const res = await post(p.port, p.token, "api/icon/fetch", { source: "web", url: "https://ejemplo.com/" });
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body) as { ok: boolean; hash: string };
    expect(body).toEqual({ ok: true, hash: p.store.put(PNG) });
    expect(p.fetched).toEqual(["https://ejemplo.com/"]);
    expect(p.requests).toEqual([{ source: "web", url: "https://ejemplo.com/" }]);
  });

  it("sin Origin, sin token, sin JSON o desde otro sitio: 403 y no se llama a nada", async () => {
    const p = await panelWith();
    const body = JSON.stringify({ source: "web", url: "https://ejemplo.com/" });
    const path = `/${p.token}/api/icon/fetch`;
    const attempts = [
      raw(p.port, { method: "POST", path, headers: { "content-type": "application/json" }, body }),
      raw(p.port, { method: "POST", path: "/otro/api/icon/fetch", headers: sameOrigin(p.port), body }),
      raw(p.port, { method: "POST", path, headers: { ...sameOrigin(p.port), "content-type": "text/plain" }, body }),
      raw(p.port, { method: "POST", path, headers: { ...sameOrigin(p.port), origin: "http://evil.example" }, body }),
      raw(p.port, { method: "POST", path, headers: { ...sameOrigin(p.port), "sec-fetch-site": "same-site" }, body }),
      raw(p.port, { method: "GET", path }),
    ];
    for (const res of await Promise.all(attempts)) expect(res.status).toBe(403);
    expect(p.requests).toEqual([]);
    expect(p.fetched).toEqual([]);
  });

  it("pedido mal formado: 400 bad_request sin llamar a nada", async () => {
    const p = await panelWith();
    for (const body of [
      { source: "shell", url: "x" },
      { source: "web" },
      { source: "web", url: 5 },
      { source: "web", url: `https://ejemplo.com/${"a".repeat(2100)}` },
      { source: "app", url: "C:\\a.exe" },
      { source: "steam", target: "steam://rungameid/1" },
      { source: "upload", data: "AAAA" },
    ]) {
      const res = await post(p.port, p.token, "api/icon/fetch", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(JSON.parse(res.body).error).toBe("bad_request");
    }
    expect(p.requests).toEqual([]);
  });

  it("errores de la fuente salen como código, sin rutas ni URLs", async () => {
    const blocked = await panelWith({ fetchError: new IconError("blocked") });
    const res = await post(blocked.port, blocked.token, "api/icon/fetch", { source: "web", url: "http://interno.ejemplo.com/" });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: false, error: "blocked" });
    expect(res.body).not.toContain("interno");
  });

  it("sin fuentes en el backend: unsupported", async () => {
    const p = await panelWith({ obtain: false });
    const res = await post(p.port, p.token, "api/icon/fetch", { source: "web", url: "https://ejemplo.com/" });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: false, error: "unsupported" });
  });

  it("/api/deck dice qué fuentes hay", async () => {
    const p = await panelWith();
    const res = await raw(p.port, { path: `/${p.token}/api/deck`, headers: { "sec-fetch-site": "same-origin" } });
    expect(JSON.parse(res.body).iconSources).toEqual(["web", "upload"]);
  });
});

describe("panel: Subir imagen (POST api/icon/upload)", () => {
  it("PNG válido en base64: se guarda y la vista previa lo entrega", async () => {
    const p = await panelWith();
    const res = await post(p.port, p.token, "api/icon/upload", { data: PNG.toString("base64") });
    expect(res.status).toBe(200);
    const { hash } = JSON.parse(res.body) as { hash: string };
    expect((await getBytes(p.port, `/${p.token}/api/icon-image/${hash}`)).body.equals(PNG)).toBe(true);
  });

  it("basura: 400 invalid_image sin crash; el panel sigue respondiendo", async () => {
    const p = await panelWith();
    const res = await post(p.port, p.token, "api/icon/upload", { data: HTML_BYTES.toString("base64") });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ ok: false, error: "invalid_image" });
    expect((await post(p.port, p.token, "api/icon/upload", { data: PNG.toString("base64") })).status).toBe(200);
  });

  it(`más de ${MAX_UPLOAD_BYTES} bytes: 413 too_large sin llegar a la fuente`, async () => {
    const p = await panelWith();
    const res = await post(p.port, p.token, "api/icon/upload", { data: Buffer.alloc(MAX_UPLOAD_BYTES + 1, 1).toString("base64") });
    expect(res.status).toBe(413);
    expect(JSON.parse(res.body).error).toBe("too_large");
    expect(p.requests).toEqual([]);
  });

  it("base64 inválido o que no es string: 400 bad_request", async () => {
    const p = await panelWith();
    for (const data of ["@@@@", "AAA=A", 5, null, ["AAAA"]]) {
      const res = await post(p.port, p.token, "api/icon/upload", { data });
      expect(res.status, String(data)).toBe(400);
      expect(JSON.parse(res.body).error).toBe("bad_request");
    }
    expect(p.requests).toEqual([]);
  });
});

// ---------------------------------------------------------------- arranque completo

function countingTools() {
  const calls: string[] = [];
  const tools: ImageTools = {
    async extractFileIcon() {
      calls.push("extract");
    },
    async extractIconFile() {
      calls.push("extractIconFile");
    },
    async convertImage() {
      calls.push("convert");
    },
    async steamDir() {
      calls.push("steamDir");
      return null;
    },
  };
  return { tools, calls };
}

function testPlatform(tools: ImageTools): Platform {
  const base = createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    runSync: () => ({ status: 0 }),
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
    spawnPicker: () => {
      throw new Error("las pruebas no abren diálogos");
    },
  });
  return { ...base, imageTools: tools };
}

function writeConfig(dir: string): void {
  const token = randomBytes(32).toString("hex");
  writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ port: 47800, token, allowShell: false, panel: true }, null, 2));
}

function writeButtons(dir: string, buttons: unknown[]): void {
  writeFileSync(join(dir, BUTTONS_FILE), JSON.stringify({ version: 2, profiles: [{ id: "general", name: "General", buttons }] }, null, 2));
}

async function boot(dir: string, tools: ImageTools, extra: Partial<StartOptions> = {}) {
  const out: string[] = [];
  const fetched: string[] = [];
  const server: Server = start({
    dir,
    platform: testPlatform(tools),
    print: (line) => out.push(line),
    printError: (line) => out.push(line),
    port: 0,
    panelPort: 0,
    listenHost: "127.0.0.1",
    hostName: "equipo-de-prueba",
    exit: () => {},
    fetchFavicon: async (url) => {
      fetched.push(url);
      return PNG;
    },
    ...extra,
  });
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  if (!server.listening) await once(server, "listening");
  const handle = panelOf(server);
  await handle?.ready;
  const panelPort = Number(new URL((await handle?.ready) ?? "http://x:0").port);
  return { server, out, fetched, panelPort, token: handle?.panel.token ?? "", port: (server.address() as AddressInfo).port };
}

const BTN = (extra: Record<string, unknown>) => ({ id: "web", label: "Web", color: "#112233", action: { type: "url", url: "https://ejemplo.com/" }, ...extra });

describe("arranque completo", () => {
  it("cargar, guardar y arrancar nunca llaman a PowerShell, a Steam ni al descargador (contadores en 0)", async () => {
    const dir = tempDir();
    copyFileSync(join(import.meta.dirname, "..", "buttons.example.json"), join(dir, "buttons.example.json"));
    writeConfig(dir);
    const hash = createIconStore(dir).put(PNG);
    writeButtons(dir, [
      BTN({ iconImage: hash }),
      { id: "juego", label: "Juego", color: "#223344", action: { type: "url", url: "steam://rungameid/440" } },
      { id: "app", label: "App", color: "#334455", action: { type: "open", target: "C:\\Juegos\\juego.exe" } },
    ]);
    const counting = countingTools();
    const b = await boot(dir, counting.tools);
    const deck = JSON.parse((await raw(b.panelPort, { path: `/${b.token}/api/deck`, headers: { "sec-fetch-site": "same-origin" } })).body);
    const saved = await post(b.panelPort, b.token, "api/save", { doc: deck.doc, rev: deck.rev });
    expect(saved.status).toBe(200);
    expect(counting.calls).toEqual([]);
    expect(b.fetched).toEqual([]);
  });

  it("el welcome lleva el hash y el iPad pide la imagen por TCP", async () => {
    const dir = tempDir();
    writeConfig(dir);
    const hash = createIconStore(dir).put(PNG);
    writeButtons(dir, [BTN({ iconImage: hash })]);
    const b = await boot(dir, countingTools().tools);
    const token = JSON.parse((await import("node:fs")).readFileSync(join(dir, CONFIG_FILE), "utf8")).token as string;
    const client = await openClient(b.port);
    cleanups.push(() => client.destroy());
    client.sendJson(hello(token));
    const welcome = await client.next();
    expect((welcome?.profiles as { buttons: Record<string, unknown>[] }[])[0]!.buttons[0]).toMatchObject({ iconImage: hash });
    client.sendJson({ type: "iconImage", hash });
    // Se salta lo que no sea la respuesta (sin OBS ni mic no debería haber nada más).
    let reply = await client.next();
    for (let i = 0; i < 5 && reply !== null && reply.type !== "iconImage" && reply.type !== "error"; i++) reply = await client.next();
    expect(reply).toEqual({ type: "iconImage", hash, png: PNG.toString("base64") });
  });

  it("al arrancar: borra temporales e imágenes sin uso, conserva las usadas y avisa de las que faltan", async () => {
    const dir = tempDir();
    writeConfig(dir);
    const store = createIconStore(dir);
    const used = store.put(PNG);
    const orphan = store.put(makePng({ width: 20, height: 20 }));
    writeFileSync(join(store.dir, "tmp-00112233445566778899.part"), "x");
    const missing = "e".repeat(64);
    writeButtons(dir, [BTN({ iconImage: used }), BTN({ id: "falta", iconImage: missing })]);
    const b = await boot(dir, countingTools().tools);
    expect(existsSync(join(dir, ICON_IMAGES_DIR)) ? readdirSync(join(dir, ICON_IMAGES_DIR)) : []).toEqual([`${used}.png`]);
    expect(existsSync(join(dir, ICON_IMAGES_DIR, `${orphan}.png`))).toBe(false);
    expect(b.out.some((line) => line.includes('"falta"') && /imagen/.test(line))).toBe(true);
    expect(b.out.join("\n")).not.toContain(dir);
  });

  it("guardar con un iconImage que no está en la carpeta: 400 invalid; con uno que está: 200", async () => {
    const dir = tempDir();
    writeConfig(dir);
    writeButtons(dir, [BTN({})]);
    const b = await boot(dir, countingTools().tools);
    const deck = JSON.parse((await raw(b.panelPort, { path: `/${b.token}/api/deck`, headers: { "sec-fetch-site": "same-origin" } })).body);
    const doc = deck.doc as { profiles: { buttons: Record<string, unknown>[] }[] };
    doc.profiles[0]!.buttons[0]!.iconImage = "d".repeat(64);
    const bad = await post(b.panelPort, b.token, "api/save", { doc, rev: deck.rev });
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body).error).toBe("invalid");
    const uploaded = JSON.parse((await post(b.panelPort, b.token, "api/icon/upload", { data: PNG.toString("base64") })).body) as { hash: string };
    doc.profiles[0]!.buttons[0]!.iconImage = uploaded.hash;
    expect((await post(b.panelPort, b.token, "api/save", { doc, rev: deck.rev })).status).toBe(200);
    // Quitar imagen: se borra el campo y se guarda.
    const again = JSON.parse((await raw(b.panelPort, { path: `/${b.token}/api/deck`, headers: { "sec-fetch-site": "same-origin" } })).body);
    delete again.doc.profiles[0].buttons[0].iconImage;
    expect((await post(b.panelPort, b.token, "api/save", { doc: again.doc, rev: again.rev })).status).toBe(200);
  });
});

describe("migración", () => {
  it("--migrate-from copia iconos/: las imágenes llegan iguales byte a byte, una con hash que no calza no, y nada dice 'no se migran'", () => {
    const root = tempDir("minideck-migra-iconos-");
    const from = join(root, "origen");
    const to = join(root, "destino");
    mkdirSync(from);
    writeConfig(from);
    const store = createIconStore(from);
    const hashes = [store.put(PNG), store.put(makePng({ width: 20, height: 20 }))];
    // Un PNG válido guardado con el nombre de otro hash: no se copia.
    const wrong = `${"d".repeat(64)}.png`;
    writeFileSync(join(store.dir, wrong), PNG);
    const warns: string[] = [];
    const platform = createWindowsPlatform({ account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba", env: {}, runSync: () => ({ status: 0 }) });
    const result = migrate({ from, to, platform, warn: (line) => warns.push(line) });
    expect(result.code).toBe(0);
    expect(existsSync(join(to, ICON_IMAGES_DIR))).toBe(true);
    expect(readdirSync(join(to, ICON_IMAGES_DIR)).sort()).toEqual(hashes.map((hash) => `${hash}.png`).sort());
    for (const hash of hashes) {
      expect(readFileSync(join(to, ICON_IMAGES_DIR, `${hash}.png`)).equals(readFileSync(join(store.dir, `${hash}.png`)))).toBe(true);
      // El almacén del destino las sirve (revalida PNG y hash).
      expect(createIconStore(to).get(hash)?.equals(readFileSync(join(store.dir, `${hash}.png`)))).toBe(true);
    }
    expect(existsSync(join(to, ICON_IMAGES_DIR, wrong))).toBe(false);
    expect(warns.filter((line) => /imagen/i.test(line))).toHaveLength(1);
    const text = [...warns, result.message].join("\n");
    expect(text).not.toContain(root);
    expect(text).not.toMatch(/no se migran/);
    expect(readFileSync(join(import.meta.dirname, "..", "src", "migrate.ts"), "utf8")).not.toMatch(/no se migran/);
  });
});

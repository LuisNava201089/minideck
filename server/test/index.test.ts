// Arranque completo (src/index.ts) en una carpeta temporal, en 127.0.0.1 y
// con puerto efímero. La plataforma es de prueba: sin icacls ni teclado real.
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_FILE } from "../src/config.ts";
import { start } from "../src/index.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { hello, newToken, openClient, sleep, until } from "./helpers.ts";

const servers: Server[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function newDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "minideck-test-"));
  tempDirs.push(dir);
  copyFileSync(join(import.meta.dirname, "..", "buttons.example.json"), join(dir, "buttons.example.json"));
  return dir;
}

function testPlatform(icaclsStatus = 0) {
  return createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    runSync: () => ({ status: icaclsStatus }),
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
  });
}

/** Arranca y espera a que esté escuchando. Devuelve todo lo que imprimió. */
async function boot(dir: string, icaclsStatus = 0) {
  const out: string[] = [];
  const err: string[] = [];
  const server = start({
    dir,
    platform: testPlatform(icaclsStatus),
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    port: 0,
    listenHost: "127.0.0.1",
    panelPort: 0,
    hostName: "equipo-de-prueba",
    exit: () => {},
  });
  servers.push(server);
  if (!server.listening) await once(server, "listening");
  const stop = async (): Promise<void> => {
    servers.splice(servers.indexOf(server), 1);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return { out, err, port: (server.address() as AddressInfo).port, stop };
}

function savedToken(dir: string): string {
  return (JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8")) as { token: string }).token;
}

function count(lines: string[], needle: string): number {
  return lines.join("\n").split(needle).length - 1;
}

/** Un login bueno y uno malo, para que el log del servidor tenga contenido. */
async function useServer(port: number, token: string): Promise<void> {
  const good = await openClient(port);
  good.sendJson(hello(token));
  expect((await good.next())?.type).toBe("welcome");
  good.destroy();
  await good.closed;
  const bad = await openClient(port);
  bad.sendJson(hello(newToken()));
  expect(await bad.next()).toEqual({ type: "error", error: "auth_failed" });
  await bad.closed;
}

describe("index.ts: arranque", () => {
  it("el token se imprime una sola vez, y solo en el primer arranque", async () => {
    const dir = newDir();

    const first = await boot(dir);
    const token = savedToken(dir);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    await useServer(first.port, token);
    await first.stop();
    expect(count(first.out, token)).toBe(1);
    expect(first.out.join("\n")).toContain("Primer arranque");
    expect(first.out.some((line) => line.includes("cliente autenticado"))).toBe(true);
    expect(first.err).toEqual([]);

    // Segundo y tercer arranque: mismo token, pero ya no sale por ningún lado.
    for (let i = 0; i < 2; i++) {
      const again = await boot(dir);
      expect(savedToken(dir)).toBe(token);
      await useServer(again.port, token);
      await again.stop();
      const all = [...again.out, ...again.err].join("\n");
      expect(all).not.toContain(token);
      expect(all).not.toContain(token.slice(0, 16));
      expect(all).not.toMatch(/[0-9a-f]{32}/);
      expect(all).not.toContain("Primer arranque");
      // Sí arrancó y registró actividad.
      expect(all).toContain("MiniDeck escuchando");
      expect(all).toContain("cliente autenticado");
      expect(all).toContain("autenticación fallida");
    }
  });

  it("con puerto 0 el log muestra el puerto real que eligió el sistema", async () => {
    const booted = await boot(newDir());
    await booted.stop();
    expect(booted.port).toBeGreaterThan(0);
    expect(booted.out).toContain(`MiniDeck escuchando en el puerto ${booted.port} (TCP).`);
    expect(booted.out.join("\n")).not.toContain("puerto 0 ");
  });

  it("cada carpeta nueva genera su propio token", async () => {
    const a = newDir();
    const b = newDir();
    await (await boot(a)).stop();
    await (await boot(b)).stop();
    expect(savedToken(a)).not.toBe(savedToken(b));
  });

  it("si no se pueden restringir los permisos, avisa una vez sin repetir el token", async () => {
    const dir = newDir();
    const first = await boot(dir, 5);
    const token = savedToken(dir);
    await first.stop();
    expect(first.out.filter((line) => line.includes("icacls"))).toHaveLength(1);
    // El token sigue saliendo una sola vez: la del cartel del primer arranque.
    expect(count(first.out, token)).toBe(1);
  });

  it("el servidor arrancado así usa el host y los botones de la carpeta, sin exponer acciones", async () => {
    const dir = newDir();
    const { port, stop } = await boot(dir);
    const client = await openClient(port);
    client.sendJson(hello(savedToken(dir)));
    const welcome = await client.next();
    expect(welcome?.type).toBe("welcome");
    expect(welcome?.host).toBe("equipo-de-prueba");
    const buttons = welcome?.buttons as Record<string, unknown>[];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) expect(Object.keys(button).sort()).toEqual(["color", "id", "label"]);
    client.destroy();
    await client.closed;
    await stop();
  });
});

/** Arranca en modo pair con stdin inyectable. */
async function bootPair(dir: string, stdin?: PassThrough & { isTTY?: boolean }, pairing = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const server = start({
    dir,
    platform: testPlatform(),
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    port: 0,
    listenHost: "127.0.0.1",
    panelPort: 0,
    hostName: "equipo-de-prueba",
    exit: () => {},
    pair: true,
    stdin,
    pairing,
  });
  servers.push(server);
  if (!server.listening) await once(server, "listening");
  return { out, err, port: (server.address() as AddressInfo).port };
}

/** Los códigos que la consola mostró, en orden. */
function shownCodes(lines: string[]): string[] {
  return lines.flatMap((line) => /Código de emparejamiento: ([0-9]{6})$/.exec(line)?.[1] ?? []);
}

function pairMsg(code: string): Record<string, unknown> {
  return { type: "pair", code, client: "vitest", version: "0.3.0" };
}

async function tryPair(port: number, code: string): Promise<Record<string, unknown> | null> {
  const c = await openClient(port);
  c.sendJson(pairMsg(code));
  const answer = await c.next();
  c.destroy();
  await c.closed;
  return answer;
}

/** Un login con el token y un press: el servidor funciona como con npm start. */
async function worksNormally(port: number, token: string): Promise<void> {
  const c = await openClient(port);
  c.sendJson(hello(token));
  const welcome = await c.next();
  expect(welcome?.type).toBe("welcome");
  c.sendJson({ type: "ping" });
  expect(await c.next()).toMatchObject({ type: "pong" });
  c.destroy();
  await c.closed;
}

function tty(): PassThrough & { isTTY?: boolean } {
  const stream = new PassThrough() as PassThrough & { isTTY?: boolean };
  stream.isTTY = true;
  return stream;
}

describe("index.ts: npm run pair", () => {
  it("muestra un código de 6 dígitos y Enter = nuevo código; nunca el token", async () => {
    const dir = newDir();
    await boot(dir).then((b) => b.stop());
    const token = savedToken(dir);
    const { out, port } = await bootPair(dir, tty());
    const [code] = shownCodes(out);
    expect(code).toMatch(/^[0-9]{6}$/);
    expect(out.join("\n")).toContain("Enter = nuevo código");
    expect(out.join("\n")).toContain("120 s");
    const paired = await tryPair(port, code as string);
    expect(paired).toEqual({ type: "paired", token, host: "equipo-de-prueba" });
    expect(out.join("\n")).toContain("Equipo emparejado");
    // El token no aparece en nada de lo impreso en modo pair.
    expect(count(out, token)).toBe(0);
  });

  it("después de emparejar sigue funcionando igual que npm start", async () => {
    const dir = newDir();
    await boot(dir).then((b) => b.stop());
    const { out, port } = await bootPair(dir, tty());
    const paired = await tryPair(port, shownCodes(out)[0] as string);
    await worksNormally(port, paired?.token as string);
    await worksNormally(port, savedToken(dir));
  });

  it("después de que vence el código sigue funcionando igual que npm start", async () => {
    const dir = newDir();
    await boot(dir).then((b) => b.stop());
    let t = 0;
    const { out, port } = await bootPair(dir, tty(), { now: () => t });
    const [code] = shownCodes(out);
    t = 120_000;
    expect(await tryPair(port, code as string)).toEqual({ type: "error", error: "auth_failed", detail: "pairing_off" });
    expect(out.join("\n")).toContain("venció");
    await worksNormally(port, savedToken(dir));
  });

  it("Enter genera un código nuevo, anula el anterior y reinicia los 10 fallos", async () => {
    const dir = newDir();
    await boot(dir).then((b) => b.stop());
    const codes = ["111111", "222222", "333333"];
    const stdin = tty();
    const { out, port } = await bootPair(dir, stdin, { generate: () => codes.shift() as string });
    expect(shownCodes(out)).toEqual(["111111"]);
    // 2 fallos contra el primero (menos de 5: la IP no se bloquea).
    for (let i = 0; i < 2; i++) expect((await tryPair(port, "000000"))?.error).toBe("auth_failed");
    stdin.write("\n");
    await until(() => shownCodes(out).length === 2);
    expect(shownCodes(out)).toEqual(["111111", "222222"]);
    expect(out.join("\n")).not.toContain("venció");
    // El anterior ya no vale; el nuevo sí.
    expect(await tryPair(port, "111111")).toEqual({ type: "error", error: "auth_failed" });
    expect((await tryPair(port, "222222"))?.type).toBe("paired");
  });

  it("Enter tras emparejar (\\r\\n de Windows) da otro código que también sirve", async () => {
    const dir = newDir();
    await boot(dir).then((b) => b.stop());
    const codes = ["111111", "222222"];
    const stdin = tty();
    const { out, port } = await bootPair(dir, stdin, { generate: () => codes.shift() as string });
    expect((await tryPair(port, "111111"))?.type).toBe("paired");
    stdin.write("\r\n");
    await until(() => shownCodes(out).length === 2);
    expect((await tryPair(port, "222222"))?.type).toBe("paired");
  });

  it("sin TTY, Enter se ignora sin errores y no se ofrece", async () => {
    const dir = newDir();
    await boot(dir).then((b) => b.stop());
    const stdin = new PassThrough();
    const { out, err, port } = await bootPair(dir, stdin);
    expect(out.join("\n")).not.toContain("Enter = nuevo código");
    stdin.write("\n\n");
    stdin.end();
    await sleep(30);
    expect(shownCodes(out)).toHaveLength(1);
    expect(err).toEqual([]);
    expect((await tryPair(port, shownCodes(out)[0] as string))?.type).toBe("paired");
  });

  it("sin stdin también arranca", async () => {
    const dir = newDir();
    const { out } = await bootPair(dir);
    expect(shownCodes(out)).toHaveLength(1);
  });

  it("npm start (sin pair) no muestra código y pair responde pairing_off", async () => {
    const dir = newDir();
    const { out, port } = await boot(dir);
    expect(shownCodes(out)).toEqual([]);
    expect(await tryPair(port, "123456")).toEqual({ type: "error", error: "auth_failed", detail: "pairing_off" });
  });
});

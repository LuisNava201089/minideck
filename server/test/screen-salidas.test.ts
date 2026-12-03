// El ffmpeg de la captura nunca queda huérfano: una prueba por cada forma en
// que puede terminar la conexión de quien mira, y por cada forma de cerrar el
// servidor. Todo con el ffmpeg falso; el anfitrión real es un proceso hijo.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_FILE } from "../src/config.ts";
import { MAX_AUTHED } from "../src/server.ts";
import { sleep, until } from "./helpers.ts";
import { loginScreen, pidAlive, startRig } from "./screen-helpers.ts";
import type { Rig, ScreenClient } from "./screen-helpers.ts";

let rig: Rig | undefined;
const tempDirs: string[] = [];
const hosts: ChildProcess[] = [];
const strayPids: number[] = [];

afterEach(async () => {
  await rig?.close();
  rig = undefined;
  for (const host of hosts.splice(0)) host.kill();
  for (const pid of strayPids.splice(0)) {
    try {
      process.kill(pid);
    } catch {
      // ya murió
    }
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Cliente autenticado que ya está mirando la pantalla; devuelve también el pid de la captura. */
async function watcher(r: Rig, connect: () => Promise<ScreenClient> = () => r.connect()) {
  const client = await connect();
  client.sendJson({ type: "screen", action: "start" });
  expect(await client.nextJsonOfType("screenState")).toMatchObject({ active: true });
  expect(r.hub.activePids).toHaveLength(1);
  const pid = r.hub.activePids[0]!;
  expect(pidAlive(pid)).toBe(true);
  return { client, pid };
}

async function expectNoOrphan(r: Rig, pid: number): Promise<void> {
  await until(() => !pidAlive(pid), 5000);
  await until(() => r.hub.activePids.length === 0, 5000);
}

describe("salidas de la conexión: el ffmpeg muere", () => {
  it("close: el cliente destruye el socket", async () => {
    rig = await startRig();
    const { client, pid } = await watcher(rig);
    client.destroy();
    await expectNoOrphan(rig, pid);
  });

  it("close: el cliente cierra con FIN limpio (socket.end)", async () => {
    rig = await startRig();
    const { client, pid } = await watcher(rig);
    client.socket.end();
    await expectNoOrphan(rig, pid);
  });

  it("reject por idle_timeout", async () => {
    rig = await startRig({ server: { idleTimeoutMs: 700 } });
    const { client, pid } = await watcher(rig);
    expect(await client.nextJsonOfType("error")).toEqual({ type: "error", error: "idle_timeout" });
    await expectNoOrphan(rig, pid);
  });

  it("reject por bad_frame (tipo de frame desconocido)", async () => {
    rig = await startRig();
    const { client, pid } = await watcher(rig);
    client.sendRaw(Buffer.from([0x7f, 0, 0, 0, 0]));
    expect(await client.nextJsonOfType("error")).toEqual({ type: "error", error: "bad_frame" });
    await expectNoOrphan(rig, pid);
  });

  it("drop: un login nuevo desaloja al más inactivo, que era quien miraba", async () => {
    rig = await startRig();
    const r = rig;
    // El que mira entra primero: su último frame es el más viejo.
    const { client, pid } = await watcher(r);
    const others: ScreenClient[] = [];
    for (let i = 0; i < MAX_AUTHED - 1; i++) others.push(await r.connect());
    // Cupo lleno: este login desaloja al más inactivo.
    others.push(await r.connect());
    await client.closed;
    await expectNoOrphan(r, pid);
    // Los demás siguen vivos.
    others[0]!.sendJson({ type: "ping" });
    expect(await others[0]!.nextJsonOfType("pong")).toMatchObject({ type: "pong" });
  });

  it("reap: el socket ya murió pero su close no llegó; una conexión nueva lo cosecha", async () => {
    rig = await startRig();
    const r = rig;
    const serverSide: Socket[] = [];
    r.harness.server.on("connection", (socket: Socket) => serverSide.push(socket));
    const { pid } = await watcher(r);
    expect(serverSide).toHaveLength(1);

    // En el mismo tick: se destruye el socket (su "close" llega después) y entra otra conexión.
    serverSide[0]!.destroy();
    r.harness.server.emit("connection", new Socket());
    // La cosecha corre síncrona: no hay que esperar al close.
    expect(r.hub.activePids).toEqual([]);
    await until(() => !pidAlive(pid), 5000);
  });
});

describe("cierre del servidor", () => {
  it("server.close() con el cliente aún conectado: el ffmpeg muere y un start responde capture_stopped", async () => {
    rig = await startRig();
    const { client, pid } = await watcher(rig);
    rig.harness.server.close();
    await expectNoOrphan(rig, pid);
    expect(client.socket.destroyed).toBe(false);

    client.sendJson({ type: "screen", action: "start" });
    expect(await client.nextJsonWhere((m) => m.type === "screenState" && m.error !== undefined)).toMatchObject({
      active: false,
      error: "capture_stopped",
    });
    expect(rig.spawned).toHaveLength(1);
  });
});

// ------------------------------------------------------- anfitrión real

interface Host {
  child: ChildProcess;
  dir: string;
  client: ScreenClient;
  /** Pid del ffmpeg falso, leído de su pidfile. */
  pid: number;
  exited: Promise<number | null>;
  send(order: string): void;
}

async function startHost(): Promise<Host> {
  const dir = mkdtempSync(join(tmpdir(), "minideck-host-"));
  tempDirs.push(dir);
  copyFileSync(join(import.meta.dirname, "..", "buttons.example.json"), join(dir, "buttons.example.json"));
  const script = join(import.meta.dirname, "fixtures", "screen-host.ts");
  const child = spawn(process.execPath, [script, dir], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  hosts.push(child);
  child.stderr!.resume();
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));

  const port = await new Promise<number>((resolve, reject) => {
    let text = "";
    child.stdout!.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
      const found = /"port":(\d+)/.exec(text);
      if (found) resolve(Number(found[1]));
    });
    child.once("exit", () => reject(new Error("el anfitrión terminó antes de escuchar")));
  });
  const token = (JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8")) as { token: string }).token;
  const client = await loginScreen(port, token);
  client.sendJson({ type: "screen", action: "start" });
  expect(await client.nextJsonOfType("screenState")).toMatchObject({ active: true });
  await until(() => client.jpegCount >= 1, 8000);
  const pidFile = readdirSync(dir).find((name) => /^ffmpeg-\d+\.pid$/.test(name));
  expect(pidFile).toBeDefined();
  const pid = Number(readFileSync(join(dir, pidFile!), "utf8"));
  strayPids.push(pid);
  expect(pidAlive(pid)).toBe(true);
  return { child, dir, client, pid, exited, send: (order) => child.stdin!.write(order + "\n") };
}

describe("anfitrión real: ninguna salida deja un ffmpeg huérfano", { timeout: 20_000 }, () => {
  it("(a) doble Ctrl+C: el anfitrión termina y el ffmpeg murió", async () => {
    const host = await startHost();
    host.send("sigint2");
    expect(await host.exited).toBe(0);
    await until(() => !pidAlive(host.pid), 5000);
  });

  it("(b) un solo Ctrl+C: el anfitrión sigue y el ffmpeg también", async () => {
    const host = await startHost();
    host.send("sigint1");
    // El anfitrión sigue atendiendo: el ping vuelve después de la orden.
    host.client.sendJson({ type: "ping" });
    expect(await host.client.nextJsonOfType("pong")).toMatchObject({ type: "pong" });
    await sleep(300);
    expect(host.child.exitCode).toBeNull();
    expect(pidAlive(host.pid)).toBe(true);
    const seen = host.client.jpegCount;
    await until(() => host.client.jpegCount > seen, 3000);
    // Limpieza: sin esto el ffmpeg sobreviviría a la prueba.
    host.child.kill();
    await host.exited;
    await until(() => !pidAlive(host.pid), 5000);
  });

  it("(c) error fatal sin atrapar: código distinto de 0 y el ffmpeg murió", async () => {
    const host = await startHost();
    host.send("throw");
    const code = await host.exited;
    expect(code).not.toBe(0);
    expect(code).not.toBeNull();
    await until(() => !pidAlive(host.pid), 5000);
  });

  it("(d) SIGTERM: el anfitrión termina y el ffmpeg murió", async () => {
    const host = await startHost();
    host.send("sigterm");
    expect(await host.exited).toBe(0);
    await until(() => !pidAlive(host.pid), 5000);
  });

  it("(e) cerrar el servidor con el cliente conectado: el ffmpeg muere", async () => {
    const host = await startHost();
    host.send("close");
    await until(() => !pidAlive(host.pid), 5000);
    expect(host.client.socket.destroyed).toBe(false);
    expect(host.child.exitCode).toBeNull();
    host.child.kill();
    await host.exited;
  });

  it("(f) anfitrión muerto a la fuerza (sin handlers): el ffmpeg muere solo al romperse su pipe", async () => {
    const host = await startHost();
    host.child.kill();
    await host.exited;
    await until(() => !pidAlive(host.pid), 5000);
  });
});

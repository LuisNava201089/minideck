// Ataques del verificador sobre allowShell, con el arranque completo, sockets
// reales en 127.0.0.1 y puertos efímeros. El spawn es falso: ningún comando
// se ejecuta de verdad. allowShell bloquea el tipo shell (directo o dentro de
// una multi) al guardar y al Probar; no es un sandbox (ver README).
import { once } from "node:events";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SpawnFn } from "../../src/actions.ts";
import { BUTTONS_FILE } from "../../src/buttons.ts";
import { CONFIG_FILE } from "../../src/config.ts";
import { panelOf, start } from "../../src/index.ts";
import { createWindowsPlatform } from "../../src/platform/windows.ts";
import { hello, newToken, openClient } from "../helpers.ts";
import { get, post } from "../panel-helpers.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Spawned {
  command: string;
  shell: unknown;
}

/** Spawn falso: anota y finge que el proceso arrancó. */
function fakeSpawn(log: Spawned[]): SpawnFn {
  return (command, _args, options) => {
    log.push({ command, shell: options.shell });
    return {
      once(event: string, listener: () => void) {
        if (event === "spawn") queueMicrotask(listener);
        return this;
      },
      unref() {},
    } as ReturnType<SpawnFn>;
  };
}

const SAVED_SHELL = { id: "consola", label: "Consola", color: "#aa0000", action: { type: "shell", cmd: "echo guardado" } };

/** Carpeta temporal con config (allowShell a elección) y un shell ya guardado. */
function newDir(allowShell: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "minideck-ataque-shell-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(join(import.meta.dirname, "..", "..", "buttons.example.json"), join(dir, "buttons.example.json"));
  writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ token: newToken(), allowShell }));
  writeFileSync(
    join(dir, BUTTONS_FILE),
    JSON.stringify({
      version: 2,
      profiles: [
        { id: "general", name: "General", buttons: [SAVED_SHELL, { id: "vol", label: "Vol", color: "#000000", action: { type: "media", key: "volup" } }] },
        { id: "otro", name: "Otro", buttons: [] },
      ],
    }),
  );
  return dir;
}

async function boot(allowShell: boolean) {
  const dir = newDir(allowShell);
  const spawned: Spawned[] = [];
  const server: Server = start({
    dir,
    platform: createWindowsPlatform({
      account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
      runSync: () => ({ status: 0 }),
      loadRobot: () => {
        throw new Error("las pruebas no usan el teclado real");
      },
      spawnPicker: () => {
        throw new Error("las pruebas no abren diálogos");
      },
    }),
    spawn: fakeSpawn(spawned),
    print: () => {},
    printError: () => {},
    port: 0,
    panelPort: 0,
    listenHost: "127.0.0.1",
    hostName: "equipo-de-prueba",
    exit: () => {},
  });
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  if (!server.listening) await once(server, "listening");
  const handle = panelOf(server);
  const url = (await handle?.ready) ?? "";
  const panelPort = Number(new URL(url).port);
  const token = handle?.panel.token ?? "";
  const deckToken = (JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8")) as { token: string }).token;
  const deck = async () => JSON.parse((await get(panelPort, token, "api/deck")).body);
  const save = async (doc: unknown, rev: string) => {
    const res = await post(panelPort, token, "api/save", { doc, rev });
    return { status: res.status, body: JSON.parse(res.body) };
  };
  const test = async (action: unknown) => {
    const res = await post(panelPort, token, "api/test", { button: { id: "t", label: "T", color: "#000000", action } });
    return { status: res.status, body: JSON.parse(res.body) };
  };
  const press = async (id: string) => {
    const client = await openClient((server.address() as AddressInfo).port);
    cleanups.push(() => client.destroy());
    client.sendJson(hello(deckToken));
    expect((await client.next())?.type).toBe("welcome");
    client.sendJson({ type: "press", id });
    for (;;) {
      const msg = await client.next();
      if (msg === null) throw new Error("se cerró la conexión");
      if (msg.type === "result") {
        client.destroy();
        return msg;
      }
    }
  };
  return { dir, spawned, deck, save, test, press, file: () => readFileSync(join(dir, BUTTONS_FILE), "utf8") };
}

const NEW_SHELL = { id: "nuevo-sh", label: "Sh", color: "#000000", action: { type: "shell", cmd: "calc" } };
const MULTI_SHELL = {
  id: "multi-sh",
  label: "Multi",
  color: "#000000",
  action: { type: "multi", steps: [{ wait: 50 }, { type: "shell", cmd: "calc" }] },
};

describe("ataque: allowShell apagado", () => {
  it("guardar un shell nuevo, directo o dentro de una multi, se rechaza y el archivo no cambia", async () => {
    const t = await boot(false);
    for (const button of [NEW_SHELL, MULTI_SHELL]) {
      const fresh = await t.deck();
      const before = t.file();
      fresh.doc.profiles[1].buttons.push(button);
      const res = await t.save(fresh.doc, fresh.rev);
      expect(res.status, button.id).toBe(400);
      expect(res.body).toMatchObject({ ok: false, error: "shell_disabled" });
      expect(res.body.message).toContain(button.id);
      expect(t.file()).toBe(before);
    }
    expect(t.spawned).toEqual([]);
  });

  it("cambiar el comando de un shell ya guardado, o meterlo en una multi, también se rechaza", async () => {
    const t = await boot(false);
    const changed = await t.deck();
    changed.doc.profiles[0].buttons[0].action.cmd = "calc";
    expect((await t.save(changed.doc, changed.rev)).body).toMatchObject({ error: "shell_disabled" });
    const wrapped = await t.deck();
    wrapped.doc.profiles[0].buttons[0].action = { type: "multi", steps: [SAVED_SHELL.action] };
    expect((await t.save(wrapped.doc, wrapped.rev)).body).toMatchObject({ error: "shell_disabled" });
  });

  it("Probar un shell, directo o dentro de una multi, se rechaza sin lanzar nada", async () => {
    const t = await boot(false);
    expect(await t.test(NEW_SHELL.action)).toEqual({ status: 200, body: { ok: false, error: "shell_disabled" } });
    expect(await t.test(MULTI_SHELL.action)).toMatchObject({ status: 200, body: { ok: false, error: "shell_disabled" } });
    expect(t.spawned).toEqual([]);
  });

  it("un shell ya guardado se conserva al mover y renombrar, pero desde el deck responde shell_disabled", async () => {
    const t = await boot(false);
    const moved = await t.deck();
    const [shell] = moved.doc.profiles[0].buttons.splice(0, 1);
    shell.label = "Renombrado";
    moved.doc.profiles[1].buttons.push(shell);
    expect((await t.save(moved.doc, moved.rev)).body).toMatchObject({ ok: true });
    expect(t.file()).toContain('"echo guardado"');
    expect(await t.press("consola")).toEqual({ type: "result", id: "consola", ok: false, error: "shell_disabled" });
    expect(t.spawned).toEqual([]);
  });
});

describe("ataque: allowShell encendido", () => {
  it("un shell ya guardado se ejecuta desde el deck (con shell: true, solo en este camino)", async () => {
    const t = await boot(true);
    expect(await t.press("consola")).toEqual({ type: "result", id: "consola", ok: true });
    expect(t.spawned).toEqual([{ command: "echo guardado", shell: true }]);
  });

  it("guardar y Probar un shell nuevo, directo o en multi, se aceptan", async () => {
    const t = await boot(true);
    for (const button of [NEW_SHELL, MULTI_SHELL]) {
      const fresh = await t.deck();
      fresh.doc.profiles[1].buttons.push(button);
      expect((await t.save(fresh.doc, fresh.rev)).body, button.id).toMatchObject({ ok: true });
    }
    expect(await t.test(NEW_SHELL.action)).toEqual({ status: 200, body: { ok: true } });
    expect(t.spawned).toEqual([{ command: "calc", shell: true }]);
  });
});

// Micrófono con dobles: no se lanza powershell ni se toca el micrófono real.
import { EventEmitter, once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionError, runAction } from "../src/actions.ts";
import { parseDeck, toPublic, usesMic } from "../src/buttons.ts";
import type { Button } from "../src/buttons.ts";
import { start } from "../src/index.ts";
import { MicMonitor } from "../src/mic.ts";
import type { MicState } from "../src/mic.ts";
import { createLinuxPlatform } from "../src/platform/linux.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import { MicError } from "../src/platform/mic.ts";
import type { Mic, MicOp } from "../src/platform/mic.ts";
import {
  MIC_QUEUE_TIMEOUT_MS,
  MIC_REPLY_TIMEOUT_MS,
  MIC_SCRIPT,
  MIC_START_TIMEOUT_MS,
  createWindowsMic,
} from "../src/platform/windows-mic.ts";
import type { HelperProcess } from "../src/platform/windows-mic.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { hello, openClient, sleep, startServer, until } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
});

class FakeHelper extends EventEmitter {
  written: string[] = [];
  killed = false;
  stdout = new EventEmitter();
  stdin = Object.assign(new EventEmitter(), { write: (data: string) => this.written.push(data.trim()) });
  kill(): void {
    this.killed = true;
  }
  say(text: string): void {
    this.stdout.emit("data", text);
  }
}

function fakeWindowsMic() {
  const helpers: FakeHelper[] = [];
  const spawned: { command: string; args: string[] }[] = [];
  let time = 0;
  const mic = createWindowsMic({
    powershell: "powershell-falso",
    now: () => time,
    spawnHelper: (command, args) => {
      spawned.push({ command, args });
      const helper = new FakeHelper();
      helpers.push(helper);
      return helper as unknown as HelperProcess;
    },
  });
  const helper = (n = helpers.length - 1) => helpers[n] as FakeHelper;
  return { mic, helpers, helper, spawned, advance: (ms: number) => (time += ms) };
}

const code = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => "ok",
    (err: MicError) => err.code,
  );

/** Micrófono en memoria. */
function fakeMic(initial = false) {
  const state = { muted: initial, error: null as MicError | null, reads: 0, closed: false };
  const mic: Mic = {
    async read() {
      state.reads++;
      if (state.error) throw state.error;
      return state.muted;
    },
    async apply(op: MicOp) {
      if (state.error) throw state.error;
      state.muted = op === "mute" || (op === "toggle" && !state.muted);
      return state.muted;
    },
    close: () => {
      state.closed = true;
    },
  };
  return { mic, state };
}

const MIC_BUTTON: Button = { id: "mic-pc", label: "Mic PC", color: "#475569", action: { type: "mic", op: "toggle" } };

function deck(action: unknown) {
  return { version: 2, profiles: [{ id: "general", name: "General", buttons: [{ ...MIC_BUTTON, action }] }] };
}

const items = (action: unknown) => parseDeck(deck(action))[0]!.buttons;

describe("mic: botones y acción", () => {
  it("valida op, marca el botón sin mandar la acción y detecta el uso dentro de una multi", () => {
    for (const [op, icon] of [["toggle", "mic"], ["mute", "mic-off"], ["unmute", "mic"]]) {
      const parsed = items({ type: "mic", op });
      expect(toPublic(parsed[0]!)).toEqual({ id: "mic-pc", label: "Mic PC", color: "#475569", icon, mic: true });
      expect(usesMic(parsed)).toBe(true);
    }
    expect(() => items({ type: "mic", op: "explotar" })).toThrow(/mic "op"/);
    expect(usesMic(items({ type: "multi", steps: [{ type: "mic", op: "mute" }] }))).toBe(true);
    expect(usesMic(items({ type: "media", key: "mute" }))).toBe(false);
  });

  it("sin monitor, y en macOS y Linux, falla con un código claro", async () => {
    const run = runAction(MIC_BUTTON.action, {
      keyboard: { tap: () => {} },
      allowShell: false,
      platform: createLinuxPlatform(),
    });
    await expect(run).rejects.toMatchObject({ code: "mic_unsupported" });
    for (const platform of [createMacosPlatform(), createLinuxPlatform()]) {
      expect(await code(platform.createMic().read())).toBe("mic_unsupported");
      expect(await code(platform.createMic().apply("mute"))).toBe("mic_unsupported");
    }
  });
});

describe("mic: auxiliar de Windows (proceso falso)", () => {
  it("lanza un solo powershell, espera ready y atiende en orden", async () => {
    const f = fakeWindowsMic();
    expect(f.spawned).toHaveLength(0);
    const first = f.mic.read();
    const second = f.mic.apply("toggle");
    expect(f.helper().written).toEqual([]);
    f.helper().say("ready\r\n");
    expect(f.helper().written).toEqual(["1 read"]);
    f.helper().say("1 ok ");
    f.helper().say("0\r\n");
    expect(await first).toBe(false);
    expect(f.helper().written).toEqual(["1 read", "2 toggle"]);
    f.helper().say("99 ok 0\nbasura\n2 ok 1\n");
    expect(await second).toBe(true);
    expect(f.spawned).toHaveLength(1);
    expect(f.spawned[0]!.command).toBe("powershell-falso");
    expect(Buffer.from(f.spawned[0]!.args.at(-1)!, "base64").toString("utf16le")).toBe(MIC_SCRIPT);
    f.mic.close();
  });

  it("el script silencia también el dispositivo de comunicaciones si es otro", () => {
    expect(MIC_SCRIPT).toContain("Open(devices, Communications)");
    expect(MIC_SCRIPT).toContain("calls.Id != main.Id");
    // El here-string de PowerShell no puede cerrarse antes de tiempo.
    expect(MIC_SCRIPT.split("\n").filter((line) => line.startsWith("'@"))).toHaveLength(1);
  });

  it("sin micrófono o con fallo: error claro y el mismo auxiliar sigue", async () => {
    const f = fakeWindowsMic();
    const none = code(f.mic.read());
    f.helper().say("ready\n1 err nomic\n");
    expect(await none).toBe("no_mic");
    const bad = code(f.mic.apply("mute"));
    f.helper().say("2 err fail\n");
    expect(await bad).toBe("mic_failed");
    expect(f.helpers).toHaveLength(1);
    expect(f.helper().killed).toBe(false);
    f.mic.close();
  });

  it("una orden que venció esperando el arranque nunca se envía después", async () => {
    vi.useFakeTimers();
    const f = fakeWindowsMic();
    const late = code(f.mic.apply("toggle"));
    await vi.advanceTimersByTimeAsync(MIC_QUEUE_TIMEOUT_MS);
    expect(await late).toBe("mic_timeout");
    f.helper().say("ready\n");
    expect(f.helper().written).toEqual([]);
    expect(f.helper().killed).toBe(false);
    f.mic.close();
  });

  it("una orden enviada justo al final de la espera tiene su plazo completo: no mata un auxiliar sano", async () => {
    vi.useFakeTimers();
    const f = fakeWindowsMic();
    const read = f.mic.read();
    await vi.advanceTimersByTimeAsync(MIC_QUEUE_TIMEOUT_MS - 1);
    f.helper().say("ready\n");
    await vi.advanceTimersByTimeAsync(MIC_REPLY_TIMEOUT_MS - 1);
    expect(f.helper().killed).toBe(false);
    f.helper().say("1 ok 1\n");
    expect(await read).toBe(true);
    f.mic.close();
  });

  it("un auxiliar que nunca queda listo se mata", async () => {
    vi.useFakeTimers();
    const f = fakeWindowsMic();
    const pending = code(f.mic.read());
    await vi.advanceTimersByTimeAsync(MIC_START_TIMEOUT_MS);
    expect(await pending).toBe("mic_timeout");
    expect(f.helper().killed).toBe(true);
    f.mic.close();
  });

  it("auxiliar colgado: se mata, lo encolado no pasa al siguiente y se reinicia tras la pausa", async () => {
    vi.useFakeTimers();
    const f = fakeWindowsMic();
    const hung = code(f.mic.apply("toggle"));
    f.helper().say("ready\n");
    await vi.advanceTimersByTimeAsync(1000);
    const queued = code(f.mic.apply("toggle"));
    await vi.advanceTimersByTimeAsync(MIC_REPLY_TIMEOUT_MS - 1000);
    expect(await hung).toBe("mic_timeout");
    expect(await queued).toBe("mic_failed");
    expect(f.helper(0).killed).toBe(true);
    expect(await code(f.mic.read())).toBe("mic_failed");
    expect(f.helpers).toHaveLength(1);
    f.advance(1000);
    const again = f.mic.read();
    // Lo que diga el auxiliar viejo ya no cuenta.
    f.helper(0).say("ready\n3 ok 0\n");
    f.helper(1).say("ready\n");
    expect(f.helper(1).written).toHaveLength(1);
    expect(f.helper(1).written[0]).toMatch(/ read$/);
    f.helper(1).say(`${f.helper(1).written[0]!.split(" ")[0]} ok 1\n`);
    expect(await again).toBe(true);
    f.mic.close();
  });

  it("muerte, error de stdin, fatal o basura sin fin: falla sin tumbar y la pausa crece", async () => {
    const breakers: ((h: FakeHelper) => void)[] = [
      (h) => h.emit("exit"),
      (h) => h.emit("error"),
      (h) => h.stdin.emit("error"),
      (h) => h.say("fatal\n"),
      (h) => h.say("x".repeat(1000)),
    ];
    const f = fakeWindowsMic();
    for (const [n, breaker] of breakers.entries()) {
      const pending = code(f.mic.read());
      breaker(f.helper());
      expect(await pending).toBe("mic_failed");
      f.advance(1000 * 2 ** n - 1);
      expect(await code(f.mic.read())).toBe("mic_failed");
      expect(f.helpers).toHaveLength(n + 1);
      f.advance(1);
    }
    f.mic.close();
  });

  it("si spawn lanza, la llamada falla y nada explota", async () => {
    const mic = createWindowsMic({
      powershell: "x",
      spawnHelper: () => {
        throw new Error("bloqueado");
      },
    });
    expect(await code(mic.read())).toBe("mic_failed");
    mic.close();
  });

  it("close mata el auxiliar, rechaza lo pendiente y no vuelve a lanzar", async () => {
    const f = fakeWindowsMic();
    const pending = code(f.mic.read());
    f.mic.close();
    expect(await pending).toBe("mic_failed");
    expect(f.helper().killed).toBe(true);
    expect(await code(f.mic.apply("mute"))).toBe("mic_failed");
    expect(f.helpers).toHaveLength(1);
  });
});

describe("mic: estado", () => {
  it("lee al arrancar y cada intervalo, y avisa solo si cambió", async () => {
    vi.useFakeTimers();
    const { mic, state } = fakeMic();
    const monitor = new MicMonitor({ mic });
    const seen: MicState[] = [];
    monitor.subscribe((s) => seen.push(s));
    monitor.start();
    await vi.advanceTimersByTimeAsync(4000);
    expect(state.reads).toBe(3);
    expect(seen).toEqual([{ muted: false }]);
    state.muted = true; // cambiado desde Windows
    await vi.advanceTimersByTimeAsync(2000);
    await monitor.run("unmute");
    expect(seen).toEqual([{ muted: false }, { muted: true }, { muted: false }]);
    monitor.stop();
    expect(state.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.reads).toBe(4);
  });

  it("no solapa lecturas y una lectura vieja no pisa el resultado de una acción", async () => {
    vi.useFakeTimers();
    let reads = 0;
    let finishRead: (muted: boolean) => void = () => {};
    const monitor = new MicMonitor({
      mic: {
        read: () => {
          reads++;
          return new Promise<boolean>((resolve) => (finishRead = resolve));
        },
        apply: async () => true,
        close: () => {},
      },
    });
    monitor.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads).toBe(1);
    await monitor.run("mute");
    finishRead(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(monitor.current()).toEqual({ muted: true });
    monitor.stop();
  });

  it("si falla la lectura publica null, lo loguea una vez y se recupera", async () => {
    vi.useFakeTimers();
    const { mic, state } = fakeMic(true);
    const lines: string[] = [];
    const monitor = new MicMonitor({ mic, log: (line) => lines.push(line) });
    monitor.start();
    await vi.advanceTimersByTimeAsync(0);
    state.error = new MicError("no_mic", "sin micrófono");
    await vi.advanceTimersByTimeAsync(6000);
    expect(monitor.current()).toEqual({ muted: null });
    expect(lines).toHaveLength(1);
    await expect(monitor.run("toggle")).rejects.toBeInstanceOf(ActionError);
    await expect(monitor.run("toggle")).rejects.toMatchObject({ code: "no_mic" });
    state.error = null;
    await vi.advanceTimersByTimeAsync(2000);
    expect(monitor.current()).toEqual({ muted: true });
    monitor.stop();
  });
});

describe("mic: servidor", () => {
  it("manda micState tras el welcome y al cambiar; toques seguidos alternan y un error no lo tumba", async () => {
    const { mic, state } = fakeMic();
    const monitor = new MicMonitor({ mic, pollMs: 60_000 });
    monitor.start();
    const h = await startServer({
      buttons: [MIC_BUTTON],
      mic: monitor,
      runAction: (action, context) =>
        runAction(
          action,
          { keyboard: { tap: () => {} }, allowShell: false, platform: createLinuxPlatform(), mic: monitor },
          context,
        ),
    });
    const client = await openClient(h.port);
    client.sendJson(hello(h.token));
    expect((await client.next())?.type).toBe("welcome");
    expect(await client.next()).toEqual({ type: "micState", muted: false });
    client.sendJson({ type: "press", id: "mic-pc" });
    client.sendJson({ type: "press", id: "mic-pc" });
    const got = [await client.next(), await client.next(), await client.next(), await client.next()];
    expect(got.filter((m) => m?.type === "micState").map((m) => m!.muted)).toEqual([true, false]);
    expect(got.filter((m) => m?.type === "result").map((m) => m!.ok)).toEqual([true, true]);
    state.error = new MicError("no_mic", "sin micrófono");
    client.sendJson({ type: "press", id: "mic-pc" });
    const broken = [await client.next(), await client.next()];
    expect(broken).toContainEqual({ type: "result", id: "mic-pc", ok: false, error: "no_mic" });
    expect(broken).toContainEqual({ type: "micState", muted: null });
    client.sendJson({ type: "ping" });
    expect(await client.next()).toMatchObject({ type: "pong" });
    client.destroy();
    monitor.stop();
    await h.close();
  });

  it("el arranque solo abre el micrófono si hay botones mic, y lo cierra con el servidor", async () => {
    for (const withMic of [true, false]) {
      const dir = mkdtempSync(join(tmpdir(), "minideck-test-"));
      copyFileSync(join(import.meta.dirname, "..", "buttons.example.json"), join(dir, "buttons.example.json"));
      if (withMic) writeFileSync(join(dir, "buttons.local.json"), JSON.stringify(deck(MIC_BUTTON.action)));
      const { mic, state } = fakeMic();
      let created = 0;
      const platform = createWindowsPlatform({ account: "EQUIPO\\prueba", runSync: () => ({ status: 0 }) });
      const server: Server = start({
        dir,
        platform: {
          ...platform,
          createMic: () => {
            created++;
            return mic;
          },
        },
        print: () => {},
        printError: () => {},
        port: 0,
        listenHost: "127.0.0.1",
        panelPort: 0,
        hostName: "equipo-de-prueba",
        exit: () => {},
      });
      if (!server.listening) await once(server, "listening");
      if (withMic) await until(() => state.reads === 1);
      else await sleep(20);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      expect(created).toBe(withMic ? 1 : 0);
      expect(state.closed).toBe(withMic);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

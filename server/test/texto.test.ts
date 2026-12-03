// Acción "text": escribe un texto en la ventana con el foco, sin Enter.
//
// Todo con teclado falso: ningún carácter sale de verdad. Cada teclado falso
// se comprueba (que el código bajo prueba lo usa) ANTES de ejecutar nada.
// Lo central: el texto llega EXACTO (el espacio final importa), nunca pasa un
// salto de línea / tabulador / control / emoji, y cuenta como "manda teclas"
// en todos lados (espera de Probar, 409, candado de multis).
import { once } from "node:events";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ActionError, runAction } from "../src/actions.ts";
import type { ActionDeps, SpawnFn } from "../src/actions.ts";
import {
  BUTTONS_FILE,
  MAX_TEXT,
  isTypableText,
  legacyButtons,
  loadButtons,
  parseButtons,
  parseDeck,
  serializeDeck,
  toPublic,
} from "../src/buttons.ts";
import type { Action } from "../src/buttons.ts";
import { CONFIG_FILE } from "../src/config.ts";
import { panelOf, start } from "../src/index.ts";
import { sendsKeys } from "../src/panel/http.ts";
import {
  ACTION_TYPES,
  MAX_TEXT as PANEL_MAX_TEXT,
  actionSummary,
  defaultAction,
  sendsKeys as panelSendsKeys,
  textProblem,
} from "../src/panel/public/model.js";
import { createLinuxPlatform } from "../src/platform/linux.ts";
import { createMacosPlatform } from "../src/platform/macos.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { hello, newToken, openClient, until } from "./helpers.ts";
import type { Client } from "./helpers.ts";
import { get, post } from "./panel-helpers.ts";

/** Los 6 textos de la carpeta Skills: cada uno con UN espacio al final. */
const SKILLS = [
  "/equipo-experto ",
  "/power-platform ",
  "/diseno-visual ",
  "/arquitecto-de-proyectos ",
  "/modelo-justo ",
  "/seguridad-repos ",
];
const SPANISH = ["ñandú", "árbol", "¿qué?", "¡hola!", "ÁÉÍÓÚ üÜ Ñ", "a/b-c_d"];
const DOS_ESPACIOS = "  dos espacios  ";
const VALID = [...SKILLS, ...SPANISH, DOS_ESPACIOS, " ", "x".repeat(MAX_TEXT)];

/** Lo que nunca pasa: vacío, largo, controles (Enter incluido), separadores de línea y emojis. */
const INVALID: [string, unknown][] = [
  ["vacío", ""],
  ["257 caracteres", "x".repeat(MAX_TEXT + 1)],
  ["\\n", "hola\n"],
  ["\\r", "hola\r"],
  ["\\r\\n", "/equipo-experto \r\n"],
  ["\\t", "a\tb"],
  ["\\u0000", "a\u0000b"],
  ["escape", "a\u001bb"],
  ["DEL", "a\u007fb"],
  ["NEL (C1)", "a\u0085b"],
  ["separador de línea", "a\u2028b"],
  ["separador de párrafo", "a\u2029b"],
  ["emoji", "hola \ud83d\ude00"],
  ["sustituto alto suelto", "a\ud83db"],
  ["sustituto bajo suelto", "a\ude00b"],
  ["número", 42],
  ["null", null],
  ["arreglo", ["a"]],
];

const text = (value: unknown) => ({ type: "text", text: value });
const deckWith = (action: unknown) => ({
  version: 2,
  profiles: [{ id: "general", name: "General", buttons: [{ id: "b", label: "B", color: "#000000", action }] }],
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "minideck-texto-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Módulo de teclado falso: anota en orden lo que "salió". */
function fakeRobot() {
  const out: string[] = [];
  let loads = 0;
  /** Cuántas de las próximas escrituras fallan (como un error del módulo nativo). */
  let failures = 0;
  const load = () => {
    loads++;
    return {
      keyTap: (key: string) => void out.push(`tecla:${key}`),
      typeString: (value: string) => {
        if (failures > 0) {
          failures--;
          throw new Error("falla del teclado nativo");
        }
        out.push(`texto:${value}`);
      },
    };
  };
  return { out, load, loads: () => loads, failNext: () => void failures++ };
}

describe("validación (servidor): 1 a 256 caracteres, exacto, sin controles ni emojis", () => {
  it.each(VALID.map((value) => [JSON.stringify(value).slice(0, 40), value]))("acepta %s tal cual", (_, value) => {
    expect(isTypableText(value)).toBe(true);
    const [profile] = parseDeck(deckWith(text(value)));
    expect(profile?.buttons[0]).toMatchObject({ action: { type: "text", text: value } });
  });

  it.each(INVALID)("rechaza %s (también dentro de una multi y en el formato v1)", (_, value) => {
    expect(isTypableText(value)).toBe(false);
    expect(() => parseDeck(deckWith(text(value)))).toThrow(/text necesita "text"/);
    expect(() => parseDeck(deckWith({ type: "multi", steps: [{ type: "hotkey", keys: ["a"] }, text(value)] }))).toThrow(
      /paso #2: text necesita "text"/,
    );
    expect(() => parseButtons({ buttons: [{ id: "b", label: "B", color: "#000000", action: text(value) }] })).toThrow();
  });

  it("sin el campo text, o con campos de otro tipo, no pasa", () => {
    expect(() => parseDeck(deckWith({ type: "text" }))).toThrow(/text necesita/);
    expect(() => parseDeck(deckWith({ type: "text", cmd: "/equipo-experto " }))).toThrow(/text necesita/);
  });

  it("un texto válido es un paso válido de una multi", () => {
    const [profile] = parseDeck(deckWith({ type: "multi", steps: [text(SKILLS[0]), { wait: 100 }, { type: "hotkey", keys: ["a"] }] }));
    expect(profile?.buttons[0]).toMatchObject({ action: { type: "multi", steps: [text(SKILLS[0]), { wait: 100 }, { type: "hotkey", keys: ["a"] }] } });
  });
});

describe("validación (panel, model.js): igual que el servidor", () => {
  it("mismo máximo, y para cada caso el panel da por bueno exactamente lo que el servidor acepta", () => {
    expect(PANEL_MAX_TEXT).toBe(MAX_TEXT);
    for (const value of [...VALID, ...INVALID.map(([, v]) => v)]) {
      expect(textProblem(value) === null, JSON.stringify(value)).toBe(isTypableText(value));
    }
  });

  it("todo carácter del plano básico (y los sustitutos sueltos) da el mismo veredicto en los dos lados", () => {
    for (let code = 0; code <= 0xffff; code++) {
      const value = `a${String.fromCharCode(code)}b`;
      if ((textProblem(value) === null) !== isTypableText(value)) {
        throw new Error(`difieren en U+${code.toString(16).padStart(4, "0")}`);
      }
    }
  });

  it("los problemas se explican; el texto vacío también", () => {
    expect(textProblem("")).toMatch(/Escribe/);
    expect(textProblem("a\nb")).toMatch(/Enter|salto/);
    expect(textProblem("\ud83d\ude00")).toMatch(/emoji/i);
    expect(textProblem("x".repeat(MAX_TEXT + 1))).toMatch(/256/);
    expect(textProblem("a\tb")).toMatch(/tabuladores/);
  });

  it("el editor ofrece el tipo, su acción por defecto se escribe a mano y el resumen deja ver el espacio final", () => {
    expect(ACTION_TYPES.map((type) => type.value)).toContain("text");
    expect(defaultAction("text")).toEqual({ type: "text", text: "" });
    expect(actionSummary(text("/equipo-experto "))).toBe("Escribe «/equipo-experto »");
    expect(actionSummary(text(""))).toBe("(sin texto)");
  });

  it("el formulario del panel no usa promptModal ni .trim() para el texto, y lo guarda tal cual del campo", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "src", "panel", "public", "panel.js"), "utf8");
    const start = source.indexOf('case "text": {');
    expect(start, "falta el formulario de text en panel.js").toBeGreaterThan(-1);
    const block = source.slice(start, source.indexOf("break;", start));
    expect(block).not.toMatch(/trim|promptModal/);
    expect(block).toMatch(/action\.text = input\.value;/);
    expect(block).toMatch(/no lleva Enter/i);
  });
});

describe("manda teclas: servidor y panel", () => {
  it("text solo, y como paso de una multi, manda teclas en los dos lados", () => {
    const single = text("/equipo-experto ") as Action;
    const multi = { type: "multi", steps: [{ type: "obs", op: "scene", name: "x" }, { wait: 10 }, single] } as Action;
    expect(sendsKeys(single)).toBe(true);
    expect(sendsKeys(multi)).toBe(true);
    expect(panelSendsKeys({ id: "b", action: single })).toBe(true);
    expect(panelSendsKeys({ id: "b", action: multi })).toBe(true);
  });
});

describe("plataformas: el teclado escribe texto exacto (teclado falso)", () => {
  it.each([
    ["Windows", (load: () => never) => createWindowsPlatform({ loadRobot: load, runSync: () => ({ status: 0 }) })],
    ["macOS", (load: () => never) => createMacosPlatform({ loadRobot: load })],
  ])("%s: typeText manda el texto entero, sin tocarlo, a typeString", (_, create) => {
    const robot = fakeRobot();
    const keyboard = create(robot.load as () => never).createKeyboard();
    // Nada se carga hasta escribir.
    expect(robot.loads()).toBe(0);
    for (const value of [...SKILLS, DOS_ESPACIOS, ...SPANISH]) keyboard.typeText?.(value);
    keyboard.tap("a", []);
    expect(robot.out).toEqual([...[...SKILLS, DOS_ESPACIOS, ...SPANISH].map((v) => `texto:${v}`), "tecla:a"]);
    expect(robot.loads()).toBe(1);
  });

  it("Linux: no escribe texto (no puede garantizar los caracteres): sin typeText, y la acción da text_unsupported sin cargar nada", async () => {
    const robot = fakeRobot();
    const platform = createLinuxPlatform({ loadRobot: robot.load as () => never });
    const keyboard = platform.createKeyboard();
    expect(keyboard.typeText).toBeUndefined();
    const err = await runAction(text("/equipo-experto ") as Action, { keyboard, allowShell: false, platform }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ActionError);
    expect((err as ActionError).code).toBe("text_unsupported");
    expect(robot.loads()).toBe(0);
    // Las teclas sueltas siguen funcionando igual.
    keyboard.tap("f5", []);
    expect(robot.out).toEqual(["tecla:f5"]);
  });
});

describe("acciones: runAction con teclado falso", () => {
  function deps() {
    const out: string[] = [];
    const d: ActionDeps = {
      keyboard: {
        tap: (key) => void out.push(`tecla:${key}`),
        typeText: (value) => void out.push(`texto:${value}`),
      },
      allowShell: false,
      platform: createWindowsPlatform({ runSync: () => ({ status: 0 }), loadRobot: () => { throw new Error("teclado real"); } }),
      sleep: async () => {},
    };
    return { out, deps: d };
  }

  it("los 6 textos llegan exactos al teclado (con su espacio final)", async () => {
    const { out, deps: d } = deps();
    d.keyboard.typeText?.("comprobación");
    expect(out, "el teclado falso es el que usa runAction").toEqual(["texto:comprobación"]);
    out.length = 0;
    for (const value of SKILLS) await runAction(text(value) as Action, d);
    expect(out).toEqual(SKILLS.map((value) => `texto:${value}`));
  });

  it("dentro de una multi, en orden con las teclas", async () => {
    const { out, deps: d } = deps();
    await runAction({ type: "multi", steps: [{ type: "hotkey", keys: ["a"] }, { wait: 5 }, text(SKILLS[1])] } as Action, d);
    expect(out).toEqual(["tecla:a", `texto:${SKILLS[1]}`]);
  });

  it.each(INVALID.filter(([, v]) => typeof v === "string"))("un texto con %s que se saltó el validador no se escribe (bad_action)", async (_, value) => {
    const { out, deps: d } = deps();
    const err = await runAction(text(value) as Action, d).then(() => null, (e: unknown) => e);
    expect((err as ActionError).code).toBe("bad_action");
    expect(out).toEqual([]);
  });
});

describe("compatibilidad", () => {
  it("el iPad nunca recibe el tipo: un botón text llega como id, etiqueta, color e ícono (en la lista vieja, sin ícono)", () => {
    const [profile] = parseDeck(deckWith(text("/equipo-experto ")));
    const item = profile!.buttons[0]!;
    expect(toPublic(item)).toEqual({ id: "b", label: "B", color: "#000000", icon: "type" });
    expect(legacyButtons([profile!])).toEqual([{ id: "b", label: "B", color: "#000000" }]);
  });

  it("un deck sin botones text (todos los tipos de antes) sigue cargando igual, y uno v1 también", () => {
    const dir = tempDir();
    const old = {
      version: 2,
      profiles: [
        {
          id: "general",
          name: "General",
          buttons: [
            { id: "h", label: "H", color: "#000000", action: { type: "hotkey", keys: ["ctrl", "c"] } },
            { id: "o", label: "O", color: "#000000", action: { type: "open", target: "notepad" } },
            { id: "u", label: "U", color: "#000000", action: { type: "url", url: "https://example.com/" } },
            { id: "m", label: "M", color: "#000000", action: { type: "media", key: "volup" } },
            { id: "s", label: "S", color: "#000000", action: { type: "shell", cmd: "echo hola" } },
            { id: "x", label: "X", color: "#000000", action: { type: "mic", op: "toggle" } },
            { id: "b", label: "B", color: "#000000", action: { type: "obs", op: "stream-toggle" } },
            { id: "f", label: "F", color: "#000000", type: "folder", buttons: [{ id: "n", label: "N", color: "#000000", action: { type: "multi", steps: [{ type: "hotkey", keys: ["a"] }, { wait: 5 }] } }] },
          ],
        },
      ],
    };
    writeFileSync(join(dir, BUTTONS_FILE), JSON.stringify(old));
    expect(serializeDeck(loadButtons(dir).profiles)).toEqual(old);

    const v1 = tempDir();
    writeFileSync(join(v1, BUTTONS_FILE), JSON.stringify({ buttons: [{ id: "h", label: "H", color: "#000000", action: { type: "hotkey", keys: ["a"] } }] }));
    expect(loadButtons(v1).profiles[0]?.buttons).toHaveLength(1);
  });

  it("buttons.example.json trae la carpeta Skills del perfil Desarrollo con los 6 textos exactos, y carga", () => {
    const raw = JSON.parse(readFileSync(join(import.meta.dirname, "..", "buttons.example.json"), "utf8"));
    const profiles = parseDeck(raw);
    const dev = profiles.find((profile) => profile.name === "Desarrollo");
    const folder = dev?.buttons.find((item) => item.label === "Skills") as { buttons: { action: { type: string; text: string } }[] } | undefined;
    expect(folder?.buttons.map((button) => button.action)).toEqual(SKILLS.map((value) => ({ type: "text", text: value })));
  });

  it("parsear → guardar → leer (archivo en disco) conserva los textos byte a byte", () => {
    const dir = tempDir();
    const doc = {
      version: 2,
      profiles: [
        {
          id: "desarrollo",
          name: "Desarrollo",
          buttons: [...SKILLS, DOS_ESPACIOS, ...SPANISH].map((value, i) => ({ id: `t${i}`, label: `T${i}`, color: "#000000", action: text(value) })),
        },
      ],
    };
    writeFileSync(join(dir, BUTTONS_FILE), JSON.stringify(serializeDeck(parseDeck(doc)), null, 2));
    const back = serializeDeck(loadButtons(dir).profiles);
    expect(back).toEqual(doc);
  });
});

// ---------------------------------------------------------------------------
// De punta a punta: arranque completo (src/index.ts), iPad TCP real, panel HTTP
// real. Teclado y spawn falsos.

const SKILL_IDS = ["equipo", "power-platform", "diseno", "arquitecto", "modelo", "seguridad"];
const hotkey = (key: string) => ({ type: "hotkey", keys: [key] });

async function boot(options: { waitMs?: number; delayMs?: number } = {}) {
  const dir = tempDir();
  copyFileSync(join(import.meta.dirname, "..", "buttons.example.json"), join(dir, "buttons.example.json"));
  writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ token: newToken() }));
  writeFileSync(
    join(dir, BUTTONS_FILE),
    JSON.stringify({
      version: 2,
      profiles: [
        {
          id: "desarrollo",
          name: "Desarrollo",
          buttons: [
            {
              id: "skills",
              label: "Skills",
              color: "#0EA5E9",
              type: "folder",
              buttons: SKILLS.map((value, i) => ({ id: SKILL_IDS[i], label: SKILL_IDS[i], color: "#1F2937", action: text(value) })),
            },
            { id: "ab", label: "AB", color: "#000000", action: { type: "multi", steps: [hotkey("a"), { wait: options.waitMs ?? 600 }, hotkey("b")] } },
            { id: "otro", label: "Otro", color: "#000000", action: hotkey("c") },
          ],
        },
      ],
    }),
  );
  const robot = fakeRobot();
  const spawn: SpawnFn = () => {
    throw new Error("estas pruebas no abren nada");
  };
  const platform = createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    runSync: () => ({ status: 0 }),
    loadRobot: robot.load as () => never,
    spawnPicker: () => {
      throw new Error("las pruebas no abren diálogos");
    },
  });
  // Antes de arrancar: el teclado de esta plataforma es el falso.
  platform.createKeyboard().typeText?.("comprobación");
  expect(robot.out).toEqual(["texto:comprobación"]);
  robot.out.length = 0;

  const server: Server = start({
    dir,
    platform,
    spawn,
    testDelayMs: options.delayMs ?? 30,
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
  const panelPort = Number(new URL((await handle?.ready) ?? "").port);
  const token = handle?.panel.token ?? "";
  const deckToken = (JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8")) as { token: string }).token;

  const test = async (action: unknown) => {
    const res = await post(panelPort, token, "api/test", { button: { id: "t", label: "T", color: "#000000", action } });
    return { status: res.status, body: JSON.parse(res.body) as Record<string, unknown> };
  };
  const status = async () => (JSON.parse((await get(panelPort, token, "api/status")).body) as { test: Record<string, unknown> }).test;
  const settled = async () => {
    await until(async () => (await status()).pending === false, 5000);
    return (await status()).last;
  };
  const deck = async () => JSON.parse((await get(panelPort, token, "api/deck")).body) as { doc: { profiles: { buttons: Record<string, unknown>[] }[] }; rev: string };
  const save = async (doc: unknown, rev: string) => {
    const res = await post(panelPort, token, "api/save", { doc, rev });
    return { status: res.status, body: JSON.parse(res.body) as Record<string, unknown> };
  };
  const ipad = async () => {
    const client: Client = await openClient((server.address() as AddressInfo).port);
    cleanups.push(() => client.destroy());
    client.sendJson(hello(deckToken));
    const welcome = await client.next();
    const result = async () => {
      for (;;) {
        const msg = await client.next();
        if (msg === null) throw new Error("se cerró la conexión");
        if (msg.type === "result") return msg;
      }
    };
    return { client, welcome, press: (id: string) => client.sendJson({ type: "press", id }), result };
  };
  const file = () => readFileSync(join(dir, BUTTONS_FILE), "utf8");
  const stop = async () => (await post(panelPort, token, "api/test/stop", {})).status;
  return { dir, robot, test, stop, status, settled, deck, save, ipad, file };
}

describe("de punta a punta: iPad", () => {
  it("el welcome trae la carpeta Skills con botones comunes (sin tipo) y cada uno escribe su texto exacto", async () => {
    const t = await boot();
    const ipad = await t.ipad();
    expect(ipad.welcome?.type).toBe("welcome");
    const profiles = ipad.welcome?.profiles as { buttons: { id: string; buttons?: Record<string, unknown>[] }[] }[];
    const skills = profiles[0]?.buttons.find((b) => b.id === "skills");
    expect(skills?.buttons).toEqual(SKILL_IDS.map((id) => ({ id, label: id, color: "#1F2937", icon: "type" })));
    for (const id of SKILL_IDS) {
      ipad.press(id);
      expect(await ipad.result()).toMatchObject({ id, ok: true });
    }
    expect(t.robot.out).toEqual(SKILLS.map((value) => `texto:${value}`));
  });
});

describe("de punta a punta: Probar desde el panel", () => {
  it("text espera (202 pendiente) y recién después escribe; mientras, otra prueba es 409", async () => {
    const t = await boot({ delayMs: 400 });
    const res = await t.test(text("/equipo-experto "));
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ ok: true, pending: true, delayMs: 400 });
    expect((await t.test(text("/modelo-justo "))).status).toBe(409);
    expect(t.robot.out).toEqual([]);
    expect(await t.settled()).toEqual({ seq: 1, ok: true });
    expect(t.robot.out).toEqual(["texto:/equipo-experto "]);
  });

  it("una multi con un paso text también espera", async () => {
    const t = await boot({ delayMs: 300 });
    const res = await t.test({ type: "multi", steps: [{ type: "obs", op: "scene", name: "x" }, { wait: 1 }, text("/diseno-visual ")] });
    expect(res.status).toBe(202);
  });

  it.each(INVALID.filter(([, v]) => typeof v === "string"))("/api/test con %s (solo o en una multi): 400, nunca espera ni escribe", async (_, value) => {
    const t = await boot();
    for (const action of [text(value), { type: "multi", steps: [hotkey("a"), text(value)] }]) {
      const res = await t.test(action);
      expect(res.status, JSON.stringify(action)).toBe(400);
    }
    expect(await t.status()).toMatchObject({ pending: false, last: null });
    expect(t.robot.out).toEqual([]);
  });

  it("con una multi del iPad en curso, Probar un text responde busy y sus letras nunca salen", async () => {
    const t = await boot({ waitMs: 800, delayMs: 30 });
    const ipad = await t.ipad();
    ipad.press("ab");
    await until(() => t.robot.out.length === 1);
    expect((await t.test(text("/equipo-experto "))).status).toBe(202);
    expect(await t.settled()).toEqual({ seq: 1, ok: false, error: "busy" });
    expect(await ipad.result()).toMatchObject({ id: "ab", ok: true });
    expect(t.robot.out).toEqual(["tecla:a", "tecla:b"]);
  });

  it("la multi del iPad empieza durante la espera del text: busy igual, y salen solo a, b", async () => {
    const t = await boot({ waitMs: 900, delayMs: 350 });
    const ipad = await t.ipad();
    expect((await t.test(text("/equipo-experto "))).status).toBe(202);
    ipad.press("ab");
    await until(() => t.robot.out.length === 1);
    expect(await t.settled()).toEqual({ seq: 1, ok: false, error: "busy" });
    expect(await ipad.result()).toMatchObject({ ok: true });
    expect(t.robot.out).toEqual(["tecla:a", "tecla:b"]);
  });

  it("un busy del text no suelta el candado: otra multi del iPad sigue rebotando; al terminar, el text se puede probar", async () => {
    const t = await boot({ waitMs: 700, delayMs: 20 });
    const first = await t.ipad();
    const second = await t.ipad();
    first.press("ab");
    await until(() => t.robot.out.length === 1);
    expect((await t.test(text("/power-platform "))).status).toBe(202);
    expect(await t.settled()).toMatchObject({ ok: false, error: "busy" });
    second.press("ab");
    expect(await second.result()).toMatchObject({ id: "ab", ok: false, error: "busy" });
    expect(await first.result()).toMatchObject({ ok: true });
    expect((await t.test(text("/power-platform "))).status).toBe(202);
    expect(await t.settled()).toMatchObject({ seq: 2, ok: true });
    expect(t.robot.out).toEqual(["tecla:a", "tecla:b", "texto:/power-platform "]);
  });
});

describe("de punta a punta: guardar desde el panel", () => {
  it("panel → guardar → leer: '/equipo-experto ' y '  dos espacios  ' quedan exactos en el archivo y en lo que se escribe", async () => {
    const t = await boot();
    const before = await t.deck();
    // Lo que manda el formulario: el valor del campo tal cual (action.text = input.value).
    const doc = structuredClone(before.doc);
    doc.profiles[0]!.buttons.push(
      { id: "nuevo-1", label: "Nuevo 1", color: "#000000", action: { type: "text", text: "/equipo-experto " } },
      { id: "nuevo-2", label: "Nuevo 2", color: "#000000", action: { type: "text", text: DOS_ESPACIOS } },
    );
    expect((await t.save(doc, before.rev)).status).toBe(200);
    const onDisk = JSON.parse(t.file()) as typeof doc;
    expect(onDisk.profiles[0]!.buttons.slice(-2).map((b) => (b.action as { text: string }).text)).toEqual(["/equipo-experto ", DOS_ESPACIOS]);
    const after = await t.deck();
    expect(after.doc).toEqual(doc);

    const ipad = await t.ipad();
    ipad.press("nuevo-1");
    await ipad.result();
    ipad.press("nuevo-2");
    await ipad.result();
    expect(t.robot.out).toEqual(["texto:/equipo-experto ", `texto:${DOS_ESPACIOS}`]);
  });

  it("guardar otra cosa (renombrar y recolorear otro botón) deja los botones text idénticos", async () => {
    const t = await boot();
    const before = await t.deck();
    const doc = structuredClone(before.doc);
    const other = doc.profiles[0]!.buttons.find((b) => b.id === "otro")!;
    other.label = "Otro renombrado";
    other.color = "#FF0000";
    expect((await t.save(doc, before.rev)).status).toBe(200);
    const after = await t.deck();
    const skills = after.doc.profiles[0]!.buttons.find((b) => b.id === "skills") as { buttons: { action: unknown }[] };
    expect(skills.buttons.map((b) => b.action)).toEqual(SKILLS.map((value) => ({ type: "text", text: value })));
    expect(after.doc).toEqual(doc);
  });

  it.each(INVALID.filter(([, v]) => typeof v === "string"))("guardar un text con %s (solo o en una multi): 400 y el archivo no cambia", async (_, value) => {
    const t = await boot();
    const before = await t.deck();
    const original = t.file();
    for (const action of [text(value), { type: "multi", steps: [hotkey("a"), text(value)] }]) {
      const doc = structuredClone(before.doc);
      doc.profiles[0]!.buttons.push({ id: "malo", label: "Malo", color: "#000000", action });
      const res = await t.save(doc, before.rev);
      expect(res.status, JSON.stringify(action)).toBe(400);
    }
    expect(t.file()).toBe(original);
  });
});

describe("adversarial: timers y candado con text", () => {
  it("detener durante la espera de Probar: el texto nunca se escribe, queda cancelled y se puede probar otro al tiro", async () => {
    const t = await boot({ delayMs: 5000 });
    expect((await t.test(text("/equipo-experto "))).status).toBe(202);
    expect(await t.stop()).toBe(200);
    expect(await t.settled()).toEqual({ seq: 1, ok: false, error: "cancelled" });
    expect(t.robot.out).toEqual([]);
    expect((await t.test(hotkey("c"))).status).toBe(202);
  });

  it("si el teclado falla al escribir, Probar da action_failed y no deja nada tomado (ni la prueba ni el candado)", async () => {
    const t = await boot({ waitMs: 50, delayMs: 20 });
    t.robot.failNext();
    expect((await t.test(text("/equipo-experto "))).status).toBe(202);
    expect(await t.settled()).toEqual({ seq: 1, ok: false, error: "action_failed" });
    // El candado quedó libre: una multi del iPad corre entera.
    const ipad = await t.ipad();
    ipad.press("ab");
    expect(await ipad.result()).toMatchObject({ id: "ab", ok: true });
    // Y Probar también.
    expect((await t.test(text("/equipo-experto "))).status).toBe(202);
    expect(await t.settled()).toEqual({ seq: 2, ok: true });
    expect(t.robot.out).toEqual(["tecla:a", "tecla:b", "texto:/equipo-experto "]);
  });

  it("si el teclado falla dentro de una multi del iPad, el candado se suelta y la multi siguiente corre", async () => {
    const t = await boot({ waitMs: 20 });
    const ipad = await t.ipad();
    const deck = await t.deck();
    const doc = structuredClone(deck.doc);
    doc.profiles[0]!.buttons.push({ id: "mt", label: "MT", color: "#000000", action: { type: "multi", steps: [hotkey("x"), text("/modelo-justo ")] } });
    expect((await t.save(doc, deck.rev)).status).toBe(200);
    // El iPad recibe el deck nuevo antes de presionar.
    for (;;) {
      const msg = await ipad.client.next();
      if (msg?.type === "welcome" || msg === null) break;
    }
    t.robot.failNext();
    ipad.press("mt");
    expect(await ipad.result()).toMatchObject({ id: "mt", ok: false, error: "action_failed", step: 2, total: 2 });
    ipad.press("ab");
    expect(await ipad.result()).toMatchObject({ id: "ab", ok: true });
    expect(t.robot.out).toEqual(["tecla:x", "tecla:a", "tecla:b"]);
  });

  it("Probar una multi con un paso text mientras corre una multi del iPad: busy, y no sale ni su primera tecla", async () => {
    const t = await boot({ waitMs: 800, delayMs: 20 });
    const ipad = await t.ipad();
    ipad.press("ab");
    await until(() => t.robot.out.length === 1);
    expect((await t.test({ type: "multi", steps: [hotkey("z"), text("/seguridad-repos ")] })).status).toBe(202);
    expect(await t.settled()).toEqual({ seq: 1, ok: false, error: "busy" });
    expect(await ipad.result()).toMatchObject({ ok: true });
    expect(t.robot.out).toEqual(["tecla:a", "tecla:b"]);
  });

  it("Linux: un text dentro de una multi corta ahí con text_unsupported (paso 2 de 2), sin cargar el teclado para el texto", async () => {
    const robot = fakeRobot();
    const platform = createLinuxPlatform({ loadRobot: robot.load as () => never });
    const err = await runAction(
      { type: "multi", steps: [hotkey("a"), text("/equipo-experto ")] } as Action,
      { keyboard: platform.createKeyboard(), allowShell: false, platform, sleep: async () => {} },
    ).then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ code: "text_unsupported", step: 2, total: 2 });
    expect(robot.out).toEqual(["tecla:a"]);
  });
});

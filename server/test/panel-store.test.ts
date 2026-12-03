// Panel: guardado de buttons.local.json. Valida con el mismo parseDeck del
// arranque, escribe de forma atómica (tmp + fsync + rename) con respaldo, y
// ante cualquier falla el archivo queda exactamente como estaba.
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUTTONS_FILE, parseDeck, serializeDeck, toPublic } from "../src/buttons.ts";
import type { Profile } from "../src/buttons.ts";
import { DeckStore, PANEL_BACKUP_FILE, PANEL_TMP_FILE, SaveError } from "../src/panel/store.ts";
import type { StoreFs } from "../src/panel/store.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const EXAMPLE = JSON.parse(readFileSync(join(import.meta.dirname, "..", "buttons.example.json"), "utf8")) as unknown;

function setup(content: string = JSON.stringify(EXAMPLE, null, 2), fs: Partial<StoreFs> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "minideck-panel-"));
  dirs.push(dir);
  const file = join(dir, BUTTONS_FILE);
  writeFileSync(file, content);
  const inUse = parseDeck(EXAMPLE);
  const store = new DeckStore({ dir, inUse: () => inUse, fs, renameRetryMs: 1 });
  return { dir, file, store, read: () => readFileSync(file, "utf8") };
}

type Doc = { version: 2; profiles: { id: string; name: string; buttons: Record<string, unknown>[] }[] };
const doc = (): Doc => structuredClone(EXAMPLE) as Doc;
const btn = (id: string, action: unknown = { type: "media", key: "mute" }) => ({ id, label: id, color: "#112233", action });

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "ok";
  } catch (err) {
    if (err instanceof SaveError) return err.code;
    throw err;
  }
}

describe("panel/store: leer", () => {
  it("entrega el documento normalizado y una rev que cambia con el archivo", () => {
    const t = setup();
    const a = t.store.read();
    expect(a.error).toBeUndefined();
    expect(parseDeck(a.doc)).toEqual(parseDeck(EXAMPLE));
    writeFileSync(t.file, t.read() + " ");
    expect(t.store.read().rev).not.toBe(a.rev);
  });

  it("acepta BOM; con un archivo roto muestra los botones en uso y el error sin su contenido", () => {
    expect(setup("﻿" + JSON.stringify(EXAMPLE)).store.read().error).toBeUndefined();
    const secretish = "contenido-que-no-debe-salir";
    const broken = setup(`{"version": 2, "profiles": [${secretish}`).store.read();
    expect(broken.error).toBe(`${BUTTONS_FILE} no es JSON válido`);
    expect(JSON.stringify(broken)).not.toContain(secretish);
    expect(parseDeck(broken.doc)).toEqual(parseDeck(EXAMPLE));
    const invalid = setup(JSON.stringify({ version: 2, profiles: [] })).store.read();
    expect(invalid.error).toMatch(/perfiles/);
  });

  it("serializeDeck es el inverso de parseDeck (también carpetas obs-scenes e íconos)", () => {
    const withIcon = doc();
    (withIcon.profiles[0]!.buttons[0] as Record<string, unknown>).icon = "copiar";
    for (const raw of [EXAMPLE, withIcon]) {
      const profiles = parseDeck(raw);
      expect(parseDeck(serializeDeck(profiles))).toEqual(profiles);
    }
    const scenes = serializeDeck(parseDeck(EXAMPLE)).profiles[3]!.buttons[4];
    expect(scenes).toEqual({ id: "obs-escenas", label: "Escenas", color: "#7C3AED", type: "obs-scenes" });
  });
});

describe("panel/store: guardar", () => {
  it("escribe lo validado, deja el anterior en el respaldo y no deja el tmp", async () => {
    const t = setup();
    const before = t.read();
    const { rev } = t.store.read();
    const next = doc();
    next.profiles[0]!.buttons.push(btn("nuevo"));
    const saved = await t.store.save(next, rev, false);
    expect(saved.profiles[0]!.buttons.at(-1)).toMatchObject({ id: "nuevo" });
    expect(parseDeck(JSON.parse(t.read()))).toEqual(saved.profiles);
    expect(readFileSync(join(t.dir, PANEL_BACKUP_FILE), "utf8")).toBe(before);
    expect(existsSync(join(t.dir, PANEL_TMP_FILE))).toBe(false);
    expect(t.store.read().rev).toBe(saved.rev);
    // El respaldo rota: tras otro guardado guarda lo del primero.
    const afterFirst = t.read();
    await t.store.save(doc(), saved.rev, false);
    expect(readFileSync(join(t.dir, PANEL_BACKUP_FILE), "utf8")).toBe(afterFirst);
  });

  it("los nombres de respaldo y tmp quedan ignorados por git", () => {
    // Sube hasta la raíz del repo (la que tiene .git): así funciona también desde el sandbox de Stryker.
    let dir = import.meta.dirname;
    while (!existsSync(join(dir, ".git"))) {
      const up = dirname(dir);
      if (up === dir) throw new Error("no se encontró la raíz del repo");
      dir = up;
    }
    const ignore = readFileSync(join(dir, ".gitignore"), "utf8");
    expect(ignore).toContain("*.local.json");
    expect(ignore).toContain("*.bak.json");
    expect(PANEL_TMP_FILE).toMatch(/\.local\.json$/);
    expect(PANEL_BACKUP_FILE).toMatch(/\.bak\.json$/);
  });

  it("si el rename falla, el archivo queda byte a byte igual y el tmp se borra", async () => {
    const t = setup(undefined, {
      rename: () => {
        throw Object.assign(new Error("disco"), { code: "EIO" });
      },
    });
    const before = t.read();
    expect(await code(t.store.save(doc(), t.store.read().rev, false))).toBe("write_failed");
    expect(t.read()).toBe(before);
    expect(existsSync(join(t.dir, PANEL_TMP_FILE))).toBe(false);
  });

  it("si falla escribir el tmp o el respaldo, el original no se toca", async () => {
    for (const fs of [
      { writeDurable: () => { throw new Error("lleno"); } },
      { copy: () => { throw new Error("sin permiso"); } },
    ] as Partial<StoreFs>[]) {
      const t = setup(undefined, fs);
      const before = t.read();
      expect(await code(t.store.save(doc(), t.store.read().rev, false))).toBe("write_failed");
      expect(t.read()).toBe(before);
      expect(existsSync(join(t.dir, PANEL_TMP_FILE))).toBe(false);
    }
  });

  it("un rename bloqueado un rato (antivirus) se reintenta; uno que no se libera, no", async () => {
    let fails = 2;
    const t = setup(undefined, {
      rename: (from, to) => {
        if (fails-- > 0) throw Object.assign(new Error("ocupado"), { code: "EPERM" });
        renameSync(from, to);
      },
    });
    expect(await code(t.store.save(doc(), t.store.read().rev, false))).toBe("ok");
    let always = 0;
    const stuck = setup(undefined, {
      rename: () => {
        always++;
        throw Object.assign(new Error("ocupado"), { code: "EBUSY" });
      },
    });
    const before = stuck.read();
    expect(await code(stuck.store.save(doc(), stuck.store.read().rev, false))).toBe("write_failed");
    expect(always).toBe(5);
    expect(stuck.read()).toBe(before);
  });

  it("rev vieja (otra pestaña o edición a mano): conflicto y no se escribe", async () => {
    const t = setup();
    const { rev } = t.store.read();
    writeFileSync(t.file, JSON.stringify(EXAMPLE));
    const edited = t.read();
    for (const stale of [rev, "", null, 123, undefined]) {
      expect(await code(t.store.save(doc(), stale, false))).toBe("conflict");
    }
    expect(t.read()).toBe(edited);
  });

  it("dos guardados con la misma rev: gana uno solo", async () => {
    const t = setup();
    const { rev } = t.store.read();
    const a = doc();
    a.profiles[0]!.name = "A";
    const b = doc();
    b.profiles[0]!.name = "B";
    const results = await Promise.all([code(t.store.save(a, rev, false)), code(t.store.save(b, rev, false))]);
    expect(results.sort()).toEqual(["conflict", "ok"]);
    expect(JSON.parse(t.read()).profiles[0].name).toBe("A");
  });

  it("la cola de guardado: con el primer rename en reintento (EBUSY), el segundo save con la misma rev no se intercala", async () => {
    // renameWithRetry espera entre reintentos. Sin la cola, el segundo save
    // entra en esa espera, ve la rev vieja, pisa el tmp y el archivo termina
    // con su contenido aunque el primero diga ok.
    let failOnce = true;
    const t = setup(undefined, {
      rename: (from, to) => {
        if (failOnce) {
          failOnce = false;
          throw Object.assign(new Error("ocupado"), { code: "EBUSY" });
        }
        renameSync(from, to);
      },
    });
    const { rev } = t.store.read();
    const a = doc();
    a.profiles[0]!.name = "Primero";
    const b = doc();
    b.profiles[0]!.name = "Segundo";
    const first = t.store.save(a, rev, false);
    const second = t.store.save(b, rev, false);
    const [okFirst, errSecond] = await Promise.allSettled([first, second]);
    expect(okFirst.status).toBe("fulfilled");
    expect(errSecond.status).toBe("rejected");
    expect((errSecond as PromiseRejectedResult).reason).toBeInstanceOf(SaveError);
    expect(((errSecond as PromiseRejectedResult).reason as SaveError).code).toBe("conflict");
    expect(failOnce).toBe(false);
    expect(JSON.parse(t.read()).profiles[0].name).toBe("Primero");
    // La rev devuelta es la del archivo que quedó en disco.
    expect((okFirst as PromiseFulfilledResult<{ rev: string }>).value.rev).toBe(t.store.read().rev);
  });

  it("guardar sobre un archivo roto lo reemplaza (y el roto queda en el respaldo)", async () => {
    const t = setup("{roto");
    const { rev } = t.store.read();
    expect(await code(t.store.save(doc(), rev, false))).toBe("ok");
    expect(readFileSync(join(t.dir, PANEL_BACKUP_FILE), "utf8")).toBe("{roto");
  });
});

describe("panel/store: el validador rechaza configs inválidas sin tocar el archivo", () => {
  const nest = (depth: number): Record<string, unknown> => {
    let item: Record<string, unknown> = btn("hoja");
    for (let i = 0; i < depth; i++) item = { id: `c${i}`, label: "C", color: "#000000", type: "folder", buttons: [item] };
    return item;
  };
  const cases: [string, unknown][] = [
    ["no es objeto", []],
    ["sin version", { profiles: doc().profiles }],
    ["version 1", { ...doc(), version: 1 }],
    ["sin perfiles", { version: 2, profiles: [] }],
    ["17 perfiles", { version: 2, profiles: Array.from({ length: 17 }, (_, i) => ({ id: `p${i}`, name: "P", buttons: [] })) }],
    ["id de perfil repetido", { version: 2, profiles: [{ id: "a", name: "A", buttons: [] }, { id: "a", name: "B", buttons: [] }] }],
    ["nombre de perfil vacío", { version: 2, profiles: [{ id: "a", name: "", buttons: [] }] }],
    ["id de botón repetido entre perfiles", { version: 2, profiles: [{ id: "a", name: "A", buttons: [btn("x")] }, { id: "b", name: "B", buttons: [btn("x")] }] }],
    ["id con mayúsculas", { version: 2, profiles: [{ id: "a", name: "A", buttons: [btn("X")] }] }],
    ["color inválido", { version: 2, profiles: [{ id: "a", name: "A", buttons: [{ ...btn("x"), color: "red" }] }] }],
    ["label de 65", { version: 2, profiles: [{ id: "a", name: "A", buttons: [{ ...btn("x"), label: "x".repeat(65) }] }] }],
    ["icon inválido", { version: 2, profiles: [{ id: "a", name: "A", buttons: [{ ...btn("x"), icon: "Mic!" }] }] }],
    ["icon vacío", { version: 2, profiles: [{ id: "a", name: "A", buttons: [{ ...btn("x"), icon: "" }] }] }],
    ["tecla no permitida", { version: 2, profiles: [{ id: "a", name: "A", buttons: [btn("x", { type: "hotkey", keys: ["ctrl", "menu"] })] }] }],
    ["modificador al final", { version: 2, profiles: [{ id: "a", name: "A", buttons: [btn("x", { type: "hotkey", keys: ["s", "ctrl"] })] }] }],
    ["url javascript", { version: 2, profiles: [{ id: "a", name: "A", buttons: [btn("x", { type: "url", url: "javascript:alert(1)" })] }] }],
    ["open con guion", { version: 2, profiles: [{ id: "a", name: "A", buttons: [btn("x", { type: "open", target: "-x" })] }] }],
    ["admin no booleano", { version: 2, profiles: [{ id: "a", name: "A", buttons: [btn("x", { type: "open", target: "a", admin: "true" })] }] }],
    ["multi dentro de multi", { version: 2, profiles: [{ id: "a", name: "A", buttons: [btn("x", { type: "multi", steps: [{ type: "multi", steps: [] }] })] }] }],
    ["espera de 0", { version: 2, profiles: [{ id: "a", name: "A", buttons: [btn("x", { type: "multi", steps: [{ type: "media", key: "mute" }, { wait: 0 }] })] }] }],
    ["multi sin acciones", { version: 2, profiles: [{ id: "a", name: "A", buttons: [btn("x", { type: "multi", steps: [{ wait: 10 }] })] }] }],
    ["obs scene sin nombre", { version: 2, profiles: [{ id: "a", name: "A", buttons: [btn("x", { type: "obs", op: "scene" })] }] }],
    ["4 niveles de carpetas", { version: 2, profiles: [{ id: "a", name: "A", buttons: [nest(4)] }] }],
    ["obs-scenes con botones", { version: 2, profiles: [{ id: "a", name: "A", buttons: [{ id: "e", label: "E", color: "#000000", type: "obs-scenes", buttons: [] }] }] }],
    ["tipo desconocido", { version: 2, profiles: [{ id: "a", name: "A", buttons: [btn("x", { type: "borrar-todo" })] }] }],
    ["257 botones", { version: 2, profiles: [{ id: "a", name: "A", buttons: Array.from({ length: 257 }, (_, i) => btn(`b${i}`)) }] }],
  ];

  it.each(cases)("%s", async (_label, raw) => {
    const t = setup();
    const before = t.read();
    const result = t.store.save(raw, t.store.read().rev, true);
    await expect(result).rejects.toBeInstanceOf(SaveError);
    expect(await code(result)).toBe("invalid");
    expect(t.read()).toBe(before);
    expect(existsSync(join(t.dir, PANEL_BACKUP_FILE))).toBe(false);
  });

  it("3 niveles de carpetas e icon válido sí pasan; el icon no viaja al iPad", async () => {
    const t = setup();
    const ok = { version: 2, profiles: [{ id: "a", name: "A", buttons: [nest(3), { ...btn("x"), icon: "mic_1-b" }] }] };
    const saved = await t.store.save(ok, t.store.read().rev, false);
    const item = saved.profiles[0]!.buttons[1]!;
    expect(item.icon).toBe("mic_1-b");
    expect(toPublic(item)).not.toHaveProperty("icon");
  });
});

describe("panel/store: shell con allowShell en false", () => {
  const exampleShell = (profiles: Profile[]) => profiles[0]!.buttons.find((b) => b.id === "shell-ejemplo");

  it("se conserva el que ya estaba aunque se mueva, se renombre o se recoloree; borrarlo también se puede", async () => {
    const t = setup();
    const moved = doc();
    const shell = moved.profiles[0]!.buttons.splice(4, 1)[0]!;
    moved.profiles[1]!.buttons.unshift({ ...shell, label: "Otro nombre", color: "#000000" });
    const saved = await t.store.save(moved, t.store.read().rev, false);
    expect(exampleShell(saved.profiles)).toBeUndefined();
    const removed = doc();
    removed.profiles[0]!.buttons.splice(4, 1);
    expect(await code(t.store.save(removed, saved.rev, false))).toBe("ok");
  });

  it("agregar uno, cambiarle el comando, duplicarlo o meterlo en una multi: shell_disabled", async () => {
    const variants: [string, (d: Doc) => void][] = [
      ["nuevo", (d) => d.profiles[0]!.buttons.push(btn("sh2", { type: "shell", cmd: "calc" }))],
      ["otro comando", (d) => ((d.profiles[0]!.buttons[4]!.action as { cmd: string }).cmd = "calc")],
      ["duplicado", (d) => d.profiles[0]!.buttons.push({ ...d.profiles[0]!.buttons[4]!, id: "shell-copia" })],
      ["paso de multi", (d) => d.profiles[0]!.buttons.push(btn("m", { type: "multi", steps: [{ type: "shell", cmd: "echo hola" }] }))],
      ["un botón normal pasa a shell", (d) => (d.profiles[0]!.buttons[0]!.action = { type: "shell", cmd: "echo" })],
    ];
    for (const [label, change] of variants) {
      const t = setup();
      const before = t.read();
      const next = doc();
      change(next);
      expect(await code(t.store.save(next, t.store.read().rev, false)), label).toBe("shell_disabled");
      expect(t.read(), label).toBe(before);
      // Con allowShell en true, lo mismo sí se guarda.
      expect(await code(t.store.save(next, t.store.read().rev, true)), label).toBe("ok");
    }
  });
});

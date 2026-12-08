// Logger a archivo: rotación (tope pequeño inyectado), fecha en cada línea y
// redacción. La última parte arranca el servidor de verdad en modo
// --autostart (puertos efímeros, plataforma falsa) con un token recién
// generado y comprueba que ni el token del iPad, ni el del panel, ni la URL,
// ni un código de emparejamiento llegan al log.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CONFIG_FILE,
  LOGS_DIR,
  LOG_FILE,
  MIGRATED_FILES,
  PANEL_URL_FILE,
  PANEL_URL_TMP_FILE,
  PID_FILE,
  assertOnlyMiniDeckFiles,
} from "../src/data-files.ts";
import type { EntryKind } from "../src/data-files.ts";
import { panelOf, start } from "../src/index.ts";
import { REDACTED, createFileLogger, redact } from "../src/logger.ts";
import { foldCase } from "../src/platform/data-dir.ts";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import { post } from "./panel-helpers.ts";
import { newToken, until } from "./helpers.ts";

const APP_DIR = join(import.meta.dirname, "..");

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "minideck-log-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Valores ficticios con la forma de los reales. El del iPad, aleatorio por
// corrida (como en las demás pruebas): en el repo no hay ningún token escrito.
const DECK_TOKEN = newToken();
const PANEL_TOKEN = "Abc_-123".repeat(5) + "xyz";
const PANEL_URL = `http://127.0.0.1:47801/${PANEL_TOKEN}/`;

/** El BOM de UTF-8 tal como lo deja readFileSync(…, "utf8"). */
const BOM = "﻿";
const BOM_BYTES = [0xef, 0xbb, 0xbf];

/** Cuántas veces aparece el BOM en el archivo (en bytes). */
function bomCount(bytes: Buffer): number {
  let count = 0;
  for (let at = bytes.indexOf(Buffer.from(BOM_BYTES)); at !== -1; at = bytes.indexOf(Buffer.from(BOM_BYTES), at + 1)) count++;
  return count;
}

describe("redact", () => {
  it("los formatos de token, la URL del panel y los códigos, aunque nadie los avise", () => {
    expect(PANEL_TOKEN).toHaveLength(43);
    const lines = [
      `token ${DECK_TOKEN} fin`,
      `panel ${PANEL_TOKEN} fin`,
      `  ${PANEL_URL}`,
      `http://localhost:47801/${PANEL_TOKEN}/api/deck`,
      "Código de emparejamiento: 482913",
      "codigo nuevo 482913",
    ];
    for (const line of lines) {
      const out = redact(line, []);
      expect(out, line).toContain(REDACTED);
      expect(out, line).not.toContain(DECK_TOKEN);
      expect(out, line).not.toContain(PANEL_TOKEN);
      expect(out, line).not.toContain("482913");
    }
  });

  it("los secretos avisados, en cualquier parte de la línea", () => {
    expect(redact("algo 482913 raro", ["482913"])).toBe(`algo ${REDACTED} raro`);
    expect(redact(`x${DECK_TOKEN.slice(0, 20)}y`, [DECK_TOKEN.slice(0, 20)])).toBe(`x${REDACTED}y`);
  });

  it("deja tranquilo lo que no es secreto", () => {
    for (const line of [
      "MiniDeck escuchando en el puerto 47800 (TCP).",
      "Perfiles: 2. Botones: 12. Acciones shell: deshabilitadas.",
      "Panel listo: ábrelo con npm run abrir-panel",
    ]) {
      expect(redact(line, [])).toBe(line);
    }
  });

  it("un secreto vacío o muy corto no borra media línea", () => {
    expect(redact("Botones: 12", ["", "1"])).toBe("Botones: 12");
  });

  // Cada regla por separado (Stryker: si una se cae, otra no la tapa).
  it("URL local: se oculta todo lo que sigue al puerto, aunque el token sea corto o raro", () => {
    expect(redact("abre http://127.0.0.1:47801/corto/api?x=1 ya", [])).toBe(`abre http://127.0.0.1:47801/${REDACTED} ya`);
    expect(redact("LOCALHOST:9/a.b", [])).toBe(`LOCALHOST:9/${REDACTED}`);
  });

  it("forma de token: 43 o más del alfabeto base64url; 42 no", () => {
    expect(redact(`(${"a".repeat(43)})`, [])).toBe(`(${REDACTED})`);
    expect(redact(`(${"a".repeat(42)})`, [])).toBe(`(${"a".repeat(42)})`);
  });

  it("código: 6 dígitos cerca de 'código', no 5 ni 7", () => {
    expect(redact("código 12345 y código 1234567", [])).toBe("código 12345 y código 1234567");
    expect(redact("Código de emparejamiento: 654321.", [])).toBe(`Código de emparejamiento: ${REDACTED}.`);
  });

  it("un secreto avisado de 4 caracteres ya cuenta", () => {
    expect(redact("pin 4821 ok", ["4821"])).toBe(`pin ${REDACTED} ok`);
  });
});

describe("createFileLogger", () => {
  it("una línea por evento, con la fecha, sin repetir la fecha que traía", () => {
    const dir = join(tempDir(), LOGS_DIR);
    const logger = createFileLogger({ dir, now: () => new Date("2026-12-08T10:20:30.456Z") });
    logger.write("primera");
    logger.write("[2026-12-08T10:00:00.000Z] segunda con fecha propia");
    const text = readFileSync(join(dir, LOG_FILE), "utf8");
    expect(text).toBe(
      BOM + "2026-12-08T10:20:30.456Z primera\n2026-12-08T10:20:30.456Z segunda con fecha propia\n",
    );
  });

  it("los saltos de línea no inventan líneas nuevas", () => {
    const dir = join(tempDir(), LOGS_DIR);
    const logger = createFileLogger({ dir, now: () => new Date(0) });
    logger.write("uno\ndos\r\ntres");
    expect(readFileSync(join(dir, LOG_FILE), "utf8")).toBe(BOM + "1970-01-01T00:00:00.000Z uno dos tres\n");
  });

  it("secret(): ignora valores cortos (no borra números cualquiera)", () => {
    const dir = join(tempDir(), LOGS_DIR);
    const logger = createFileLogger({ dir, now: () => new Date(0) });
    logger.secret("12");
    logger.secret("482913");
    logger.write("Botones: 12, código viejo 482913x");
    expect(readFileSync(join(dir, LOG_FILE), "utf8")).toBe(BOM + `1970-01-01T00:00:00.000Z Botones: 12, código viejo ${REDACTED}x\n`);
  });

  it("secret(): recuerda los últimos 64 (el más viejo se olvida)", () => {
    const dir = join(tempDir(), LOGS_DIR);
    const logger = createFileLogger({ dir, now: () => new Date(0) });
    for (let i = 0; i <= 64; i++) logger.secret(`s3cr${String(i).padStart(3, "0")}`);
    logger.write("s3cr000 s3cr001 s3cr064");
    expect(readFileSync(join(dir, LOG_FILE), "utf8")).toBe(BOM + `1970-01-01T00:00:00.000Z s3cr000 ${REDACTED} ${REDACTED}\n`);
  });

  it("rota por tamaño: minideck.log, .1 y .2, nunca más", () => {
    const dir = join(tempDir(), LOGS_DIR);
    const logger = createFileLogger({ dir, maxBytes: 200, now: () => new Date(0) });
    for (let i = 0; i < 60; i++) logger.write(`línea número ${String(i).padStart(3, "0")} ${"x".repeat(20)}`);
    expect(readdirSync(dir).sort()).toEqual([LOG_FILE, `${LOG_FILE}.1`, `${LOG_FILE}.2`]);
    for (const name of readdirSync(dir)) {
      expect(readFileSync(join(dir, name)).length, name).toBeLessThanOrEqual(200);
    }
    // Lo más nuevo en minideck.log, lo anterior en .1, y así.
    expect(readFileSync(join(dir, LOG_FILE), "utf8")).toContain("línea número 059");
    const older = readFileSync(join(dir, `${LOG_FILE}.1`), "utf8");
    const lastOlder = Number(/(\d{3}) x+\n$/.exec(older)![1]);
    const firstNew = Number(/número (\d{3})/.exec(readFileSync(join(dir, LOG_FILE), "utf8"))![1]);
    expect(lastOlder + 1).toBe(firstNew);
  });

  // PowerShell 5.1 (Get-Content sin -Encoding) lee un archivo sin BOM como
  // ANSI y rompe las tildes. Con BOM lo lee como UTF-8.
  it("UTF-8 con BOM al crear el archivo: una vez, al principio, no en cada línea", () => {
    const dir = join(tempDir(), LOGS_DIR);
    const logger = createFileLogger({ dir, now: () => new Date(0) });
    logger.write("código de salida, canción");
    logger.write("segunda");
    const bytes = readFileSync(join(dir, LOG_FILE));
    expect([...bytes.subarray(0, 3)]).toEqual(BOM_BYTES);
    expect(bomCount(bytes)).toBe(1);
    expect(bytes.subarray(3).toString("utf8")).toBe(
      "1970-01-01T00:00:00.000Z código de salida, canción\n1970-01-01T00:00:00.000Z segunda\n",
    );
  });

  it("cada archivo rotado empieza con su BOM (una sola vez) y respeta el tope", () => {
    const dir = join(tempDir(), LOGS_DIR);
    const logger = createFileLogger({ dir, maxBytes: 200, now: () => new Date(0) });
    for (let i = 0; i < 60; i++) logger.write(`línea ${String(i).padStart(3, "0")} ${"x".repeat(20)}`);
    expect(readdirSync(dir).sort()).toEqual([LOG_FILE, `${LOG_FILE}.1`, `${LOG_FILE}.2`]);
    for (const name of readdirSync(dir)) {
      const bytes = readFileSync(join(dir, name));
      expect([...bytes.subarray(0, 3)], name).toEqual(BOM_BYTES);
      expect(bomCount(bytes), name).toBe(1);
      expect(bytes.length, name).toBeLessThanOrEqual(200);
    }
  });

  it("archivo que ya existe vacío: recibe el BOM; con contenido (log viejo): se anexa sin BOM en el medio", () => {
    const root = tempDir();
    const empty = join(root, "vacio");
    mkdirSync(empty);
    writeFileSync(join(empty, LOG_FILE), "");
    createFileLogger({ dir: empty, now: () => new Date(0) }).write("hola");
    expect(readFileSync(join(empty, LOG_FILE), "utf8")).toBe(BOM + "1970-01-01T00:00:00.000Z hola\n");

    const old = join(root, "viejo");
    mkdirSync(old);
    writeFileSync(join(old, LOG_FILE), "línea vieja\n");
    createFileLogger({ dir: old, now: () => new Date(0) }).write("nueva");
    expect(bomCount(readFileSync(join(old, LOG_FILE)))).toBe(0);
  });

  it("el tope por defecto es 5 MB", () => {
    const dir = join(tempDir(), LOGS_DIR);
    mkdirSync(dir);
    writeFileSync(join(dir, LOG_FILE), Buffer.alloc(5 * 1024 * 1024 - 10, 0x61));
    const logger = createFileLogger({ dir, now: () => new Date(0) });
    logger.write("cabe justo? no: rota");
    expect(existsSync(join(dir, `${LOG_FILE}.1`))).toBe(true);
    expect(readFileSync(join(dir, LOG_FILE), "utf8")).toContain("rota");
  });

  it("redacta al escribir: ningún secreto llega al disco", () => {
    const dir = join(tempDir(), LOGS_DIR);
    const logger = createFileLogger({ dir, now: () => new Date(0) });
    logger.secret("482913");
    logger.write(`Primer arranque. Token: ${DECK_TOKEN}`);
    logger.write(`  ${PANEL_URL}`);
    logger.write("el código 482913 venció");
    const text = readFileSync(join(dir, LOG_FILE), "utf8");
    expect(text).not.toContain(DECK_TOKEN);
    expect(text).not.toContain(PANEL_TOKEN);
    expect(text).not.toContain("482913");
    expect(text.match(new RegExp(REDACTED.replace(/[[\]]/g, "\\$&"), "g"))).toHaveLength(3);
  });

  it("nunca lanza: si no puede escribir, sigue sin log", () => {
    const root = tempDir();
    // logs/ es un archivo: no se puede crear la carpeta.
    writeFileSync(join(root, LOGS_DIR), "no soy carpeta");
    const logger = createFileLogger({ dir: join(root, LOGS_DIR), now: () => new Date(0) });
    expect(() => logger.write("hola")).not.toThrow();
  });
});

describe("carpeta de datos: los archivos nuevos son de MiniDeck", () => {
  function lister(tree: Record<string, { name: string; kind: EntryKind }[]>) {
    return (dir: string) => tree[dir] ?? [];
  }
  const join2 = (a: string, b: string) => `${a}/${b}`;

  it("la guarda de carpeta ajena acepta logs/, el PID y la URL del panel", () => {
    const list = lister({
      d: [
        { name: CONFIG_FILE, kind: "file" },
        { name: PID_FILE, kind: "file" },
        { name: PANEL_URL_FILE, kind: "file" },
        { name: PANEL_URL_TMP_FILE, kind: "file" },
        { name: LOGS_DIR, kind: "dir" },
      ],
      "d/logs": [
        { name: LOG_FILE, kind: "file" },
        { name: `${LOG_FILE}.1`, kind: "file" },
        { name: `${LOG_FILE}.2`, kind: "file" },
      ],
    });
    expect(() => assertOnlyMiniDeckFiles("d", list, join2, foldCase)).not.toThrow();
  });

  it("pero no cualquier cosa dentro de logs/, ni un logs que no es carpeta", () => {
    const foreign = lister({ d: [{ name: LOGS_DIR, kind: "dir" }], "d/logs": [{ name: "otro.txt", kind: "file" }] });
    expect(() => assertOnlyMiniDeckFiles("d", foreign, join2, foldCase)).toThrow();
    const notDir = lister({ d: [{ name: LOGS_DIR, kind: "file" }] });
    expect(() => assertOnlyMiniDeckFiles("d", notDir, join2, foldCase)).toThrow();
    const nested = lister({ d: [{ name: LOGS_DIR, kind: "dir" }], "d/logs": [{ name: "sub", kind: "dir" }] });
    expect(() => assertOnlyMiniDeckFiles("d", nested, join2, foldCase)).toThrow();
  });

  it("la migración no copia ni el PID, ni la URL, ni el log", () => {
    for (const name of [PID_FILE, PANEL_URL_FILE, PANEL_URL_TMP_FILE, LOGS_DIR, LOG_FILE]) {
      expect(MIGRATED_FILES).not.toContain(name);
    }
  });
});

function fakeWindows() {
  return createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    env: {},
    runSync: () => ({ status: 0 }),
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
    spawnPicker: () => {
      throw new Error("las pruebas no abren diálogos");
    },
  });
}

function allLogs(dir: string): string {
  const logs = join(dir, LOGS_DIR);
  if (!existsSync(logs)) return "";
  return readdirSync(logs)
    .map((name) => readFileSync(join(logs, name), "utf8"))
    .join("\n");
}

describe("arranque completo en modo --autostart", () => {
  it("ni el token del iPad, ni el del panel, ni la URL, ni el código llegan al log", async () => {
    const dir = tempDir();
    const logger = createFileLogger({ dir: join(dir, LOGS_DIR) });
    const server: Server = start({
      dir,
      appDir: APP_DIR,
      platform: fakeWindows(),
      print: (line) => logger.write(line),
      printError: (line) => logger.write(line),
      secret: (value) => logger.secret(value),
      autostart: true,
      runtimeFiles: true,
      port: 0,
      listenHost: "127.0.0.1",
      panelPort: 0,
      exit: () => {},
    });
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const url = await panelOf(server)!.ready;
    expect(url).not.toBeNull();
    const panel = panelOf(server)!.panel;
    const port = Number(new URL(url!).port);
    const pair = await post(port, panel.token, "api/pair", {});
    const code = (JSON.parse(pair.body) as { code: string }).code;
    expect(code).toMatch(/^\d{6}$/);
    await until(() => existsSync(join(dir, PANEL_URL_FILE)));

    // Primer arranque: el token se acaba de crear en la carpeta temporal.
    const deckToken = (JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8")) as { token: string }).token;
    const text = allLogs(dir);
    expect(text).toMatch(/Primer arranque/);
    expect(text).toMatch(/npm run abrir-panel/);
    expect(text).toMatch(/escuchando/);
    expect(text).not.toContain(deckToken);
    expect(text).not.toContain(panel.token);
    expect(text).not.toContain(url!);
    expect(text).not.toContain(code);
    expect(text).not.toMatch(/https?:\/\/\S+\//);

    // La URL sí queda, solo en su archivo.
    expect(JSON.parse(readFileSync(join(dir, PANEL_URL_FILE), "utf8"))).toEqual({ url });
  });

  it("modo consola: la consola sigue mostrando la URL; el log, no", async () => {
    const dir = tempDir();
    const logger = createFileLogger({ dir: join(dir, LOGS_DIR) });
    const consoleLines: string[] = [];
    const tee = (line: string): void => {
      consoleLines.push(line);
      logger.write(line);
    };
    const server: Server = start({
      dir,
      appDir: APP_DIR,
      platform: fakeWindows(),
      print: tee,
      printError: tee,
      secret: (value) => logger.secret(value),
      runtimeFiles: true,
      port: 0,
      listenHost: "127.0.0.1",
      panelPort: 0,
      exit: () => {},
    });
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const url = (await panelOf(server)!.ready)!;
    const deckToken = (JSON.parse(readFileSync(join(dir, CONFIG_FILE), "utf8")) as { token: string }).token;
    expect(consoleLines.join("\n")).toContain(url);
    expect(consoleLines.join("\n")).toContain(deckToken);
    const text = allLogs(dir);
    expect(text).toMatch(/escuchando/);
    expect(text).not.toContain(url);
    expect(text).not.toContain(deckToken);
  });
});

// C8 (plan, sección 11): la hora de inicio de un proceso por su PID, según
// Windows (Platform.nodeProcessStart). Es lo que confirma que un PID anotado
// sigue siendo el MiniDeck que lo anotó. runOutput falso: nunca se lanza
// PowerShell ni se mira un proceso real.
import { describe, expect, it } from "vitest";
import { createWindowsPlatform } from "../src/platform/windows.ts";
import type { OutputResult } from "../src/platform/windows-autostart.ts";

interface Call {
  command: string;
  args: string[];
}

function fakeQuery(result: OutputResult) {
  const calls: Call[] = [];
  const platform = createWindowsPlatform({
    account: "EQUIPO-DE-PRUEBA\\usuario-de-prueba",
    env: {},
    runSync: () => ({ status: 0 }),
    runOutput: (command, args) => (calls.push({ command, args }), result),
    loadRobot: () => {
      throw new Error("las pruebas no usan el teclado real");
    },
  });
  return { platform, calls };
}

const START = 1_765_400_000_123;

describe("C8: Platform.nodeProcessStart en Windows", () => {
  it("pregunta por ESE PID con el PowerShell de System32 y devuelve la hora de inicio en ms si es node.exe", () => {
    const { platform, calls } = fakeQuery({ status: 0, stdout: `node.exe|${START}\r\n` });
    expect(platform.nodeProcessStart?.(4242)).toBe(START);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.command.toLowerCase()).toMatch(/[\\/]system32[\\/]windowspowershell[\\/]v1\.0[\\/]powershell\.exe$/);
    expect(calls[0]!.args).toContain("-NoProfile");
    expect(calls[0]!.args).toContain("-NonInteractive");
    const script = calls[0]!.args.at(-1)!;
    expect(script).toContain("ProcessId = 4242");
    expect(script).not.toMatch(/ProcessId = (?!4242\b)/);
  });

  it("el nombre se compara sin mayúsculas (Windows): NODE.EXE también es node.exe", () => {
    expect(fakeQuery({ status: 0, stdout: `NODE.EXE|${START}` }).platform.nodeProcessStart?.(4242)).toBe(START);
  });

  it("otro programa: null (no confirmado)", () => {
    for (const name of ["Code.exe", "node.exe.evil", "node", "nvidia-smi.exe", "xnode.exe"]) {
      expect(fakeQuery({ status: 0, stdout: `${name}|${START}\r\n` }).platform.nodeProcessStart?.(4242), name).toBeNull();
    }
  });

  it("el PID no existe (salida vacía): null", () => {
    expect(fakeQuery({ status: 0, stdout: "" }).platform.nodeProcessStart?.(4242)).toBeNull();
  });

  it("consulta fallida o salida rara: null", () => {
    const cases: OutputResult[] = [
      { status: 1, stdout: `node.exe|${START}` },
      { status: null, stdout: `node.exe|${START}`, error: new Error("no arrancó") },
      { status: 0, stdout: "node.exe|ayer" },
      { status: 0, stdout: "node.exe|" },
      { status: 0, stdout: `node.exe|${START}|x` },
      { status: 0, stdout: `node.exe|${START}\r\nnode.exe|${START}` },
      { status: 0, stdout: `x node.exe|${START}` },
      { status: 0, stdout: "node.exe|99999999999999999999" },
    ];
    for (const result of cases) {
      expect(fakeQuery(result).platform.nodeProcessStart?.(4242), JSON.stringify(result.stdout)).toBeNull();
    }
  });

  it("revisión adversarial: si lanzar la consulta lanza, null y no se propaga", () => {
    const platform = createWindowsPlatform({
      env: {},
      runSync: () => ({ status: 0 }),
      runOutput: () => {
        throw new Error("spawnSync falso que lanza");
      },
    });
    expect(platform.nodeProcessStart?.(4242)).toBeNull();
  });

  it("un PID que no es entero positivo ni se consulta", () => {
    const { platform, calls } = fakeQuery({ status: 0, stdout: `node.exe|${START}` });
    for (const pid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 32]) {
      expect(platform.nodeProcessStart?.(pid), String(pid)).toBeNull();
    }
    expect(calls).toEqual([]);
  });
});

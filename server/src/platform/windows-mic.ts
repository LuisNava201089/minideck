// Mute del micrófono en Windows con Core Audio (IAudioEndpointVolume), sin
// binarios de terceros: un único powershell.exe auxiliar, hijo del servidor,
// compila el C# una vez y atiende órdenes por stdin. Termina solo cuando se
// cierra su stdin, así que no sobrevive al servidor.
import { spawn as nodeSpawn } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { MicError } from "./mic.ts";
import type { Mic, MicOp } from "./mic.ts";

/**
 * Plazos de una orden: esperando turno (o el arranque) y ya enviada. Van
 * separados para que toda orden enviada tenga su plazo completo de respuesta.
 * Sumados quedan bajo los 5 s que espera el iPad.
 */
export const MIC_QUEUE_TIMEOUT_MS = 2000;
export const MIC_REPLY_TIMEOUT_MS = 2000;
/** Plazo para que el auxiliar compile y avise que está listo. */
export const MIC_START_TIMEOUT_MS = 20_000;
export const MIC_RETRY_MIN_MS = 1000;
export const MIC_RETRY_MAX_MS = 60_000;
/** Una línea más larga que esto no es del protocolo. */
const MAX_LINE = 256;

// El orden de los métodos de cada interfaz es el de su vtable: no reordenar.
// El estado se lee del dispositivo de captura por defecto (rol 0, consola); al
// escribir se aplica también al de comunicaciones (rol 2) si es otro.
export const MIC_CSHARP = `
using System;
using System.Runtime.InteropServices;

namespace MiniDeck {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class MMDeviceEnumeratorClass { }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object result);
    [PreserveSig] int OpenPropertyStore(int access, out IntPtr store);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
  }

  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
    [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
    [PreserveSig] int GetChannelCount(out uint count);
    [PreserveSig] int SetMasterVolumeLevel(float level, ref Guid context);
    [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid context);
    [PreserveSig] int GetMasterVolumeLevel(out float level);
    [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
    [PreserveSig] int SetChannelVolumeLevel(uint channel, float level, ref Guid context);
    [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
    [PreserveSig] int GetChannelVolumeLevel(uint channel, out float level);
    [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }

  class Endpoint {
    public string Id;
    public IAudioEndpointVolume Volume;
  }

  public static class Mic {
    const int Capture = 1, ConsoleRole = 0, Communications = 2, AllContexts = 23;
    const int NotFound = unchecked((int)0x80070490);

    static void Check(int hr) { if (hr < 0) Marshal.ThrowExceptionForHR(hr); }

    static Endpoint Open(IMMDeviceEnumerator devices, int role) {
      IMMDevice device;
      int hr = devices.GetDefaultAudioEndpoint(Capture, role, out device);
      if (hr == NotFound) return null;
      Check(hr);
      Endpoint endpoint = new Endpoint();
      Check(device.GetId(out endpoint.Id));
      Guid iid = typeof(IAudioEndpointVolume).GUID;
      object volume;
      Check(device.Activate(ref iid, AllContexts, IntPtr.Zero, out volume));
      endpoint.Volume = (IAudioEndpointVolume)volume;
      return endpoint;
    }

    static bool Read(Endpoint endpoint) {
      bool muted;
      Check(endpoint.Volume.GetMute(out muted));
      return muted;
    }

    static void Write(Endpoint endpoint, bool muted) {
      Guid context = Guid.Empty;
      Check(endpoint.Volume.SetMute(muted, ref context));
    }

    public static string Run(string op) {
      try {
        if (op != "read" && op != "toggle" && op != "mute" && op != "unmute") return "err fail";
        IMMDeviceEnumerator devices = (IMMDeviceEnumerator)new MMDeviceEnumeratorClass();
        Endpoint main = Open(devices, ConsoleRole);
        if (main == null) return "err nomic";
        if (op != "read") {
          bool target = op == "mute" || (op == "toggle" && !Read(main));
          bool failed = false;
          try { Write(main, target); } catch (Exception) { failed = true; }
          // Si el de comunicaciones falla se avisa: Discord o Teams podrian seguir abiertos.
          try {
            Endpoint calls = Open(devices, Communications);
            if (calls != null && calls.Id != main.Id) Write(calls, target);
          } catch (Exception) { failed = true; }
          if (failed) return "err fail";
        }
        return Read(main) ? "ok 1" : "ok 0";
      } catch (Exception) {
        return "err fail";
      }
    }
  }
}
`;

export const MIC_SCRIPT = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
Add-Type -TypeDefinition @'
${MIC_CSHARP}
'@
} catch { [Console]::Out.WriteLine('fatal'); exit 1 }
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $seq, $op = $line.Split(' ')
  [Console]::Out.WriteLine("$seq " + [MiniDeck.Mic]::Run($op))
}
`;

/** Lo que se usa del proceso auxiliar. Las pruebas entregan uno falso. */
export interface HelperProcess {
  stdin: {
    write(data: string): unknown;
    on(event: "error", listener: () => void): unknown;
  } | null;
  stdout: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  on(event: "error" | "exit", listener: () => void): unknown;
  kill(): unknown;
}

export type SpawnHelper = (command: string, args: string[], options: SpawnOptions) => HelperProcess;

export interface WindowsMicDeps {
  /** Ruta completa de powershell.exe. */
  powershell: string;
  spawnHelper?: SpawnHelper;
  /** Reloj de la pausa entre reinicios. */
  now?: () => number;
}

interface Request {
  seq: number;
  op: MicOp | "read";
  resolve(muted: boolean): void;
  reject(error: MicError): void;
  timer: NodeJS.Timeout;
}

interface Helper {
  process: HelperProcess;
  ready: boolean;
  buffer: string;
  startTimer: NodeJS.Timeout;
}

export function createWindowsMic(deps: WindowsMicDeps): Mic {
  const spawnHelper = deps.spawnHelper ?? (nodeSpawn as unknown as SpawnHelper);
  const now = deps.now ?? (() => performance.now());
  /** Pedidos en orden. Solo el primero puede estar enviado (`sent`). */
  const queue: Request[] = [];
  let sent: Request | null = null;
  let helper: Helper | null = null;
  let closed = false;
  let seq = 0;
  let failures = 0;
  let retryAt = 0;

  const failed = (): MicError => new MicError("mic_failed", "falló la llamada al micrófono");

  function settle(request: Request): void {
    clearTimeout(request.timer);
    const index = queue.indexOf(request);
    if (index >= 0) queue.splice(index, 1);
    if (sent === request) sent = null;
  }

  function rejectAll(): void {
    for (const request of [...queue]) {
      settle(request);
      request.reject(failed());
    }
  }

  function backOff(): void {
    failures++;
    retryAt = now() + Math.min(MIC_RETRY_MAX_MS, MIC_RETRY_MIN_MS * 2 ** Math.min(failures - 1, 16));
  }

  /** Mata el auxiliar actual. */
  function discard(): void {
    const old = helper;
    if (!old) return;
    helper = null;
    clearTimeout(old.startTimer);
    try {
      old.process.kill();
    } catch {
      // Ya estaba muerto.
    }
  }

  /** El auxiliar no sirve. Nada de lo pendiente pasa al siguiente: no hay órdenes atrasadas. */
  function broken(which: Helper): void {
    if (helper !== which) return;
    backOff();
    discard();
    rejectAll();
  }

  function startHelper(): void {
    const encoded = Buffer.from(MIC_SCRIPT, "utf16le").toString("base64");
    const child = spawnHelper(
      deps.powershell,
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
    );
    const current: Helper = {
      process: child,
      ready: false,
      buffer: "",
      startTimer: setTimeout(() => broken(current), MIC_START_TIMEOUT_MS),
    };
    helper = current;
    child.on("error", () => broken(current));
    child.on("exit", () => broken(current));
    if (!child.stdin || !child.stdout) {
      broken(current);
      return;
    }
    // Sin esto, un EPIPE al escribirle a un auxiliar muerto tumbaría el servidor.
    child.stdin.on("error", () => broken(current));
    child.stdout.on("data", (chunk) => {
      if (helper !== current) return;
      current.buffer += chunk.toString();
      let end = current.buffer.indexOf("\n");
      while (end >= 0 && helper === current) {
        const line = current.buffer.slice(0, end).trim();
        current.buffer = current.buffer.slice(end + 1);
        receive(current, line);
        end = current.buffer.indexOf("\n");
      }
      if (current.buffer.length > MAX_LINE) broken(current);
    });
  }

  function receive(current: Helper, line: string): void {
    if (line === "fatal") {
      broken(current);
      return;
    }
    if (line === "ready") {
      current.ready = true;
      clearTimeout(current.startTimer);
      pump();
      return;
    }
    const match = /^(\d+) (ok [01]|err nomic|err fail)$/.exec(line);
    const request = sent;
    if (!match || !request || Number(match[1]) !== request.seq) return;
    const answer = match[2] as string;
    settle(request);
    // El auxiliar contesta: está sano, aunque no haya micrófono.
    failures = 0;
    retryAt = 0;
    if (answer === "err nomic") request.reject(new MicError("no_mic", "no hay un micrófono por defecto"));
    else if (answer === "err fail") request.reject(failed());
    else request.resolve(answer === "ok 1");
    pump();
  }

  function pump(): void {
    const next = queue[0];
    if (!next || sent || !helper?.ready) return;
    sent = next;
    clearTimeout(next.timer);
    next.timer = setTimeout(() => expire(next), MIC_REPLY_TIMEOUT_MS);
    helper.process.stdin?.write(`${next.seq} ${next.op}\n`);
  }

  function expire(request: Request): void {
    const wasSent = sent === request;
    settle(request);
    request.reject(new MicError("mic_timeout", "el micrófono no respondió a tiempo"));
    // Enviada y sin respuesta: el auxiliar está colgado. Sin enviar: simplemente no sale.
    if (wasSent && helper) broken(helper);
  }

  function call(op: MicOp | "read"): Promise<boolean> {
    return new Promise((resolve, reject) => {
      if (closed || (!helper && now() < retryAt)) {
        reject(failed());
        return;
      }
      const request: Request = {
        seq: ++seq,
        op,
        resolve,
        reject,
        timer: setTimeout(() => expire(request), MIC_QUEUE_TIMEOUT_MS),
      };
      queue.push(request);
      if (helper) {
        pump();
        return;
      }
      try {
        startHelper();
      } catch {
        backOff();
        rejectAll();
      }
    });
  }

  return {
    read: () => call("read"),
    apply: (op) => call(op),
    close() {
      closed = true;
      discard();
      rejectAll();
    },
  };
}

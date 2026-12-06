// Extracción y conversión de íconos en Windows con PowerShell + System.Drawing.
//
// Sin inyección: los tres scripts son texto FIJO (van en -EncodedCommand) y
// ninguna ruta se pega dentro. Las rutas viajan solo como variables de
// entorno (MINIDECK_ICON_*), que PowerShell lee como datos. Spawn sin shell,
// sin ventana, con plazo y kill si se pasa, y una sola extracción a la vez.
//
// Solo unidades locales: Node exige letra de unidad (ni UNC, ni relativas, ni
// flujos alternos) y el script además pide a Windows el tipo de unidad
// (DriveInfo): solo Fixed o Removable. Vale para el .exe, para el TargetPath y
// para el IconLocation de un .lnk, antes de abrir nada. Así una ruta de red
// nunca se toca (abrirla mandaría las credenciales de Windows a ese equipo).
import { spawn as nodeSpawn } from "node:child_process";
import { IconError } from "../icon-error.ts";
import type { ImageTools } from "./image-tools.ts";

/** Lo mínimo de un ChildProcess que se usa. Las pruebas usan uno falso. */
export interface IconProcess {
  stdout: NodeJS.ReadableStream | null;
  once(event: "error", listener: (err: Error) => void): unknown;
  once(event: "close", listener: (code: number | null) => void): unknown;
  kill(): unknown;
}

/** `env`: solo las variables MINIDECK_ICON_* (el resto del entorno lo agrega el spawn real). */
export type SpawnIcon = (command: string, args: string[], env: Record<string, string>) => IconProcess;

export const ICON_TIMEOUT_MS = 15_000;
export const ICON_SPAWN_OPTIONS = { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] } as const;
/** Una ruta de Steam no necesita más; lo que sobre se descarta. */
const MAX_STDOUT = 4096;
const BASE_ARGS = ["-NoProfile", "-NonInteractive", "-NoLogo"] as const;

const defaultSpawn: SpawnIcon = (command, args, env) =>
  nodeSpawn(command, args, { ...ICON_SPAWN_OPTIONS, stdio: [...ICON_SPAWN_OPTIONS.stdio], env: { ...process.env, ...env } });

/** Solo unidades locales (Fixed, Removable) con letra y barra invertida. */
const TEST_LOCAL = [
  "function Test-Local([string]$p) {",
  "  if ([string]::IsNullOrWhiteSpace($p)) { return $false }",
  "  if ($p -notmatch '^[A-Za-z]:\\\\') { return $false }",
  "  try { $kind = ([System.IO.DriveInfo]::new($p.Substring(0, 1))).DriveType } catch { return $false }",
  "  return ($kind -eq [System.IO.DriveType]::Fixed) -or ($kind -eq [System.IO.DriveType]::Removable)",
  "}",
];

/** Dibuja la imagen centrada en un PNG de 128×128 con fondo transparente. */
const SAVE_PNG = [
  "function Save-Png($image, [string]$path) {",
  "  $size = 128",
  "  $bitmap = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)",
  "  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)",
  "  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic",
  "  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality",
  "  $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality",
  "  $graphics.Clear([System.Drawing.Color]::Transparent)",
  "  $scale = [Math]::Min($size / $image.Width, $size / $image.Height)",
  "  $w = [int][Math]::Max(1, [Math]::Round($image.Width * $scale))",
  "  $h = [int][Math]::Max(1, [Math]::Round($image.Height * $scale))",
  "  $graphics.DrawImage($image, [int](($size - $w) / 2), [int](($size - $h) / 2), $w, $h)",
  "  $graphics.Dispose()",
  "  $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)",
  "  $bitmap.Dispose()",
  "}",
];

const PRELUDE = ["$ErrorActionPreference = 'Stop'", ...TEST_LOCAL];

/**
 * Ícono de un .exe o .lnk (MINIDECK_ICON_IN) a PNG (MINIDECK_ICON_OUT).
 * Salidas: 0 bien, 3 destino no local, 4 sin ícono; cualquier error, 1.
 */
export const EXTRACT_ICON_SCRIPT = [
  ...PRELUDE,
  ...SAVE_PNG,
  "$in = $env:MINIDECK_ICON_IN",
  "$out = $env:MINIDECK_ICON_OUT",
  "if (-not (Test-Local $in)) { exit 3 }",
  "if (-not (Test-Path -LiteralPath $in -PathType Leaf)) { exit 4 }",
  "$source = $in",
  "$index = 0",
  "if ($env:MINIDECK_ICON_INDEX -match '^-?[0-9]{1,6}$') { $index = [int]$env:MINIDECK_ICON_INDEX }",
  "if ($in -match '\\.lnk$') {",
  "  $shell = New-Object -ComObject WScript.Shell",
  "  $shortcut = $shell.CreateShortcut($in)",
  "  $target = $shortcut.TargetPath",
  "  if ($target -and -not (Test-Local $target)) { exit 3 }",
  "  $location = [string]$shortcut.IconLocation",
  "  $iconPath = ''",
  "  if ($location) {",
  "    $comma = $location.LastIndexOf(',')",
  "    if ($comma -ge 0) { $iconPath = $location.Substring(0, $comma); $index = [int]$location.Substring($comma + 1) } else { $iconPath = $location }",
  "    $iconPath = [Environment]::ExpandEnvironmentVariables($iconPath.Trim())",
  "  }",
  "  if ($iconPath -and -not (Test-Local $iconPath)) { exit 3 }",
  "  if ($iconPath) { $source = $iconPath } elseif ($target) { $source = $target; $index = 0 } else { exit 4 }",
  "}",
  "Add-Type -AssemblyName System.Drawing",
  "Add-Type -TypeDefinition @'",
  "using System;",
  "using System.Runtime.InteropServices;",
  "public static class MiniDeckIcon {",
  '  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]',
  "  public static extern int SHDefExtractIconW(string file, int index, uint flags, out IntPtr large, out IntPtr small, uint size);",
  '  [DllImport("user32.dll")]',
  "  public static extern bool DestroyIcon(IntPtr handle);",
  "}",
  "'@",
  "$large = [IntPtr]::Zero",
  "$small = [IntPtr]::Zero",
  "$image = $null",
  "$wanted = [uint32](256 -bor (16 -shl 16))",
  "if ([MiniDeckIcon]::SHDefExtractIconW($source, $index, 0, [ref]$large, [ref]$small, $wanted) -eq 0 -and $large -ne [IntPtr]::Zero) {",
  "  $image = ([System.Drawing.Icon]::FromHandle($large)).ToBitmap()",
  "  [void][MiniDeckIcon]::DestroyIcon($large)",
  "  if ($small -ne [IntPtr]::Zero) { [void][MiniDeckIcon]::DestroyIcon($small) }",
  "}",
  "if ($null -eq $image) {",
  "  $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($source)",
  "  if ($null -eq $icon) { exit 4 }",
  "  $image = $icon.ToBitmap()",
  "}",
  "Save-Png $image $out",
  "exit 0",
].join("\n");

/**
 * Imagen (MINIDECK_ICON_IN; ICO si MINIDECK_ICON_KIND es 'ico') a PNG de
 * 128×128 (MINIDECK_ICON_OUT). La entrada es siempre una copia propia en iconos/.
 * Salidas: 0 bien, 3 no local, 5 imagen absurda (más de 4096 de lado); error, 1.
 */
export const CONVERT_IMAGE_SCRIPT = [
  ...PRELUDE,
  ...SAVE_PNG,
  "$in = $env:MINIDECK_ICON_IN",
  "$out = $env:MINIDECK_ICON_OUT",
  "$kind = $env:MINIDECK_ICON_KIND",
  "if (-not (Test-Local $in)) { exit 3 }",
  "Add-Type -AssemblyName System.Drawing",
  "if ($kind -eq 'ico') {",
  "  $image = (New-Object System.Drawing.Icon($in, 256, 256)).ToBitmap()",
  "} else {",
  "  $stream = [System.IO.File]::OpenRead($in)",
  "  $image = [System.Drawing.Image]::FromStream($stream, $false, $true)",
  "}",
  "if ($image.Width -gt 4096 -or $image.Height -gt 4096) { exit 5 }",
  "Save-Png $image $out",
  "exit 0",
].join("\n");

/** Carpeta de Steam del registro del usuario, solo si está en una unidad local. Escribe la ruta (UTF-8) o nada. */
export const STEAM_PATH_SCRIPT = [
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  ...PRELUDE,
  "$steam = $null",
  "$key = Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Valve\\Steam' -Name SteamPath -ErrorAction SilentlyContinue",
  "if ($key) { $steam = ([string]$key.SteamPath).Replace('/', '\\') }",
  "if (-not (Test-Local $steam)) { exit 0 }",
  "[Console]::Out.Write($steam)",
  "exit 0",
].join("\n");

const CONTROL_RE = /[\u0000-\u001f\u007f]/;
/** Letra de unidad + barra; ningún ":" más (flujo alterno de NTFS). */
const LOCAL_PATH_RE = /^[a-zA-Z]:[\\/][^:]*$/;

/** Ruta absoluta con letra de unidad, sin flujos alternos ni caracteres de control. */
function isLocalPath(path: string): boolean {
  return typeof path === "string" && path.length <= 1024 && !CONTROL_RE.test(path) && LOCAL_PATH_RE.test(path);
}

/** true si `path` puede ir a la extracción: un .exe o .lnk local. La unidad se vuelve a revisar en el script. */
export function isLocalIconTarget(path: string): boolean {
  return isLocalPath(path) && /\.(exe|lnk)$/i.test(path);
}

/** true si `path` puede ir a extractIconFile: un .ico, .exe o .dll local (nunca un .lnk). */
export function isLocalIconFile(path: string): boolean {
  return isLocalPath(path) && /\.(ico|exe|dll)$/i.test(path);
}

/** Índices que acepta SHDefExtractIconW de un IconFile (negativos: id de recurso). */
const MAX_ICON_INDEX = 999_999;

export interface WindowsIconDeps {
  /** Ruta completa de powershell.exe (System32). */
  powershell: string;
  /** Solo las pruebas lo cambian. */
  spawn?: SpawnIcon;
  timeoutMs?: number;
}

export function createWindowsImageTools(deps: WindowsIconDeps): ImageTools {
  const spawn = deps.spawn ?? defaultSpawn;
  const timeoutMs = deps.timeoutMs ?? ICON_TIMEOUT_MS;
  let running = false;

  /** Corre un script fijo. Rechaza con busy, timeout o extract_failed; si no, el código y la salida. */
  function run(script: string, env: Record<string, string>): Promise<{ code: number | null; stdout: string }> {
    if (running) return Promise.reject(new IconError("busy"));
    running = true;
    return new Promise((resolve, reject) => {
      let child: IconProcess;
      try {
        const encoded = Buffer.from(script, "utf16le").toString("base64");
        child = spawn(deps.powershell, [...BASE_ARGS, "-EncodedCommand", encoded], env);
      } catch {
        running = false;
        reject(new IconError("extract_failed"));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      child.stdout?.on("data", (chunk: Buffer) => {
        if (size >= MAX_STDOUT) return;
        size += chunk.length;
        chunks.push(chunk);
      });
      let settled = false;
      const finish = (done: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        running = false;
        done();
      };
      const timer = setTimeout(() => {
        child.kill();
        finish(() => reject(new IconError("timeout")));
      }, timeoutMs);
      timer.unref();
      child.once("error", () => finish(() => reject(new IconError("extract_failed"))));
      child.once("close", (code) =>
        finish(() => resolve({ code, stdout: Buffer.concat(chunks).toString("utf8").slice(0, MAX_STDOUT) })),
      );
    });
  }

  function check(code: number | null): void {
    if (code === 0) return;
    throw new IconError(code === 3 ? "bad_target" : "extract_failed");
  }

  return {
    async extractFileIcon(path, out) {
      if (!isLocalIconTarget(path) || !isLocalPath(out)) throw new IconError("bad_target");
      check((await run(EXTRACT_ICON_SCRIPT, { MINIDECK_ICON_IN: path, MINIDECK_ICON_OUT: out })).code);
    },
    async extractIconFile(path, index, out) {
      if (!isLocalIconFile(path) || !isLocalPath(out) || !Number.isInteger(index) || Math.abs(index) > MAX_ICON_INDEX) {
        throw new IconError("bad_target");
      }
      check((await run(EXTRACT_ICON_SCRIPT, { MINIDECK_ICON_IN: path, MINIDECK_ICON_OUT: out, MINIDECK_ICON_INDEX: String(index) })).code);
    },
    async convertImage(input, kind, out) {
      if ((kind !== "ico" && kind !== "other") || !isLocalPath(input) || !isLocalPath(out)) throw new IconError("bad_target");
      check((await run(CONVERT_IMAGE_SCRIPT, { MINIDECK_ICON_IN: input, MINIDECK_ICON_OUT: out, MINIDECK_ICON_KIND: kind })).code);
    },
    async steamDir() {
      const { code, stdout } = await run(STEAM_PATH_SCRIPT, {});
      const path = stdout.trim();
      return code === 0 && isLocalPath(path) ? path : null;
    },
  };
}

// MiniDeck: lanzador sin ventana para la tarea programada de npm run autostart:install.
//
// node.exe es un programa de consola: lanzado directo por la tarea abriría una
// ventana. Este lanzador se compila como programa de ventana (/target:winexe),
// así que no tiene consola propia, y arranca node con CreateNoWindow (consola
// oculta, sin ventana). Espera a que node termine y devuelve su código de
// salida: 0 = detenido en orden (no se reinicia); otro = caída (la tarea
// reintenta, ver RestartOnFailure en src/platform/windows-autostart.ts).
//
// C# 5: lo compila el csc.exe del .NET Framework 4.x que trae Windows.
// El .exe se genera en %LOCALAPPDATA%\MiniDeck\arranque y nunca entra al repo.
using System;
using System.Diagnostics;
using System.IO;

static class MiniDeckOculto
{
    // Códigos propios (no los usa node): argumentos mal, archivo que falta, no se pudo lanzar.
    const int BadArgs = 64;
    const int MissingFile = 66;
    const int CannotStart = 70;

    static int Main(string[] args)
    {
        // Exactamente: <ruta de node.exe> <ruta de src\index.ts>. Nada más.
        if (args.Length != 2) return BadArgs;
        string node = args[0];
        string script = args[1];
        if (!Path.IsPathRooted(node) || !Path.IsPathRooted(script)) return BadArgs;
        if (!File.Exists(node) || !File.Exists(script)) return MissingFile;
        // Una ruta de Windows no lleva comillas: si las trae, no se arma la línea de comandos.
        if (script.IndexOf('"') >= 0) return BadArgs;

        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = node;
        info.Arguments = "\"" + script + "\" --autostart";
        // server\ (la carpeta del programa), como npm start.
        info.WorkingDirectory = Path.GetDirectoryName(Path.GetDirectoryName(script));
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        try
        {
            using (Process process = Process.Start(info))
            {
                process.WaitForExit();
                return process.ExitCode;
            }
        }
        catch (Exception)
        {
            return CannotStart;
        }
    }
}

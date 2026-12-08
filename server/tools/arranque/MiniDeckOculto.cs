// MiniDeck: lanzador sin ventana para la tarea programada de npm run autostart:install.
//
// node.exe es un programa de consola: lanzado directo por la tarea abriría una
// ventana. Este lanzador se compila como programa de ventana (/target:winexe),
// así que no tiene consola propia, y arranca node con CreateNoWindow (consola
// oculta, sin ventana). Espera a que node termine:
//   - código 0 = detenido en orden (autostart:stop): sale con 0, sin relanzar;
//   - otro código = caída: relanza node a los 5 s, hasta 3 veces en 10 min.
//     Una caída más dentro de esa ventana: se rinde y sale con ese código.
// El reinicio es de aquí y no de la tarea: el RestartOnFailure de Task
// Scheduler no actúa cuando el programa ya arrancó y después sale con error.
// Cada reinicio deja una línea en logs\minideck.log (sin rutas ni secretos).
//
// C# 5: lo compila el csc.exe del .NET Framework 4.x que trae Windows.
// El .exe se genera en %LOCALAPPDATA%\MiniDeck\arranque y nunca entra al repo.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Threading;

static class MiniDeckOculto
{
    // Códigos propios (no los usa node): argumentos mal, archivo que falta, no se pudo lanzar.
    const int BadArgs = 64;
    const int MissingFile = 66;
    const int CannotStart = 70;

    // Reinicio ante caída: hasta MaxRestarts en RestartWindowMinutes, RestartDelayMs después de cada una.
    const int MaxRestarts = 3;
    const int RestartWindowMinutes = 10;
    const int RestartDelayMs = 5000;

    static readonly byte[] Bom = new byte[] { 0xEF, 0xBB, 0xBF };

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

        // server\ (la carpeta del programa), como npm start. En modo repo es también la carpeta de datos.
        string workDir = Path.GetDirectoryName(Path.GetDirectoryName(script));
        string logPath = Path.Combine(Path.Combine(workDir, "logs"), "minideck.log");

        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = node;
        info.Arguments = "\"" + script + "\" --autostart";
        info.WorkingDirectory = workDir;
        info.UseShellExecute = false;
        info.CreateNoWindow = true;

        // Reloj monótono: un cambio de hora no borra ni inventa reinicios.
        Stopwatch clock = Stopwatch.StartNew();
        List<TimeSpan> restarts = new List<TimeSpan>();
        while (true)
        {
            int? exit = Run(info);
            if (exit == null) return CannotStart;
            int code = exit.Value;
            if (!ShouldRestart(code, restarts, clock.Elapsed))
            {
                if (code != 0)
                {
                    Log(logPath, "Lanzador: node terminó con código " + Number(code) + " y ya se relanzó " +
                        Number(MaxRestarts) + " veces en " + Number(RestartWindowMinutes) + " min: no se relanza más.");
                }
                return code;
            }
            restarts.Add(clock.Elapsed);
            Log(logPath, "Lanzador: node terminó con código " + Number(code) + "; reinicio " + Number(restarts.Count) +
                " de " + Number(MaxRestarts) + " en " + Number(RestartDelayMs / 1000) + " s.");
            Thread.Sleep(RestartDelayMs);
        }
    }

    /// <summary>
    /// true si toca relanzar node. 0 nunca (detenido en orden). Otro código:
    /// solo si en los últimos RestartWindowMinutes hubo menos de MaxRestarts
    /// reinicios. Quita de la lista los reinicios que quedaron fuera de la ventana.
    /// </summary>
    static bool ShouldRestart(int exitCode, List<TimeSpan> restarts, TimeSpan now)
    {
        if (exitCode == 0) return false;
        TimeSpan window = TimeSpan.FromMinutes(RestartWindowMinutes);
        restarts.RemoveAll(delegate (TimeSpan at) { return now - at >= window; });
        return restarts.Count < MaxRestarts;
    }

    /// <summary>Lanza node y espera. Su código de salida, o null si no se pudo lanzar.</summary>
    static int? Run(ProcessStartInfo info)
    {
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
            return null;
        }
    }

    static string Number(int value)
    {
        return value.ToString(CultureInfo.InvariantCulture);
    }

    /// <summary>
    /// Una línea en el log de MiniDeck, con la misma fecha que el logger de node.
    /// Archivo nuevo o vacío: primero el BOM (UTF-8), como hace node. No rota:
    /// node lo hará en su próxima línea. Nunca lanza: sin log antes que sin MiniDeck.
    /// </summary>
    static void Log(string path, string text)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            string line = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture) + " " + text + "\n";
            byte[] bytes = new UTF8Encoding(false).GetBytes(line);
            using (FileStream stream = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
            {
                if (stream.Length == 0) stream.Write(Bom, 0, Bom.Length);
                stream.Write(bytes, 0, bytes.Length);
            }
        }
        catch (Exception)
        {
        }
    }
}

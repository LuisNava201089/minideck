// MiniDeck: la bandeja de Windows del instalador (docs/plan-instalador.md, I5;
// ADR-001, Reconciliación 2026-12, decisiones 2 a 7).
//
// Modos (argumentos exactos; cualquier otro = salida 64):
//   (sin argumentos)            bandeja: ícono con menú, lanza node y lo relanza ante caída.
//   --salir                     pide salir a la bandeja que corre y espera hasta 15 s.
//   --firewall instalar|quitar  corre las líneas de netsh del punto 4 del plan (elevado).
//   --firewall estado           0 si las dos reglas existen, 2 si falta alguna, 1 si no pudo leer.
//   --firewall plan instalar|quitar   solo imprime las líneas de netsh.
//   --red                       privada | publica | dominio | desconocida.
//   --autoprueba <carpeta> <escenario>   para installer/test/bandeja.test.mjs.
//
// Lo que se ejecuta (C9 del plan): node sale de <carpeta del exe>\runtime\node.exe,
// netsh y notepad de la carpeta System32 que da Windows, y el navegador solo
// con una URL de panel validada (ValidPanelUrl). Nada de args[] llega a lo que
// se ejecuta; a los argumentos de node solo llega la carpeta de --autoprueba
// (como <carpeta>\datos de --data-dir). Los únicos flags de node son --bandeja
// y --data-dir. No se lee ninguna variable de entorno.
//
// node en modo --bandeja: cerrar su stdin = detener en orden. Salida 0 =
// detenido (no se relanza); 4 = ya hay otro MiniDeck (no se relanza); otro
// código = caída: se relanza a los 5 s, hasta 3 veces en 10 min (política
// copiada de server/tools/arranque/MiniDeckOculto.cs, igual que su log).
//
// node entra en un Job con KILL_ON_JOB_CLOSE | SILENT_BREAKAWAY_OK: si la
// bandeja muere, node muere con ella; sus hijos (las apps que abre el deck)
// quedan fuera del Job y siguen vivos.
//
// C# 5: lo compila el csc.exe del .NET Framework 4.x que trae Windows
// (installer/bandeja/compilar.mjs). El .exe nunca entra al repo.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

public static class MiniDeck
{
    // ------------------------------------------------------------ constantes

    const int ExitOk = 0;
    const int ExitFailure = 1;
    const int ExitRulesMissing = 2;
    const int BadArgs = 64;
    const int Crashed = 70;

    // Códigos de node en modo --bandeja (ADR, decisión 6).
    const int NodeStopped = 0;
    const int NodeOtherRunning = 4;

    // Reinicio ante caída (copiado de MiniDeckOculto.cs).
    const int MaxRestarts = 3;
    const int RestartWindowMinutes = 10;
    const int RestartDelayMs = 5000;

    const int StopWaitMs = 10000;
    const int SessionEndWaitMs = 5000;
    const int ExitWaitMs = 15000;
    const int AfterKillWaitMs = 5000;
    const int NetshWaitMs = 30000;
    const int ScriptWaitMs = 30000;
    const int MaxUrlFileBytes = 65536;

    const string MutexName = "Local\\MiniDeck.Bandeja";
    const string ExitEventName = "Local\\MiniDeck.Salir";
    const string OpenEventName = "Local\\MiniDeck.AbrirPanel";
    const string TestSuffix = ".autoprueba";

    const string StateRunning = "funcionando";
    const string StateStopped = "detenido";
    const string StateRestarting = "reiniciando";
    const string StateOther = "otro-minideck";

    const string TextIncomplete = "MiniDeck está incompleto: reinstálalo";
    const string TextPanelNotReady = "El panel no está listo; mira el log";
    const string TextOtherRunning = "Otro MiniDeck ya está corriendo";
    const string TextGaveUp = "MiniDeck se cerró con errores varias veces; mira el log";
    const string TextNoLog = "Todavía no hay log";
    const string TextPublicNetwork =
        "Tu red está como Pública: el iPad no podrá conectar. Si es la red de tu casa, márcala como Privada en " +
        "Configuración → Red e Internet → (tu red) → Tipo de perfil de red.";

    const string RuleOld = "MiniDeck";
    const string RuleAllow = "MiniDeck iPad";
    const string RuleBlock = "MiniDeck bloqueo red publica";

    static readonly byte[] Bom = new byte[] { 0xEF, 0xBB, 0xBF };
    static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);

    /// <summary>Lo mismo que validPanelUrl de server/src/runtime-files.ts (\z: sin salto de línea al final; [0-9]: solo ASCII).</summary>
    static readonly Regex PanelUrlPattern = new Regex(
        "^http://127\\.0\\.0\\.1:([0-9]{1,5})/[A-Za-z0-9_-]{43}/\\z", RegexOptions.CultureInvariant);

    static readonly string[] ScenarioActions = new string[] {
        "nada", "pausa", "esperar-url", "esperar-funcionando", "esperar-reiniciando", "esperar-detenido",
        "abrir", "emparejar", "log", "detener", "iniciar", "reiniciar", "fin-sesion", "salir"
    };

    // ------------------------------------------------------------ rutas (fijas al arrancar)

    static string exeDir;
    static string nodeExe;
    static string appDir;
    static string scriptFile;
    static string iconFile;
    static string dataDir;
    static string logFile;
    static string urlFile;
    /// <summary>Carpeta de --autoprueba, o null en la bandeja de verdad.</summary>
    static string testRoot;
    static string reportFile;
    static List<string> scenario;

    // ------------------------------------------------------------ entrada

    [STAThread]
    public static int Main(string[] args)
    {
        try
        {
            if (args.Length == 0) return RunTray(null);
            if (args.Length == 1 && args[0] == "--salir") return SendExit("");
            if (args.Length == 1 && args[0] == "--red")
            {
                Console.Out.WriteLine(NetworkCategory());
                Console.Out.Flush();
                return ExitOk;
            }
            if (args.Length == 2 && args[0] == "--firewall")
            {
                InitPaths(null);
                if (args[1] == "instalar") return FirewallApply(true);
                if (args[1] == "quitar") return FirewallApply(false);
                if (args[1] == "estado") return FirewallStatus();
                return BadArgs;
            }
            if (args.Length == 3 && args[0] == "--firewall" && args[1] == "plan")
            {
                InitPaths(null);
                if (args[2] == "instalar") return FirewallPlan(true);
                if (args[2] == "quitar") return FirewallPlan(false);
                return BadArgs;
            }
            if (args.Length == 3 && args[0] == "--autoprueba")
            {
                if (!ValidTestFolder(args[1])) return BadArgs;
                if (args[2] == "cliente-salir") return SendExit(TestSuffix);
                scenario = ParseScenario(args[2]);
                if (scenario == null) return BadArgs;
                return RunTray(args[1]);
            }
            return BadArgs;
        }
        catch (Exception)
        {
            return Crashed;
        }
    }

    /// <summary>Carpeta de la instalación: la del propio exe.</summary>
    static string ExeFolder()
    {
        return Path.GetDirectoryName(Path.GetFullPath(Assembly.GetExecutingAssembly().Location));
    }

    /// <summary>Un programa de System32 (la carpeta que da Windows, no una variable de entorno).</summary>
    static string SystemFile(string fileName)
    {
        string system32 = Environment.GetFolderPath(Environment.SpecialFolder.System);
        return Path.Combine(system32, fileName);
    }

    static void InitPaths(string autotestFolder)
    {
        exeDir = ExeFolder();
        nodeExe = Path.Combine(Path.Combine(exeDir, "runtime"), "node.exe");
        appDir = Path.Combine(exeDir, "app");
        scriptFile = Path.Combine(Path.Combine(appDir, "src"), "index.ts");
        iconFile = Path.Combine(exeDir, "MiniDeck.ico");
        testRoot = autotestFolder;
        if (autotestFolder != null)
        {
            dataDir = Path.Combine(autotestFolder, "datos");
            reportFile = Path.Combine(autotestFolder, "autoprueba.txt");
        }
        else
        {
            string roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            dataDir = roaming.Length == 0 ? null : Path.Combine(roaming, "MiniDeck");
        }
        if (dataDir != null)
        {
            logFile = Path.Combine(Path.Combine(dataDir, "logs"), "minideck.log");
            urlFile = Path.Combine(dataDir, "panel-url.local.json");
        }
    }

    /// <summary>Una carpeta absoluta de unidad que existe y sin comillas (va entre comillas a node).</summary>
    static bool ValidTestFolder(string candidate)
    {
        if (candidate.Length < 3 || candidate.Length > 200) return false;
        if (!char.IsLetter(candidate[0]) || candidate[1] != ':' || candidate[2] != '\\') return false;
        if (candidate.IndexOf('"') >= 0) return false;
        return Directory.Exists(candidate);
    }

    static List<string> ParseScenario(string text)
    {
        string[] parts = text.Split(',');
        if (parts.Length > 50) return null;
        List<string> actions = new List<string>();
        foreach (string part in parts)
        {
            if (Array.IndexOf(ScenarioActions, part) < 0) return null;
            actions.Add(part);
        }
        return actions;
    }

    static string Number(int value)
    {
        return value.ToString(CultureInfo.InvariantCulture);
    }

    // ------------------------------------------------------------ --salir

    /// <summary>
    /// Pide salir a la bandeja (evento Salir) y espera hasta 15 s a poder tomar
    /// su mutex. 0 si no había bandeja o ya salió; 1 si sigue viva.
    /// </summary>
    static int SendExit(string suffix)
    {
        Mutex mutex;
        if (!Mutex.TryOpenExisting(MutexName + suffix, out mutex)) return ExitOk;
        using (mutex)
        {
            EventWaitHandle exitEvent;
            if (EventWaitHandle.TryOpenExisting(ExitEventName + suffix, out exitEvent))
            {
                using (exitEvent) exitEvent.Set();
            }
            bool taken;
            try
            {
                taken = mutex.WaitOne(ExitWaitMs);
            }
            catch (AbandonedMutexException)
            {
                taken = true;
            }
            if (!taken) return ExitFailure;
            mutex.ReleaseMutex();
            return ExitOk;
        }
    }

    // ------------------------------------------------------------ bandeja

    static Control ui;
    static NotifyIcon trayIcon;
    static ToolStripMenuItem stopStartItem;
    static volatile string currentState;
    static int exitRequested;

    static int RunTray(string autotestFolder)
    {
        InitPaths(autotestFolder);
        string suffix = autotestFolder == null ? "" : TestSuffix;
        // Los eventos antes que el mutex: quien ve el mutex ya encuentra los eventos.
        using (EventWaitHandle exitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ExitEventName + suffix))
        using (EventWaitHandle openEvent = new EventWaitHandle(false, EventResetMode.AutoReset, OpenEventName + suffix))
        {
            bool created;
            using (Mutex mutex = new Mutex(true, MutexName + suffix, out created))
            {
                if (!created)
                {
                    // Ya hay una bandeja: que ella abra el panel.
                    openEvent.Set();
                    return ExitOk;
                }
                try
                {
                    RunMessageLoop(exitEvent, openEvent);
                }
                finally
                {
                    mutex.ReleaseMutex();
                }
                return ExitOk;
            }
        }
    }

    static void RunMessageLoop(EventWaitHandle exitEvent, EventWaitHandle openEvent)
    {
        Application.EnableVisualStyles();
        ui = new Control();
        GC.KeepAlive(ui.Handle);
        if (testRoot == null) CreateTrayIcon();

        StartBackground(WorkerLoop);
        StartBackground(delegate () { WatchEvents(exitEvent, openEvent); });
        Enqueue(new Command(CmdStart, 0, 0, 0, null));
        if (testRoot != null) StartBackground(RunScenario);
        else StartBackground(WarnIfPublicNetwork);

        SystemEvents.SessionEnding += OnSessionEnding;
        try
        {
            Application.Run();
        }
        finally
        {
            SystemEvents.SessionEnding -= OnSessionEnding;
        }
    }

    static void StartBackground(ThreadStart body)
    {
        Thread thread = new Thread(body);
        thread.IsBackground = true;
        thread.Start();
    }

    /// <summary>Corre en el hilo de la interfaz (asíncrono). Nunca lanza.</summary>
    static void PostUi(MethodInvoker action)
    {
        try
        {
            ui.BeginInvoke(action);
        }
        catch (Exception)
        {
            // La bandeja ya está saliendo.
        }
    }

    /// <summary>Corre en el hilo de la interfaz y espera. Nunca lanza.</summary>
    static void InvokeUi(MethodInvoker action)
    {
        try
        {
            ui.Invoke(action);
        }
        catch (Exception)
        {
        }
    }

    static void CreateTrayIcon()
    {
        trayIcon = new NotifyIcon();
        trayIcon.Icon = LoadIcon();
        trayIcon.Text = "MiniDeck";
        ContextMenuStrip menu = new ContextMenuStrip();
        AddItem(menu, "Abrir panel", delegate { OpenPanel(false); });
        AddItem(menu, "Emparejar iPad", delegate { OpenPanel(true); });
        menu.Items.Add(new ToolStripSeparator());
        AddItem(menu, "Reiniciar", delegate { Enqueue(new Command(CmdRestart, 0, 0, 0, null)); });
        stopStartItem = AddItem(menu, "Detener", delegate { StopOrStart(); });
        AddItem(menu, "Ver log", delegate { ShowLog(); });
        menu.Items.Add(new ToolStripSeparator());
        AddItem(menu, "Salir", delegate { RequestExit(); });
        trayIcon.ContextMenuStrip = menu;
        trayIcon.DoubleClick += delegate { OpenPanel(false); };
        trayIcon.Visible = true;
    }

    static ToolStripMenuItem AddItem(ContextMenuStrip menu, string text, EventHandler onClick)
    {
        ToolStripMenuItem item = new ToolStripMenuItem(text);
        item.Click += onClick;
        menu.Items.Add(item);
        return item;
    }

    static Icon LoadIcon()
    {
        try
        {
            if (File.Exists(iconFile)) return new Icon(iconFile, SystemInformation.SmallIconSize);
        }
        catch (Exception)
        {
        }
        return SystemIcons.Application;
    }

    static bool IsRunningState(string state)
    {
        return state == StateRunning || state == StateRestarting;
    }

    static void StopOrStart()
    {
        if (IsRunningState(currentState)) Enqueue(new Command(CmdStop, 0, 0, StopWaitMs, null));
        else Enqueue(new Command(CmdStart, 0, 0, 0, null));
    }

    static string TooltipFor(string state)
    {
        if (state == StateRunning) return "MiniDeck: funcionando";
        if (state == StateRestarting) return "MiniDeck: reiniciando";
        if (state == StateOther) return "MiniDeck: otro MiniDeck corriendo";
        return "MiniDeck: detenido";
    }

    /// <summary>Solo desde el hilo de trabajo.</summary>
    static void SetState(string state)
    {
        if (state == currentState) return;
        currentState = state;
        Report("estado " + state);
        if (trayIcon == null) return;
        PostUi(delegate
        {
            trayIcon.Text = TooltipFor(state);
            stopStartItem.Text = IsRunningState(state) ? "Detener" : "Iniciar";
        });
    }

    static void Balloon(string text)
    {
        Report("globo " + text);
        if (trayIcon == null) return;
        PostUi(delegate { trayIcon.ShowBalloonTip(10000, "MiniDeck", text, ToolTipIcon.Info); });
    }

    /// <summary>Salir: una sola vez, venga del menú, del evento o del escenario.</summary>
    static void RequestExit()
    {
        if (Interlocked.Exchange(ref exitRequested, 1) == 1) return;
        Enqueue(new Command(CmdExit, 0, 0, StopWaitMs, null));
    }

    static void WatchEvents(EventWaitHandle exitEvent, EventWaitHandle openEvent)
    {
        WaitHandle[] handles = new WaitHandle[] { exitEvent, openEvent };
        while (true)
        {
            int which;
            try
            {
                which = WaitHandle.WaitAny(handles);
            }
            catch (Exception)
            {
                return;
            }
            if (which == 0)
            {
                RequestExit();
                return;
            }
            PostUi(delegate { OpenPanel(false); });
        }
    }

    static void OnSessionEnding(object sender, SessionEndingEventArgs e)
    {
        StopForSessionEnd();
    }

    /// <summary>Fin de sesión: Detener con espera máxima de 5 s.</summary>
    static void StopForSessionEnd()
    {
        using (ManualResetEvent done = new ManualResetEvent(false))
        {
            Enqueue(new Command(CmdStop, 0, 0, SessionEndWaitMs, done));
            done.WaitOne(SessionEndWaitMs + AfterKillWaitMs + 1000);
        }
    }

    static void WarnIfPublicNetwork()
    {
        if (NetworkCategory() == "publica") Balloon(TextPublicNetwork);
    }

    // ------------------------------------------------------------ Abrir panel y Ver log (hilo de la interfaz)

    static void OpenPanel(bool pair)
    {
        string panelUrl = ValidPanelUrl(ReadUrlField());
        if (panelUrl == null)
        {
            Report("rechazada");
            Balloon(TextPanelNotReady);
            return;
        }
        if (pair) panelUrl = panelUrl + "#emparejar";
        if (testRoot != null)
        {
            Report("abrir " + panelUrl);
            return;
        }
        OpenWithShell(panelUrl);
    }

    /// <summary>`candidate` si es exactamente una URL de panel; si no, null.</summary>
    static string ValidPanelUrl(string candidate)
    {
        if (candidate == null) return null;
        Match match = PanelUrlPattern.Match(candidate);
        if (!match.Success) return null;
        int port;
        if (!int.TryParse(match.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture, out port)) return null;
        return port >= 1 && port <= 65535 ? candidate : null;
    }

    /// <summary>El campo "url" de panel-url.local.json (JSON estricto, UTF-8 sin BOM, hasta 64 KB), o null.</summary>
    static string ReadUrlField()
    {
        if (urlFile == null) return null;
        try
        {
            FileInfo info = new FileInfo(urlFile);
            if (!info.Exists || info.Length > MaxUrlFileBytes) return null;
            byte[] bytes = File.ReadAllBytes(urlFile);
            if (bytes.Length > MaxUrlFileBytes) return null;
            string text = new UTF8Encoding(false, true).GetString(bytes);
            return StrictJson.UrlField(text);
        }
        catch (Exception)
        {
            return null;
        }
    }

    static void OpenWithShell(string shellTarget)
    {
        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = shellTarget;
        info.UseShellExecute = true;
        try
        {
            using (Process.Start(info))
            {
            }
        }
        catch (Exception)
        {
            Balloon("No se pudo abrir el navegador");
        }
    }

    static void ShowLog()
    {
        if (logFile == null || !File.Exists(logFile))
        {
            Balloon(TextNoLog);
            return;
        }
        if (testRoot != null)
        {
            Report("log");
            return;
        }
        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = SystemFile("notepad.exe");
        info.Arguments = "\"" + logFile + "\"";
        info.UseShellExecute = false;
        try
        {
            using (Process.Start(info))
            {
            }
        }
        catch (Exception)
        {
            Balloon("No se pudo abrir el Bloc de notas");
        }
    }

    // ------------------------------------------------------------ hilo de trabajo: node

    const int CmdStart = 1;
    const int CmdStop = 2;
    const int CmdRestart = 3;
    const int CmdNodeExited = 4;
    const int CmdRelaunch = 5;
    const int CmdExit = 6;

    sealed class Command
    {
        public readonly int Kind;
        public readonly int Generation;
        public readonly int ExitCode;
        public readonly int WaitMs;
        public readonly ManualResetEvent Done;

        public Command(int kind, int generation, int exitCode, int waitMs, ManualResetEvent done)
        {
            Kind = kind;
            Generation = generation;
            ExitCode = exitCode;
            WaitMs = waitMs;
            Done = done;
        }
    }

    static readonly Queue<Command> queue = new Queue<Command>();
    static readonly object queueLock = new object();

    // Solo los toca el hilo de trabajo.
    static Process nodeProcess;
    static bool nodeInJob;
    static int generation;
    static IntPtr job = IntPtr.Zero;
    static readonly List<TimeSpan> restarts = new List<TimeSpan>();
    static readonly Stopwatch clock = Stopwatch.StartNew();
    static System.Threading.Timer relaunchTimer;

    static void Enqueue(Command command)
    {
        lock (queueLock)
        {
            queue.Enqueue(command);
            Monitor.Pulse(queueLock);
        }
    }

    /// <summary>Una orden a la vez: nunca dos node, nunca Detener y Lanzar cruzados.</summary>
    static void WorkerLoop()
    {
        while (true)
        {
            Command command;
            lock (queueLock)
            {
                while (queue.Count == 0) Monitor.Wait(queueLock);
                command = queue.Dequeue();
            }
            bool finished = false;
            try
            {
                finished = Handle(command);
            }
            catch (Exception)
            {
                Log("Bandeja: error interno al manejar una orden.");
            }
            if (command.Done != null) command.Done.Set();
            if (finished) return;
        }
    }

    /// <summary>true cuando la bandeja termina (Salir).</summary>
    static bool Handle(Command command)
    {
        switch (command.Kind)
        {
            case CmdStart:
                if (nodeProcess != null) return false;
                restarts.Clear();
                Launch();
                return false;
            case CmdStop:
                StopNode(command.WaitMs);
                return false;
            case CmdRestart:
                StopNode(StopWaitMs);
                restarts.Clear();
                Launch();
                return false;
            case CmdNodeExited:
                if (command.Generation != generation || nodeProcess == null) return false;
                OnNodeExit(command.ExitCode);
                return false;
            case CmdRelaunch:
                if (command.Generation != generation || nodeProcess != null) return false;
                Launch();
                return false;
            case CmdExit:
                StopNode(command.WaitMs);
                PostUi(delegate
                {
                    if (trayIcon != null)
                    {
                        trayIcon.Visible = false;
                        trayIcon.Dispose();
                    }
                    Application.ExitThread();
                });
                return true;
        }
        return false;
    }

    static void Launch()
    {
        generation++;
        // Salir ya pedido (llegó durante un Reiniciar o un reinicio pendiente): no se lanza otro node.
        if (Thread.VolatileRead(ref exitRequested) != 0) return;
        if (dataDir == null || !File.Exists(nodeExe) || !File.Exists(scriptFile))
        {
            SetState(StateStopped);
            Balloon(TextIncomplete);
            return;
        }
        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = nodeExe;
        info.Arguments = "\"" + scriptFile + "\" --bandeja --data-dir \"" + dataDir + "\"";
        info.WorkingDirectory = appDir;
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardInput = true;
        Process started;
        try
        {
            started = Process.Start(info);
        }
        catch (Exception)
        {
            started = null;
        }
        if (started == null)
        {
            Log("Bandeja: no se pudo lanzar node.");
            SetState(StateStopped);
            Balloon(TextIncomplete);
            return;
        }
        nodeInJob = AssignToJob(started);
        nodeProcess = started;
        int launched = generation;
        StartBackground(delegate () { WatchNode(started, launched); });
        SetState(StateRunning);
    }

    static void WatchNode(Process watched, int launched)
    {
        int code;
        try
        {
            watched.WaitForExit();
            code = watched.ExitCode;
        }
        catch (Exception)
        {
            code = -1;
        }
        Enqueue(new Command(CmdNodeExited, launched, code, 0, null));
    }

    /// <summary>node salió solo (no lo detuvo la bandeja).</summary>
    static void OnNodeExit(int code)
    {
        nodeProcess.Dispose();
        nodeProcess = null;
        if (code == NodeStopped)
        {
            SetState(StateStopped);
            return;
        }
        if (code == NodeOtherRunning)
        {
            SetState(StateOther);
            Balloon(TextOtherRunning);
            return;
        }
        if (!ShouldRestart(code, restarts, clock.Elapsed))
        {
            Log("Bandeja: node terminó con código " + Number(code) + " y ya se relanzó " +
                Number(MaxRestarts) + " veces en " + Number(RestartWindowMinutes) + " min: no se relanza más.");
            SetState(StateStopped);
            Balloon(TextGaveUp);
            return;
        }
        restarts.Add(clock.Elapsed);
        Log("Bandeja: node terminó con código " + Number(code) + "; reinicio " + Number(restarts.Count) +
            " de " + Number(MaxRestarts) + " en " + Number(RestartDelayMs / 1000) + " s.");
        SetState(StateRestarting);
        if (relaunchTimer != null) relaunchTimer.Dispose();
        relaunchTimer = new System.Threading.Timer(OnRelaunchTimer, generation, RestartDelayMs, Timeout.Infinite);
    }

    static void OnRelaunchTimer(object launched)
    {
        Enqueue(new Command(CmdRelaunch, (int)launched, 0, 0, null));
    }

    /// <summary>
    /// true si toca relanzar node. 0 nunca (detenido en orden). Otro código:
    /// solo si en los últimos RestartWindowMinutes hubo menos de MaxRestarts
    /// reinicios. Quita de la lista los reinicios que quedaron fuera de la ventana.
    /// </summary>
    static bool ShouldRestart(int exitCode, List<TimeSpan> restartList, TimeSpan now)
    {
        if (exitCode == 0) return false;
        TimeSpan window = TimeSpan.FromMinutes(RestartWindowMinutes);
        restartList.RemoveAll(delegate (TimeSpan at) { return now - at >= window; });
        return restartList.Count < MaxRestarts;
    }

    /// <summary>
    /// Cierra stdin de node y espera hasta `waitMs`; si sigue vivo, lo termina
    /// con su Job (o con Kill de ese proceso). Cancela un reinicio pendiente.
    /// </summary>
    static void StopNode(int waitMs)
    {
        generation++;
        if (nodeProcess == null)
        {
            if (currentState == StateRestarting) SetState(StateStopped);
            return;
        }
        Process stopping = nodeProcess;
        nodeProcess = null;
        try
        {
            stopping.StandardInput.Close();
        }
        catch (Exception)
        {
            // node ya cerró su lado.
        }
        bool exited;
        try
        {
            exited = stopping.WaitForExit(waitMs);
        }
        catch (Exception)
        {
            exited = true;
        }
        if (!exited)
        {
            string how;
            if (nodeInJob && TerminateJobObject(job, 1))
            {
                how = "con su Job";
            }
            else
            {
                how = "con Kill";
                try
                {
                    stopping.Kill();
                }
                catch (Exception)
                {
                }
            }
            Log("Bandeja: node no se detuvo en " + Number(waitMs / 1000) + " s; se terminó " + how + ".");
            try
            {
                stopping.WaitForExit(AfterKillWaitMs);
            }
            catch (Exception)
            {
            }
        }
        stopping.Dispose();
        SetState(StateStopped);
    }

    // ------------------------------------------------------------ Job Object

    const int JobObjectExtendedLimitInformation = 9;
    const uint JobObjectLimitSilentBreakawayOk = 0x00001000;
    const uint JobObjectLimitKillOnJobClose = 0x00002000;

    [StructLayout(LayoutKind.Sequential)]
    public struct JobObjectBasicLimitInformation
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct IoCounters
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JobObjectExtendedLimitInformationData
    {
        public JobObjectBasicLimitInformation BasicLimitInformation;
        public IoCounters IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr jobHandle, int infoClass,
        ref JobObjectExtendedLimitInformationData info, int length);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr jobHandle, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateJobObject(IntPtr jobHandle, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);

    /// <summary>
    /// Mete a node en el Job de la bandeja (lo crea la primera vez). Si no se
    /// puede, una línea en el log y node sigue igual: muere al cerrarse su stdin.
    /// </summary>
    static bool AssignToJob(Process started)
    {
        if (job == IntPtr.Zero)
        {
            IntPtr created = CreateJobObject(IntPtr.Zero, null);
            if (created == IntPtr.Zero)
            {
                Log("Bandeja: no se pudo crear el Job (error " + Number(Marshal.GetLastWin32Error()) + "); node sigue sin él.");
                return false;
            }
            JobObjectExtendedLimitInformationData limits = new JobObjectExtendedLimitInformationData();
            limits.BasicLimitInformation.LimitFlags = JobObjectLimitKillOnJobClose | JobObjectLimitSilentBreakawayOk;
            if (!SetInformationJobObject(created, JobObjectExtendedLimitInformation, ref limits,
                Marshal.SizeOf(typeof(JobObjectExtendedLimitInformationData))))
            {
                Log("Bandeja: no se pudo configurar el Job (error " + Number(Marshal.GetLastWin32Error()) + "); node sigue sin él.");
                CloseHandle(created);
                return false;
            }
            job = created;
        }
        try
        {
            if (AssignProcessToJobObject(job, started.Handle)) return true;
            Log("Bandeja: no se pudo meter node en el Job (error " + Number(Marshal.GetLastWin32Error()) + "); node sigue sin él.");
        }
        catch (Exception)
        {
            Log("Bandeja: no se pudo meter node en el Job; node sigue sin él.");
        }
        return false;
    }

    // ------------------------------------------------------------ log y autoprueba

    static readonly object logLock = new object();
    static readonly object reportLock = new object();

    /// <summary>
    /// Una línea en el log de MiniDeck, con la misma fecha que el logger de node.
    /// Archivo nuevo o vacío: primero el BOM (UTF-8), como hace node. No rota:
    /// node lo hará en su próxima línea. Nunca lanza. Sin rutas ni la URL del panel.
    /// </summary>
    static void Log(string text)
    {
        if (logFile == null) return;
        lock (logLock)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(logFile));
                string entry = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture) + " " + text + "\n";
                byte[] bytes = Utf8NoBom.GetBytes(entry);
                using (FileStream stream = new FileStream(logFile, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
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

    /// <summary>--autoprueba: lo que la bandeja habría hecho, una línea en autoprueba.txt.</summary>
    static void Report(string entry)
    {
        if (reportFile == null) return;
        lock (reportLock)
        {
            try
            {
                File.AppendAllText(reportFile, entry + "\n", Utf8NoBom);
            }
            catch (Exception)
            {
            }
        }
    }

    /// <summary>--autoprueba: hace las acciones del escenario en orden.</summary>
    static void RunScenario()
    {
        foreach (string action in scenario)
        {
            if (action == "nada") continue;
            if (action == "pausa") Thread.Sleep(1000);
            else if (action == "esperar-url") WaitFor(action, delegate { return File.Exists(urlFile); });
            else if (action == "esperar-funcionando") WaitFor(action, delegate { return currentState == StateRunning; });
            else if (action == "esperar-reiniciando") WaitFor(action, delegate { return currentState == StateRestarting; });
            else if (action == "esperar-detenido") WaitFor(action, delegate { return currentState == StateStopped; });
            else if (action == "abrir") InvokeUi(delegate { OpenPanel(false); });
            else if (action == "emparejar") InvokeUi(delegate { OpenPanel(true); });
            else if (action == "log") InvokeUi(delegate { ShowLog(); });
            else if (action == "detener") EnqueueAndWait(CmdStop, StopWaitMs);
            else if (action == "iniciar") EnqueueAndWait(CmdStart, 0);
            else if (action == "reiniciar") EnqueueAndWait(CmdRestart, 0);
            else if (action == "fin-sesion") StopForSessionEnd();
            else if (action == "salir") RequestExit();
        }
    }

    delegate bool Condition();

    static void WaitFor(string action, Condition condition)
    {
        Stopwatch waited = Stopwatch.StartNew();
        while (!condition())
        {
            if (waited.ElapsedMilliseconds > ScriptWaitMs)
            {
                Report("agotado " + action);
                return;
            }
            Thread.Sleep(100);
        }
    }

    static void EnqueueAndWait(int kind, int waitMs)
    {
        using (ManualResetEvent done = new ManualResetEvent(false))
        {
            Enqueue(new Command(kind, 0, 0, waitMs, done));
            done.WaitOne(ScriptWaitMs);
        }
    }

    // ------------------------------------------------------------ --firewall

    /// <summary>Las líneas de netsh del punto 4 del plan, sin "netsh " delante.</summary>
    static List<string> FirewallLines(bool install, string program)
    {
        List<string> lines = new List<string>();
        if (install) lines.Add("advfirewall firewall delete rule name=\"" + RuleOld + "\"");
        lines.Add("advfirewall firewall delete rule name=\"" + RuleAllow + "\"");
        lines.Add("advfirewall firewall delete rule name=\"" + RuleBlock + "\"");
        if (install)
        {
            lines.Add("advfirewall firewall add rule name=\"" + RuleAllow + "\" dir=in action=allow program=\"" + program +
                "\" protocol=TCP localport=47800 remoteip=localsubnet profile=private enable=yes");
            lines.Add("advfirewall firewall add rule name=\"" + RuleBlock + "\" dir=in action=block program=\"" + program +
                "\" profile=public,domain enable=yes");
        }
        return lines;
    }

    static int FirewallPlan(bool install)
    {
        if (!File.Exists(nodeExe) || nodeExe.IndexOf('"') >= 0)
        {
            Console.Error.WriteLine("No está runtime\\node.exe junto a MiniDeck.exe.");
            return ExitFailure;
        }
        foreach (string line in FirewallLines(install, nodeExe)) Console.Out.WriteLine("netsh " + line);
        Console.Out.Flush();
        return ExitOk;
    }

    static bool IsElevated()
    {
        try
        {
            using (WindowsIdentity identity = WindowsIdentity.GetCurrent())
            {
                return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
            }
        }
        catch (Exception)
        {
            return false;
        }
    }

    /// <summary>null si MiniDeck.exe está instalado en %LOCALAPPDATA%\Programs\MiniDeck con su node; si no, por qué no.</summary>
    static string InstallProblem()
    {
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (local.Length == 0) return "No se encontró la carpeta LocalAppData.";
        string expected = Path.GetFullPath(Path.Combine(Path.Combine(local, "Programs"), "MiniDeck")).TrimEnd('\\');
        string actual = Path.GetFullPath(exeDir).TrimEnd('\\');
        bool inside = string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase) ||
            actual.StartsWith(expected + "\\", StringComparison.OrdinalIgnoreCase);
        if (!inside) return "MiniDeck.exe no está instalado en LocalAppData\\Programs\\MiniDeck: no se toca el firewall.";
        if (!File.Exists(nodeExe) || nodeExe.IndexOf('"') >= 0) return "No está runtime\\node.exe junto a MiniDeck.exe.";
        return null;
    }

    static int FirewallApply(bool install)
    {
        if (!IsElevated())
        {
            Console.Error.WriteLine("--firewall instalar y quitar necesitan permisos de administrador.");
            return ExitFailure;
        }
        string problem = InstallProblem();
        if (problem != null)
        {
            Console.Error.WriteLine(problem);
            return ExitFailure;
        }
        foreach (string line in FirewallLines(install, nodeExe))
        {
            Console.Out.WriteLine("netsh " + line);
            Console.Out.Flush();
            int code = RunNetsh(line);
            // Un delete que no encuentra la regla no es error; un add que falla, sí.
            if (line.StartsWith("advfirewall firewall add ", StringComparison.Ordinal) && code != 0)
            {
                Console.Error.WriteLine("netsh no pudo crear una regla (código " + Number(code) + ").");
                return ExitFailure;
            }
        }
        return ExitOk;
    }

    static int FirewallStatus()
    {
        string problem = InstallProblem();
        if (problem != null)
        {
            Console.Error.WriteLine(problem);
            return ExitFailure;
        }
        int allow = RunNetsh("advfirewall firewall show rule name=\"" + RuleAllow + "\"");
        int block = RunNetsh("advfirewall firewall show rule name=\"" + RuleBlock + "\"");
        if (allow == 0 && block == 0) return ExitOk;
        if (allow < 0 || block < 0) return ExitFailure;
        // netsh sale con 1 tanto si la regla no existe como si no pudo leer: se mira si lee el firewall.
        return RunNetsh("advfirewall show currentprofile state") == 0 ? ExitRulesMissing : ExitFailure;
    }

    /// <summary>netsh.exe de System32 con una línea fija. Su código, o -1 si no corrió o no terminó.</summary>
    static int RunNetsh(string line)
    {
        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = SystemFile("netsh.exe");
        info.Arguments = line;
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardOutput = true;
        try
        {
            using (Process netsh = Process.Start(info))
            {
                netsh.StandardOutput.ReadToEnd();
                if (!netsh.WaitForExit(NetshWaitMs))
                {
                    netsh.Kill();
                    return -1;
                }
                return netsh.ExitCode;
            }
        }
        catch (Exception)
        {
            return -1;
        }
    }

    // ------------------------------------------------------------ --red (Network List Manager)

    [ComImport, Guid("DCB00000-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    interface INetworkListManager
    {
        [return: MarshalAs(UnmanagedType.Interface)]
        IEnumNetworks GetNetworks(int flags);
    }

    [ComImport, Guid("DCB00003-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    interface IEnumNetworks
    {
        [return: MarshalAs(UnmanagedType.IUnknown)]
        object NewEnum();

        [PreserveSig]
        int Next(int count, [MarshalAs(UnmanagedType.Interface)] out INetwork network, ref int fetched);
    }

    // Solo se llama GetCategory (puesto 12 de la tabla); los anteriores ocupan su lugar.
    [ComImport, Guid("DCB00002-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    interface INetwork
    {
        void GetName();
        void SetName();
        void GetDescription();
        void SetDescription();
        void GetNetworkId();
        void GetDomainType();
        void GetNetworkConnections();
        void GetTimeCreatedAndConnected();
        void IsConnectedToInternet();
        void IsConnected();
        void GetConnectivity();
        int GetCategory();
    }

    const int NlmEnumNetworkConnected = 1;
    const int NlmCategoryPublic = 0;
    const int NlmCategoryPrivate = 1;
    const int NlmCategoryDomain = 2;

    /// <summary>La categoría de las redes conectadas; con varias, la peor (publica > dominio > privada).</summary>
    static string NetworkCategory()
    {
        int worst = 0;
        object manager = null;
        IEnumNetworks networks = null;
        try
        {
            Type type = Type.GetTypeFromCLSID(new Guid("DCB00C01-570F-4A9B-8D69-199FDBA5723B"));
            manager = Activator.CreateInstance(type);
            networks = ((INetworkListManager)manager).GetNetworks(NlmEnumNetworkConnected);
            for (int guard = 0; guard < 64; guard++)
            {
                INetwork network;
                int fetched = 0;
                if (networks.Next(1, out network, ref fetched) != 0 || fetched != 1 || network == null) break;
                try
                {
                    int category = network.GetCategory();
                    int rank = category == NlmCategoryPublic ? 3 : category == NlmCategoryDomain ? 2 : category == NlmCategoryPrivate ? 1 : 0;
                    if (rank > worst) worst = rank;
                }
                finally
                {
                    Marshal.ReleaseComObject(network);
                }
            }
        }
        catch (Exception)
        {
            return "desconocida";
        }
        finally
        {
            if (networks != null) Marshal.ReleaseComObject(networks);
            if (manager != null) Marshal.ReleaseComObject(manager);
        }
        if (worst == 3) return "publica";
        if (worst == 2) return "dominio";
        if (worst == 1) return "privada";
        return "desconocida";
    }

    // ------------------------------------------------------------ JSON estricto (solo para panel-url.local.json)

    /// <summary>
    /// Lee el campo "url" de un objeto JSON con las reglas de JSON.parse: el
    /// documento entero tiene que ser JSON válido y la raíz un objeto. Con la
    /// clave repetida gana la última. Un "url" que no es texto da null.
    /// </summary>
    sealed class StrictJson
    {
        const int MaxDepth = 64;
        readonly string text;
        int pos;

        StrictJson(string source)
        {
            text = source;
            pos = 0;
        }

        public static string UrlField(string source)
        {
            try
            {
                StrictJson reader = new StrictJson(source);
                string found = reader.ReadRootObject();
                reader.SkipSpace();
                return reader.pos == reader.text.Length ? found : null;
            }
            catch (FormatException)
            {
                return null;
            }
        }

        string ReadRootObject()
        {
            SkipSpace();
            Expect('{');
            SkipSpace();
            string found = null;
            if (TryTake('}')) return null;
            while (true)
            {
                SkipSpace();
                string key = ReadString();
                SkipSpace();
                Expect(':');
                SkipSpace();
                if (key == "url")
                {
                    if (Peek() == '"') found = ReadString();
                    else
                    {
                        SkipValue(1);
                        found = null;
                    }
                }
                else SkipValue(1);
                SkipSpace();
                if (TryTake(',')) continue;
                Expect('}');
                return found;
            }
        }

        char Peek()
        {
            if (pos >= text.Length) throw new FormatException();
            return text[pos];
        }

        bool TryTake(char wanted)
        {
            if (pos < text.Length && text[pos] == wanted)
            {
                pos++;
                return true;
            }
            return false;
        }

        void Expect(char wanted)
        {
            if (!TryTake(wanted)) throw new FormatException();
        }

        void SkipSpace()
        {
            while (pos < text.Length && (text[pos] == ' ' || text[pos] == '\t' || text[pos] == '\n' || text[pos] == '\r')) pos++;
        }

        string ReadString()
        {
            Expect('"');
            StringBuilder value = new StringBuilder();
            while (true)
            {
                char c = Peek();
                pos++;
                if (c == '"') return value.ToString();
                if (c < 0x20) throw new FormatException();
                if (c != '\\')
                {
                    value.Append(c);
                    continue;
                }
                char escape = Peek();
                pos++;
                switch (escape)
                {
                    case '"': value.Append('"'); break;
                    case '\\': value.Append('\\'); break;
                    case '/': value.Append('/'); break;
                    case 'b': value.Append('\b'); break;
                    case 'f': value.Append('\f'); break;
                    case 'n': value.Append('\n'); break;
                    case 'r': value.Append('\r'); break;
                    case 't': value.Append('\t'); break;
                    case 'u':
                        if (pos + 4 > text.Length) throw new FormatException();
                        int code;
                        if (!int.TryParse(text.Substring(pos, 4), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out code))
                            throw new FormatException();
                        pos += 4;
                        value.Append((char)code);
                        break;
                    default:
                        throw new FormatException();
                }
            }
        }

        void SkipValue(int depth)
        {
            if (depth > MaxDepth) throw new FormatException();
            char c = Peek();
            if (c == '"')
            {
                ReadString();
                return;
            }
            if (c == '{' || c == '[')
            {
                char close = c == '{' ? '}' : ']';
                pos++;
                SkipSpace();
                if (TryTake(close)) return;
                while (true)
                {
                    SkipSpace();
                    if (c == '{')
                    {
                        ReadString();
                        SkipSpace();
                        Expect(':');
                        SkipSpace();
                    }
                    SkipValue(depth + 1);
                    SkipSpace();
                    if (TryTake(',')) continue;
                    Expect(close);
                    return;
                }
            }
            if (TryWord("true") || TryWord("false") || TryWord("null")) return;
            SkipNumber();
        }

        bool TryWord(string word)
        {
            if (string.CompareOrdinal(text, pos, word, 0, word.Length) != 0) return false;
            pos += word.Length;
            return true;
        }

        void SkipNumber()
        {
            int start = pos;
            TryTake('-');
            if (TryTake('0')) { }
            else if (pos < text.Length && text[pos] >= '1' && text[pos] <= '9') SkipDigits();
            else throw new FormatException();
            if (TryTake('.'))
            {
                if (!(pos < text.Length && text[pos] >= '0' && text[pos] <= '9')) throw new FormatException();
                SkipDigits();
            }
            if (TryTake('e') || TryTake('E'))
            {
                if (!TryTake('+')) TryTake('-');
                if (!(pos < text.Length && text[pos] >= '0' && text[pos] <= '9')) throw new FormatException();
                SkipDigits();
            }
            if (pos == start) throw new FormatException();
        }

        void SkipDigits()
        {
            while (pos < text.Length && text[pos] >= '0' && text[pos] <= '9') pos++;
        }
    }
}

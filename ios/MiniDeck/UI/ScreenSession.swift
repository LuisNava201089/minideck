import UIKit

/// Un cuadro listo para mostrar: JPEG o vídeo.
enum ScreenFrame {
    case jpeg(UIImage)
    case video(ScreenVideoFrame)
}

/// La vista de Pantalla. Se engancha con referencia débil y solo dibuja:
/// el estado y los cuadros son de la sesión. Todo llega en el hilo principal.
protocol ScreenSessionObserver: AnyObject {
    /// Cambió algo que se muestra (modo, monitores, aviso, mensaje, botones).
    func screenSessionDidChange(_ session: ScreenSession)
    /// Un cuadro nuevo. También al engancharse, con el último guardado.
    func screenSession(_ session: ScreenSession, show frame: ScreenFrame)
    /// El espejo se detuvo: se borra la imagen y se sale de pantalla completa.
    func screenSessionDidHalt(_ session: ScreenSession)
    /// Hay algo que ver en los controles (un aviso o un cambio de monitor).
    func screenSessionWantsControls(_ session: ScreenSession)
}

/// Avisa cada cambio de modo (el punto verde de la barra), aparte de la vista
/// de Pantalla. Referencia débil; llega en el hilo principal, donde vive la
/// sesión. Solo observa: no puede cambiar nada de la sesión.
protocol ScreenSessionModeObserver: AnyObject {
    func screenSession(_ session: ScreenSession, didChangeMode mode: ScreenSession.Mode)
}

/// Contadores para el Diagnóstico. Solo suman; ninguna decisión los lee.
struct ScreenSessionStats: Equatable {
    /// Cuadros listos (JPEG o vídeo) que llegaron en `running`.
    var framesDecoded = 0
    /// De esos, los que se entregaron a una vista enganchada.
    var framesShown = 0
    /// Y los que llegaron sin vista (Pantalla fuera de vista): solo se guardan.
    var framesOffscreen = 0
    /// Fallos del decodificador de vídeo en `running`.
    var decoderFailures = 0
    /// Keyframes pedidos por un fallo.
    var resyncs = 0
    /// Escalones bajados por fallos repetidos.
    var ladderDrops = 0
    /// Veces que la app pasó a segundo plano.
    var backgroundCycles = 0
    /// Reanudaciones hechas (suspended → running).
    var resumes = 0
    /// Reanudaciones canceladas (suspended → stopped: Detener, plazo, equipo, token).
    var resumesCancelled = 0
    /// Avisos de memoria.
    var memoryWarnings = 0
    // B3b: STUB para ver las pruebas en rojo.
    var framesDropped = 0
    var underruns = 0
    var loadDrops = 0
    var loadRaises = 0
}

/// Dueño del espejo de pantalla: vive en AppDelegate junto con la conexión,
/// así que cambiar de vista o destruir la de Pantalla no corta nada.
///
/// Es el DeckScreenDelegate y registra los receptores de cuadros una sola vez.
/// Todo su estado vive en el hilo principal: cola de la conexión → cola del
/// decodificador → hilo principal, igual que antes en la vista.
///
/// Estados (docs/plan-ios-tanda1.md, 4.2):
/// - `running` + segundo plano → `suspended`: se resetea el pipeline (suelta la
///   sesión de VideoToolbox) y el cuadro guardado. No se manda stop.
/// - `suspended` + primer `.connected` dentro de `resumeTimeout` desde que la
///   app volvió → `running` con un solo start (mismo monitor y escalón).
/// - `suspended` → `stopped` con Detener, cambio de equipo, token rechazado o
///   ausente, o el plazo vencido.
/// - Desconexión con la app al frente → `stopped` con mensaje; no se reanuda.
/// La sesión nunca actúa al volver al frente: solo al llegar `.connected`.
final class ScreenSession: DeckScreenDelegate {

    enum Mode: Equatable {
        case stopped
        /// Pidiendo o recibiendo cuadros.
        case running
        /// Detenido en el servidor, con la última imagen a la vista.
        case paused
        /// Estaba en vivo y la app pasó a segundo plano: se reanuda al reconectar.
        case suspended
    }

    static let idleText = "Toca Iniciar para ver la pantalla del equipo"
    static let lostText = "Se perdió la conexión con el equipo"
    static let resumeFailedText = "No se pudo retomar la pantalla al volver"
    /// Plazo para reanudar desde que la app vuelve al frente (la Wi-Fi tarda en despertar).
    static let resumeTimeout: TimeInterval = 60
    /// Latencias fuera de este rango son un reloj mal estimado, no un dato.
    static let maxLatencyMs: Double = 5000

    let connection: DeckConnection
    private let clock: Clock
    private let decoder: ScreenDecoder
    private let pipeline: ScreenVideoPipeline
    private weak var observer: ScreenSessionObserver?
    /// Aviso aparte de cambio de modo (barra inferior). Débil.
    weak var modeObserver: ScreenSessionModeObserver?
    /// Contadores para el Diagnóstico (solo suman).
    private(set) var stats = ScreenSessionStats()

    private(set) var mode: Mode = .stopped {
        // Solo observa: cuenta y avisa. No toca estado, transiciones ni timers.
        didSet { modeDidChange(from: oldValue) }
    }
    private(set) var monitors: [ScreenMonitor] = []
    /// Posición elegida en la lista de monitores; -1 sin lista.
    private(set) var selectedPosition = -1
    /// Sube con cada lista nueva: la vista rearma el selector solo entonces.
    private(set) var monitorsVersion = 0
    /// Qué se le pide al servidor; baja cuando el decodificador falla.
    private(set) var ladder = ScreenVideoLadder()
    /// Aviso de respaldo (se bajó de tamaño o a JPEG, y por qué).
    private(set) var notice: String?
    /// Formato y tamaño de lo que se está mostrando; nil hasta el primer cuadro.
    private(set) var shownCodec: ScreenCodec?
    private(set) var shownSize: (width: Int, height: Int)?
    /// Latencia estimada del vídeo, suavizada; nil si todavía no se puede estimar.
    private(set) var latencyMs: Double?
    /// Texto sobre la imagen; nil cuando hay cuadros.
    private(set) var message: String? = ScreenSession.idleText
    /// El único cuadro retenido, para mostrarlo al engancharse una vista.
    private(set) var lastFrame: ScreenFrame?
    private(set) var connected = false
    private(set) var refreshing = false

    /// Respuestas `active:false` que se esperan por stops propios: no son un corte del servidor.
    private var pendingStopReplies = 0
    private var meter = FpsMeter()
    /// Reloj del servidor menos el local, en ms.
    private var clockOffsetMs: Double?
    private var foreground = true
    /// Tras ir a segundo plano en `running`, hasta que llega el `.paused` de la
    /// conexión: una desconexión que llega antes es un corte previo.
    private var awaitingPause = false
    /// La app volvió en `suspended` y se espera el `.connected`.
    private var resumeArmed = false
    private var resumeTimer: Cancellable?

    // B3b: STUB para ver las pruebas en rojo.
    struct Playout {
        var config: ScreenPlayoutConfig
        let ticker: FrameTicker
    }

    enum ResumeCancel: Equatable {
        case stopped
        case deviceChanged
        case authRejected
        case missingToken
        case timedOut
        case droppedBeforeBackground

        var text: String { return "" }
    }

    static func forApp(connection: DeckConnection, counters: VideoCounters) -> ScreenSession {
        return ScreenSession(connection: connection)
    }

    var playoutConfig: ScreenPlayoutConfig? { return nil }
    var playoutTicker: FrameTicker? { return nil }
    var videoDelivery: ScreenVideoPipeline.Delivery { return pipeline.delivery }
    var decodedFps: Double { return -1 }
    var shownFps: Double { return -1 }
    var bufferDelay: (p50: Double, p95: Double)? { return nil }
    var bufferedCount: Int { return -1 }
    private(set) var lastDecoderError: String?
    private(set) var lastResumeCancel: ResumeCancel?

    init(connection: DeckConnection,
         clock: Clock = DispatchClock(queue: .main),
         decoder: ScreenDecoder = ScreenDecoder(),
         pipeline: ScreenVideoPipeline = ScreenVideoPipeline(),
         playout: Playout? = nil) {
        self.connection = connection
        self.clock = clock
        self.decoder = decoder
        self.pipeline = pipeline
        connection.screenDelegate = self
        decoder.onImage = { [weak self] image in self?.received(.jpeg(image)) }
        pipeline.onFrame = { [weak self] frame in self?.received(.video(frame)) }
        pipeline.onFailure = { [weak self] failure in self?.videoFailed(failure) }
        // Corren en la cola de la conexión: ahí solo se deja el dato en manos del decodificador.
        connection.setScreenFrameHandler { [weak decoder] jpeg in decoder?.submit(jpeg) }
        connection.setScreenVideoHandler { [weak pipeline] payload in pipeline?.submit(payload) }
    }

    deinit {
        resumeTimer?.cancel()
    }

    // MARK: - Vista

    /// Engancha la vista: recibe el estado y, en el mismo momento, el último cuadro.
    func attach(_ observer: ScreenSessionObserver) {
        self.observer = observer
        if connected, monitors.isEmpty {
            connection.requestMonitors(refresh: false)
        }
        observer.screenSessionDidChange(self)
        if let frame = lastFrame {
            observer.screenSession(self, show: frame)
        }
    }

    func detach(_ observer: ScreenSessionObserver) {
        if self.observer === observer {
            self.observer = nil
        }
    }

    // MARK: - Acciones

    /// El monitor elegido; sin lista todavía, el primero.
    var selectedMonitor: Int {
        guard selectedPosition >= 0, selectedPosition < monitors.count else { return monitors.first?.index ?? 0 }
        return monitors[selectedPosition].index
    }

    /// Iniciar (o reanudar desde pausa). false si no se hizo nada.
    @discardableResult
    func start() -> Bool {
        guard connected, mode == .stopped || mode == .paused else { return false }
        mode = .running
        meter.reset()
        if shownCodec == nil {
            message = "Iniciando…"
        }
        requestStart()
        changed()
        return true
    }

    /// Deja de recibir pero conserva la última imagen.
    @discardableResult
    func pause() -> Bool {
        guard mode == .running else { return false }
        sendStop()
        mode = .paused
        decoder.reset()
        pipeline.reset()
        changed()
        return true
    }

    /// Detener: también cancela una reanudación pendiente.
    func stop() {
        halt()
    }

    /// Eligió otra posición en el selector.
    func selectMonitor(position: Int) {
        let before = selectedMonitor
        selectedPosition = position
        guard selectedMonitor != before else { return }
        switch mode {
        case .running:
            // Cambio en caliente: el servidor baja del monitor anterior y sube al nuevo.
            decoder.reset()
            pipeline.reset()
            meter.reset()
            latencyMs = nil
            lastFrame = nil
            requestStart()
            observer?.screenSessionWantsControls(self)
            changed()
        case .paused:
            // La imagen en pantalla es del otro monitor.
            halt()
        case .stopped, .suspended:
            // En suspended el start de la reanudación ya usa el nuevo.
            lastFrame = nil
            changed()
        }
    }

    @discardableResult
    func refreshMonitors() -> Bool {
        guard connected, !refreshing else { return false }
        refreshing = true
        connection.requestMonitors(refresh: true)
        changed()
        return true
    }

    // MARK: - Ciclo de vida (desde AppDelegate, antes que la conexión)

    func enterBackground() {
        guard foreground else { return }
        foreground = false
        stats.backgroundCycles += 1
        resumeArmed = false
        cancelResumeTimer()
        // El socket se cierra: nada de lo que se mande desde ahora llega.
        connected = false
        refreshing = false
        pendingStopReplies = 0
        clockOffsetMs = nil
        switch mode {
        case .running:
            mode = .suspended
            awaitingPause = true
            decoder.reset()
            pipeline.reset()
            meter.reset()
            latencyMs = nil
            lastFrame = nil
        case .suspended:
            // Volvió y se fue otra vez antes de reconectar: se espera otro .paused.
            awaitingPause = true
        case .paused, .stopped:
            break
        }
        changed()
    }

    func enterForeground() {
        guard !foreground else { return }
        foreground = true
        guard mode == .suspended else { return }
        resumeArmed = true
        cancelResumeTimer()
        resumeTimer = clock.schedule(after: ScreenSession.resumeTimeout) { [weak self] in
            guard let self = self else { return }
            self.resumeTimer = nil
            guard self.mode == .suspended else { return }
            self.halt(message: ScreenSession.resumeFailedText)
        }
    }

    /// Aviso de memoria: se suelta el cuadro guardado; el vídeo sigue.
    func didReceiveMemoryWarning() {
        stats.memoryWarnings += 1
        lastFrame = nil
    }

    // MARK: - Internos

    private func cancelResumeTimer() {
        resumeTimer?.cancel()
        resumeTimer = nil
    }

    /// Pide el espejo con el formato que toca según la escalera de respaldo.
    private func requestStart() {
        switch ladder.current {
        case .h264(let width, let height):
            connection.startScreen(monitor: selectedMonitor, video: ScreenVideoRequest(width: width, height: height))
        case .jpeg:
            connection.startScreen(monitor: selectedMonitor)
        }
    }

    private func sendStop() {
        guard connected else { return }
        pendingStopReplies += 1
        connection.stopScreen()
    }

    /// Detiene y limpia. Manda `stop` solo si el servidor todavía está mandando.
    private func halt(message: String = ScreenSession.idleText) {
        if mode == .running {
            sendStop()
        }
        mode = .stopped
        awaitingPause = false
        resumeArmed = false
        cancelResumeTimer()
        decoder.reset()
        pipeline.reset()
        meter.reset()
        lastFrame = nil
        shownCodec = nil
        shownSize = nil
        latencyMs = nil
        notice = nil
        self.message = message
        observer?.screenSessionDidHalt(self)
        changed()
    }

    private func changed() {
        observer?.screenSessionDidChange(self)
    }

    /// La reanudación: un solo start, con el mismo monitor y escalón.
    private func resume() {
        resumeArmed = false
        cancelResumeTimer()
        mode = .running
        meter.reset()
        message = shownCodec == nil ? "Iniciando…" : message
        requestStart()
        changed()
    }

    // MARK: - Cuadros

    private func received(_ frame: ScreenFrame) {
        // Un cuadro que terminó de decodificarse después de pausar, detener o suspender.
        guard mode == .running else { return }
        stats.framesDecoded += 1
        if observer == nil {
            stats.framesOffscreen += 1
        } else {
            stats.framesShown += 1
        }
        switch frame {
        case .jpeg(let image):
            shownCodec = .jpeg
            shownSize = (Int(image.size.width * image.scale), Int(image.size.height * image.scale))
            latencyMs = nil
        case .video(let video):
            shownCodec = .h264
            shownSize = (video.width, video.height)
            ladder.frameDecoded()
            updateLatency(serverTime: video.serverTime)
        }
        lastFrame = frame
        meter.tick(at: clock.now)
        observer?.screenSession(self, show: frame)
        if message != nil {
            message = nil
            changed()
        }
    }

    /// Latencia aproximada: desde que el servidor tuvo el cuadro codificado
    /// hasta que se muestra aquí. No incluye la captura ni la codificación.
    private func updateLatency(serverTime: UInt32) {
        guard let offset = clockOffsetMs else { return }
        let sample = clock.now * 1000 + offset - Double(serverTime)
        guard sample >= 0, sample <= ScreenSession.maxLatencyMs else { return }
        if let previous = latencyMs {
            latencyMs = previous * 0.9 + sample * 0.1
        } else {
            latencyMs = sample
        }
    }

    /// El decodificador de vídeo falló: resync y, si repite, un escalón menos.
    /// Corre igual sin vista enganchada; el aviso queda guardado.
    private func videoFailed(_ failure: ScreenVideoFailure) {
        guard mode == .running else { return }
        stats.decoderFailures += 1
        switch ladder.failed() {
        case .resync:
            stats.resyncs += 1
            connection.resyncScreen()
        case .restart(let step):
            stats.ladderDrops += 1
            pipeline.reset()
            latencyMs = nil
            switch step {
            case .h264(let width, let height):
                notice = "El iPad no pudo con el vídeo (\(failure.text)): se bajó a \(width)×\(height)"
            case .jpeg:
                notice = "El iPad no pudo decodificar H.264 (\(failure.text)): se usa JPEG"
            }
            requestStart()
            // El aviso tiene que verse aunque los controles estén ocultos.
            observer?.screenSessionWantsControls(self)
            changed()
        }
    }

    // MARK: - Indicador

    /// Texto del indicador: formato, tamaño, fps reales y latencia aproximada.
    func indicatorText() -> String {
        var parts: [String] = []
        if let codec = shownCodec {
            var format = codec == .h264 ? "H.264" : "JPEG"
            if let size = shownSize { format += " \(size.width)×\(size.height)" }
            parts.append(format)
        }
        parts.append("\(Int(meter.value(at: clock.now).rounded())) fps")
        if shownCodec == .h264, let latency = latencyMs {
            parts.append("~\(Int(latency.rounded())) ms")
        }
        return "  " + parts.joined(separator: " · ") + "  "
    }

    // MARK: - DeckScreenDelegate (hilo principal)

    func connection(_ connection: DeckConnection, screenDidChange state: ConnectionState) {
        if mode == .suspended {
            suspendedConnection(state)
            return
        }
        let nowConnected: Bool
        if case .connected = state { nowConnected = true } else { nowConnected = false }
        guard nowConnected != connected else { return }
        connected = nowConnected
        pendingStopReplies = 0
        refreshing = false
        clockOffsetMs = nil
        if connected {
            if observer != nil {
                connection.requestMonitors(refresh: false)
            }
            changed()
        } else {
            // La conexión ya no existe: no hay a quién mandarle stop.
            let wasActive = mode != .stopped
            mode = .stopped
            halt(message: wasActive ? ScreenSession.lostText : ScreenSession.idleText)
        }
    }

    /// La conexión durante `suspended`.
    private func suspendedConnection(_ state: ConnectionState) {
        switch state {
        case .paused:
            awaitingPause = false
        case .connected:
            guard !awaitingPause, resumeArmed, foreground else { return }
            connected = true
            pendingStopReplies = 0
            refreshing = false
            clockOffsetMs = nil
            if observer != nil, monitors.isEmpty {
                connection.requestMonitors(refresh: false)
            }
            resume()
        case .authRejected, .missingToken, .idle:
            mode = .stopped
            halt(message: ScreenSession.idleText)
        case .connecting, .handshaking, .waitingRetry, .disconnected:
            // Antes del .paused es un corte que pasó con la app todavía al frente.
            if awaitingPause {
                mode = .stopped
                halt(message: ScreenSession.lostText)
            }
        }
    }

    func connection(_ connection: DeckConnection, didReceive monitors: [ScreenMonitor], error: String?) {
        refreshing = false
        if let error = error {
            if mode == .stopped {
                message = Messages.screenErrorText(error)
            }
            changed()
            return
        }
        let previous = selectedMonitor
        self.monitors = monitors
        selectedPosition = monitors.isEmpty ? -1 : (monitors.firstIndex(where: { $0.index == previous }) ?? 0)
        monitorsVersion += 1
        changed()
    }

    func connection(_ connection: DeckConnection, didReceive screen: ScreenState) {
        // Respuestas rezagadas de la conexión que se cerró.
        guard mode != .suspended else { return }
        if screen.active {
            // Se pidió H.264 y el equipo manda JPEG: se dice por qué.
            if mode == .running, let fallback = screen.fallback {
                pipeline.reset()
                notice = Messages.screenFallbackText(fallback)
                observer?.screenSessionWantsControls(self)
                changed()
            }
            return
        }
        // La respuesta a un stop propio no trae error.
        if screen.error == nil, pendingStopReplies > 0 {
            pendingStopReplies -= 1
            return
        }
        // El servidor cortó el espejo: ya no manda nada, no hace falta stop.
        guard mode == .running else { return }
        mode = .stopped
        halt(message: screen.error == nil ? ScreenSession.idleText : Messages.screenErrorText(screen.error))
    }

    func connection(_ connection: DeckConnection, didEstimateServerClockOffset offsetMs: Double) {
        guard mode != .suspended else { return }
        clockOffsetMs = offsetMs
    }

    /// Otro equipo: una reanudación pendiente ya no tiene sentido.
    func connection(_ connection: DeckConnection, didChangeTarget target: ConnectionTarget?) {
        if mode == .suspended {
            mode = .stopped
            halt(message: ScreenSession.idleText)
        }
    }

    // MARK: - Aviso de modo y contadores (sesión 3: solo observan)

    /// Desde el didSet de `mode`. Cuenta las reanudaciones y avisa al observador
    /// de modo; no cambia nada de la sesión.
    private func modeDidChange(from old: Mode) {
        guard mode != old else { return }
        if old == .suspended {
            if mode == .running {
                stats.resumes += 1
            } else if mode == .stopped {
                stats.resumesCancelled += 1
            }
        }
        modeObserver?.screenSession(self, didChangeMode: mode)
    }
}

import UIKit

/// Un cuadro listo para mostrar: JPEG o video.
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
    /// Cuadros listos (JPEG o video) que llegaron en `running`.
    var framesDecoded = 0
    /// De esos, los que se entregaron a una vista enganchada.
    var framesShown = 0
    /// Y los que llegaron sin vista (Pantalla fuera de vista): solo se guardan.
    var framesOffscreen = 0
    /// Fallos del decodificador de video en `running`.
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
    /// Decodificados que salieron del colchón sin mostrarse (recorte, memoria,
    /// cambio de vista), más los pendientes del pipeline que soltó un aviso
    /// de memoria; el decodificador los recibió igual.
    var framesDropped = 0
    /// Veces que el colchón se vació esperando el siguiente cuadro.
    var underruns = 0
    /// Escalones bajados por cola alta sostenida (B3b, punto 3).
    var loadDrops = 0
    /// Escalones recuperados tras un período estable.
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
///
/// Colchón de reproducción (B3b), si se pasa `playout`:
/// - Con la vista enganchada y en `running`, los cuadros de video entran al
///   colchón y salen a ritmo parejo con cada latido del ticker.
/// - Sin vista, el ticker se pausa y los cuadros van directo a `lastFrame`.
/// - Al enganchar o soltar la vista el colchón parte vacío (lo retenido más
///   nuevo pasa a `lastFrame`). Al salir de `running`, o al resetear el
///   pipeline, lo retenido se descarta.
/// Sin `playout` (modo inmediato) cada cuadro se muestra apenas llega.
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
        // modeDidChange solo observa: cuenta y avisa. playoutModeChanged vacía
        // el colchón al salir de `running` y prende o pausa el ticker.
        didSet {
            modeDidChange(from: oldValue)
            playoutModeChanged()
        }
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
    /// Latencia estimada del video, suavizada; nil si todavía no se puede estimar.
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

    /// El colchón de reproducción: su configuración y quién late.
    struct Playout {
        var config: ScreenPlayoutConfig
        let ticker: FrameTicker
    }

    /// Por qué se canceló una reanudación pendiente (Diagnóstico).
    enum ResumeCancel: Equatable {
        case stopped
        case deviceChanged
        case authRejected
        case missingToken
        case timedOut
        case droppedBeforeBackground

        var text: String {
            switch self {
            case .stopped: return "se tocó Detener"
            case .deviceChanged: return "se cambió o se quitó el equipo"
            case .authRejected: return "el equipo rechazó el emparejamiento"
            case .missingToken: return "falta el token del equipo"
            case .timedOut: return "no reconectó dentro de 60 s"
            case .droppedBeforeBackground: return "se cortó antes de pasar a segundo plano"
            }
        }
    }

    /// Ventana de los percentiles del retraso real del colchón.
    static let bufferDelayWindow: TimeInterval = 30

    /// La sesión de la app: colchón de 60 ms con CADisplayLink y entrega en orden.
    static func forApp(connection: DeckConnection, counters: VideoCounters) -> ScreenSession {
        let playout = Playout(config: ScreenPlayoutConfig(targetDelay: ScreenPlayoutConfig.appTargetDelay),
                              ticker: DisplayLinkTicker())
        return ScreenSession(connection: connection,
                             decoder: ScreenDecoder(counters: counters),
                             pipeline: ScreenVideoPipeline(counters: counters, delivery: .inOrder),
                             playout: playout)
    }

    private let playout: Playout?
    private var buffer: ScreenPlayoutBuffer<ScreenVideoFrame>?
    private var decodedMeter = FpsMeter()
    private var governor = ScreenLoadGovernor()
    private var bufferDelaySamples = WindowedSamples(window: ScreenSession.bufferDelayWindow)
    /// Texto del último fallo del decodificador de video en `running`.
    private(set) var lastDecoderError: String?
    /// Motivo de la última reanudación cancelada; nil al empezar otra suspensión.
    private(set) var lastResumeCancel: ResumeCancel?

    var playoutConfig: ScreenPlayoutConfig? {
        return playout?.config
    }

    var playoutTicker: FrameTicker? {
        return playout?.ticker
    }

    var videoDelivery: ScreenVideoPipeline.Delivery {
        return pipeline.delivery
    }

    /// Cuadros por segundo que llegan decodificados (2 s).
    var decodedFps: Double {
        return decodedMeter.value(at: clock.now)
    }

    /// Cuadros por segundo que salen a la pantalla (o a `lastFrame` fuera de vista).
    var shownFps: Double {
        return meter.value(at: clock.now)
    }

    /// Retraso real del colchón (llegada → pantalla), en ms, últimos 30 s.
    var bufferDelay: (p50: Double, p95: Double)? {
        return bufferDelaySamples.percentiles(at: clock.now)
    }

    var bufferedCount: Int {
        return buffer?.count ?? 0
    }

    /// Lo que hay que esperar tranquilo para volver a subir de escalón.
    var loadWait: TimeInterval {
        return governor.stableNeeded
    }

    init(connection: DeckConnection,
         clock: Clock = DispatchClock(queue: .main),
         decoder: ScreenDecoder = ScreenDecoder(),
         pipeline: ScreenVideoPipeline = ScreenVideoPipeline(),
         playout: Playout? = nil) {
        self.connection = connection
        self.clock = clock
        self.decoder = decoder
        self.pipeline = pipeline
        self.playout = playout
        self.buffer = playout.map { ScreenPlayoutBuffer<ScreenVideoFrame>(config: $0.config) }
        playout?.ticker.onTick = { [weak self] in self?.tick() }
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
        playout?.ticker.stop()
    }

    // MARK: - Vista

    /// Engancha la vista: recibe el estado y, en el mismo momento, el último
    /// cuadro. El colchón parte vacío y el ticker se reanuda si corre el video.
    func attach(_ observer: ScreenSessionObserver) {
        self.observer = observer
        moveBufferToLastFrame()
        if connected, monitors.isEmpty {
            connection.requestMonitors(refresh: false)
        }
        observer.screenSessionDidChange(self)
        if let frame = lastFrame {
            observer.screenSession(self, show: frame)
        }
        syncTicker()
    }

    /// Suelta la vista: lo retenido más nuevo queda en `lastFrame` y el ticker
    /// se pausa. El video sigue (no se manda nada ni se resetea el pipeline).
    func detach(_ observer: ScreenSessionObserver) {
        if self.observer === observer {
            self.observer = nil
            moveBufferToLastFrame()
            syncTicker()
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
        resetMeters()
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
        resetPipeline()
        changed()
        return true
    }

    /// Detener: también cancela una reanudación pendiente.
    func stop() {
        if mode == .suspended {
            lastResumeCancel = .stopped
        }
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
            resetPipeline()
            resetMeters()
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
            lastResumeCancel = nil
            mode = .suspended
            awaitingPause = true
            decoder.reset()
            resetPipeline()
            resetMeters()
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
            self.lastResumeCancel = .timedOut
            self.halt(message: ScreenSession.resumeFailedText)
        }
    }

    /// Aviso de memoria: se suelta el cuadro guardado, el colchón queda en un
    /// cuadro y se sueltan los decodificados que esperan al hilo principal.
    /// El decodificador no se toca: el video sigue.
    func didReceiveMemoryWarning() {
        stats.memoryWarnings += 1
        lastFrame = nil
        stats.framesDropped += buffer?.trim(keepingLast: 1) ?? 0
        stats.framesDropped += pipeline.dropPending()
    }

    // MARK: - Internos

    /// Resetea el pipeline y descarta lo retenido en el colchón (otra generación).
    private func resetPipeline() {
        pipeline.reset()
        buffer?.reset()
    }

    private func resetMeters() {
        meter.reset()
        decodedMeter.reset()
    }

    // MARK: - Colchón

    /// Ticker prendido solo en `running` con una vista enganchada.
    private func syncTicker() {
        guard let ticker = playout?.ticker else { return }
        let wanted = mode == .running && observer != nil
        if wanted && !ticker.isRunning {
            ticker.start()
        } else if !wanted && ticker.isRunning {
            ticker.stop()
        }
    }

    /// Desde el didSet de `mode`.
    private func playoutModeChanged() {
        if mode != .running {
            buffer?.reset()
            governor.interrupted()
        }
        syncTicker()
    }

    /// El colchón parte vacío: lo retenido más nuevo pasa a `lastFrame`
    /// (cuenta como fuera de vista) y el resto se suelta.
    private func moveBufferToLastFrame() {
        guard var current = buffer else { return }
        if let newest = current.newest, mode == .running {
            lastFrame = .video(newest)
            stats.framesOffscreen += 1
            stats.framesDropped += current.count - 1
        }
        current.reset()
        buffer = current
    }

    /// Un latido de pantalla: mide la carga y saca el cuadro que toca.
    private func tick() {
        guard mode == .running, observer != nil else {
            // Latido rezagado (o la vista se soltó sin avisar).
            moveBufferToLastFrame()
            syncTicker()
            return
        }
        sampleLoad()
        guard mode == .running, observer != nil, buffer != nil else { return }
        let released = buffer?.pop(at: clock.now)
        stats.underruns = buffer?.underruns ?? stats.underruns
        guard let next = released else { return }
        bufferDelaySamples.add(next.waited * 1000, at: clock.now)
        present(.video(next.item))
    }

    // MARK: - Escalón por carga

    /// Mira la cola de espera del pipeline y baja o sube de escalón H.264.
    private func sampleLoad() {
        guard mode == .running, case .h264 = ladder.current else { return }
        let decision = governor.sample(depth: pipeline.depth, at: clock.now,
                                       canGoDown: ladder.canLoadDown, canGoUp: ladder.canLoadUp)
        switch decision {
        case .stay:
            break
        case .down:
            guard let step = ladder.loadDown() else { return }
            stats.loadDrops += 1
            changeStepForLoad(step, text: { "El iPad se atrasaba al decodificar: se bajó a \($0)" })
            observer?.screenSessionWantsControls(self)
        case .up:
            guard let step = ladder.loadUp() else { return }
            stats.loadRaises += 1
            changeStepForLoad(step, text: { "Video estable: se volvió a \($0)" })
        }
    }

    private func changeStepForLoad(_ step: ScreenVideoLadder.Step, text: (String) -> String) {
        resetPipeline()
        forgetShownFrame()
        switch step {
        case .h264(let width, let height):
            notice = text("\(width)×\(height)")
        case .jpeg:
            notice = text("JPEG")
        }
        requestStart()
        changed()
    }

    /// Cambio de escalón (por carga o por fallo): el cuadro guardado y el
    /// tamaño de la píldora son del escalón anterior. Una vista que se engancha
    /// antes del primer keyframe nuevo no recibe nada viejo.
    private func forgetShownFrame() {
        lastFrame = nil
        shownSize = nil
        latencyMs = nil
    }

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
        resetPipeline()
        resetMeters()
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
        resetMeters()
        message = shownCodec == nil ? "Iniciando…" : message
        requestStart()
        changed()
    }

    // MARK: - Cuadros

    private func received(_ frame: ScreenFrame) {
        // Un cuadro que terminó de decodificarse después de pausar, detener o suspender.
        guard mode == .running else { return }
        stats.framesDecoded += 1
        decodedMeter.tick(at: clock.now)
        if case .video = frame {
            // Video sano para la escalera: cuenta al decodificarse, se vea o no.
            ladder.frameDecoded()
        }
        if case .video(let video) = frame, buffer != nil, observer != nil {
            // Con la vista a la vista: al colchón; sale con el latido que le toque.
            stats.framesDropped += buffer?.push(video, serverTime: video.serverTime, at: clock.now) ?? 0
            sampleLoad()
            playout?.ticker.frameArrived()
            return
        }
        present(frame)
        sampleLoad()
    }

    /// Muestra un cuadro (o lo guarda, sin vista) y lo deja como el último.
    private func present(_ frame: ScreenFrame) {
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

    /// El decodificador de video falló: resync y, si repite, un escalón menos.
    /// Corre igual sin vista enganchada; el aviso queda guardado.
    private func videoFailed(_ failure: ScreenVideoFailure) {
        guard mode == .running else { return }
        stats.decoderFailures += 1
        lastDecoderError = failure.text
        governor.disturbed()
        switch ladder.failed() {
        case .resync:
            stats.resyncs += 1
            connection.resyncScreen()
        case .restart(let step):
            stats.ladderDrops += 1
            resetPipeline()
            forgetShownFrame()
            switch step {
            case .h264(let width, let height):
                notice = "El iPad no pudo con el video (\(failure.text)): se bajó a \(width)×\(height)"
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
            switch state {
            case .authRejected: lastResumeCancel = .authRejected
            case .missingToken: lastResumeCancel = .missingToken
            default: lastResumeCancel = .deviceChanged
            }
            mode = .stopped
            halt(message: ScreenSession.idleText)
        case .connecting, .handshaking, .waitingRetry, .disconnected:
            // Antes del .paused es un corte que pasó con la app todavía al frente.
            if awaitingPause {
                lastResumeCancel = .droppedBeforeBackground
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
                resetPipeline()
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
            lastResumeCancel = .deviceChanged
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

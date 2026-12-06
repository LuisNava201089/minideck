import Foundation

enum ConnectionState: Equatable {
    /// No hay equipo elegido.
    case idle
    /// El equipo no tiene token en el Keychain: no se conecta (un hello vacío contaría como fallo).
    case missingToken
    case connecting
    case handshaking
    case connected(host: String)
    /// Cortada; reintento automático en `seconds`.
    case waitingRetry(seconds: Int, reason: String)
    /// Cortada sin reintento automático (falló el reintento manual).
    case disconnected(reason: String)
    /// App en background.
    case paused
    /// El servidor respondió auth_failed: no se reintenta solo.
    case authRejected
}

enum PressOutcome: Equatable {
    case ok
    case failed(String)
}

struct ConnectionTarget: Equatable {
    let deviceID: UUID
    let host: String
    let port: UInt16
}

/// Se llama siempre a través de `deliver` (en la app: hilo principal).
protocol DeckConnectionDelegate: AnyObject {
    func connection(_ connection: DeckConnection, didChange state: ConnectionState)
    func connection(_ connection: DeckConnection, didReceive profiles: [DeckProfile])
    func connection(_ connection: DeckConnection, press id: String, finished outcome: PressOutcome)
    /// Avance de una multi en curso.
    func connection(_ connection: DeckConnection, press id: String, step: Int, of total: Int)
    /// Estado de OBS (tras el welcome y en cada cambio). Al perder la conexión
    /// no llega nada: la UI lo da por desconectado mientras no esté .connected.
    func connection(_ connection: DeckConnection, didReceive obs: ObsState)
    /// Mute del micrófono del equipo; nil = no se sabe.
    func connection(_ connection: DeckConnection, didReceiveMicMuted muted: Bool?)
}

extension DeckConnectionDelegate {
    func connection(_ connection: DeckConnection, press id: String, step: Int, of total: Int) {}
    func connection(_ connection: DeckConnection, didReceive obs: ObsState) {}
    func connection(_ connection: DeckConnection, didReceiveMicMuted muted: Bool?) {}
}

/// Lo que necesita la pestaña Pantalla. Se llama a través de `deliver` (hilo principal).
protocol DeckScreenDelegate: AnyObject {
    func connection(_ connection: DeckConnection, screenDidChange state: ConnectionState)
    func connection(_ connection: DeckConnection, didReceive monitors: [ScreenMonitor], error: String?)
    func connection(_ connection: DeckConnection, didReceive screen: ScreenState)
    /// Diferencia estimada entre el reloj del servidor y el local, en ms
    /// (servidor − local), medida con un ping. Sirve para estimar la latencia del video.
    func connection(_ connection: DeckConnection, didEstimateServerClockOffset offsetMs: Double)
    /// Cambió el equipo elegido (otro deviceID). Cancela una reanudación pendiente del espejo.
    func connection(_ connection: DeckConnection, didChangeTarget target: ConnectionTarget?)
}

extension DeckScreenDelegate {
    func connection(_ connection: DeckConnection, didEstimateServerClockOffset offsetMs: Double) {}
    func connection(_ connection: DeckConnection, didChangeTarget target: ConnectionTarget?) {}
}

/// Imágenes reales de los botones (`iconImage`). Se llama a través de `deliver` (hilo principal).
protocol DeckIconDelegate: AnyObject {
    func connection(_ connection: DeckConnection, iconsDidChange state: ConnectionState)
    /// Hashes válidos y sin repetir de los botones y carpetas del welcome.
    func connection(_ connection: DeckConnection, wantsIconImages hashes: [String])
    /// Respuesta a un pedido: `png` sin validar todavía, o `error`.
    func connection(_ connection: DeckConnection, didReceiveIconImage hash: String?, png: Data?, error: String?)
}

/// Métricas del equipo. Se llama a través de `deliver` (hilo principal).
protocol DeckMetricsDelegate: AnyObject {
    func connection(_ connection: DeckConnection, metricsDidChange state: ConnectionState)
    func connection(_ connection: DeckConnection, didReceive metrics: HostMetrics)
    /// El servidor no tiene el módulo de métricas (`metrics_disabled`).
    func connectionMetricsUnavailable(_ connection: DeckConnection)
}

/// Quién pide las imágenes (la conexión; en las pruebas, uno falso).
protocol IconImageRequesting: AnyObject {
    func requestIconImage(hash: String)
}

/// Quién manda la suscripción a métricas (la conexión; en las pruebas, uno falso).
protocol MetricsSending: AnyObject {
    func subscribeMetrics()
    func unsubscribeMetrics()
}

/// Conexión con el servidor y máquina de estados de reconexión.
///
/// Todo el estado vive en `queue` (la misma cola donde corren los callbacks de
/// NWConnection y los timers). La API pública encola el trabajo en ella.
///
/// Cada intento de conexión tiene un número de generación. Eventos, frames y
/// timers de una generación vieja se descartan: así un frame que llega tarde,
/// un doble connect o un cambio de equipo no pueden tocar la conexión nueva.
final class DeckConnection {

    struct Timing {
        var ping: TimeInterval = 10
        var pongTimeout: TimeInterval = 5
        var handshakeTimeout: TimeInterval = 8
        var pressTimeout: TimeInterval = 5
        /// El backoff vuelve a 1 s solo tras este tiempo conectado (evita bucles por desalojo).
        var stableAfter: TimeInterval = 10
        var maxBackoff: Int = 30
        /// Espera mínima entre cerrar una conexión propia y abrir otra: el servidor
        /// puede rechazar la reconexión hecha en el mismo instante.
        var reopenDelay: TimeInterval = 0.05
        /// Tras un intento que falló, el siguiente automático (o al volver al
        /// frente) nunca abre antes de esto: como mucho un intento por segundo.
        var minAttemptInterval: TimeInterval = 1
    }

    /// Jitter del backoff: el factor queda entre estos dos.
    static let jitterRange: ClosedRange<Double> = 0.8...1.2

    static func backoffDelay(attempt: Int, maxDelay: Int = 30) -> Int {
        let exponent = min(Swift.max(attempt, 0), 5)
        return min(maxDelay, 1 << exponent)
    }

    /// Espera antes del reintento automático: 1, 2, 4, 8, 16, 30 s por el factor
    /// de jitter (acotado a 0,8–1,2) y siempre entre 1 s y `maxDelay`.
    static func retryDelay(attempt: Int, factor: Double, maxDelay: Int = 30) -> TimeInterval {
        let clampedFactor = min(max(factor, jitterRange.lowerBound), jitterRange.upperBound)
        let raw = TimeInterval(backoffDelay(attempt: attempt, maxDelay: maxDelay)) * clampedFactor
        return min(max(raw, 1), TimeInterval(maxDelay))
    }

    /// Motivo visible cuando el servidor rechaza el saludo con un error que no es auth_failed.
    static func handshakeRejectedText(_ code: String) -> String {
        return "El servidor rechazó la conexión (\(code))"
    }

    let queue: DispatchQueue
    /// Se asigna y se lee en el hilo de `deliver` (main en la app).
    weak var delegate: DeckConnectionDelegate?
    /// Igual que `delegate`: se asigna y se lee en el hilo de `deliver`.
    weak var screenDelegate: DeckScreenDelegate?
    /// Igual que `delegate`: se asigna y se lee en el hilo de `deliver`.
    weak var iconDelegate: DeckIconDelegate?
    /// Igual que `delegate`: se asigna y se lee en el hilo de `deliver`.
    weak var metricsDelegate: DeckMetricsDelegate?

    private let clock: Clock
    private let version: String
    private let timing: Timing
    private let tokenProvider: (UUID) -> String?
    private let makeTransport: (String, UInt16, DispatchQueue) -> Transport
    private let deliver: (@escaping () -> Void) -> Void
    /// Factor de jitter de cada reintento automático.
    private let jitter: () -> Double

    // Estado: solo se toca en `queue`.
    private(set) var state: ConnectionState = .idle
    private var target: ConnectionTarget?
    private var transport: Transport?
    private var parser = FrameParser(acceptsImages: true)
    private var generation = 0
    /// Se pidió el espejo en esta conexión y no se detuvo. Al caerse la
    /// conexión vuelve a false: tras reconectar no se reanuda solo.
    private var screenWanted = false
    /// Recibe cada JPEG en `queue` (no en el hilo principal): decodificar ahí
    /// trabaría la UI. Solo se toca en `queue`.
    private var screenFrameHandler: ((Data) -> Void)?
    /// Igual, para el payload de cada frame de video (0x03).
    private var screenVideoHandler: ((Data) -> Void)?
    /// Cuándo salió cada ping que todavía no tiene su pong (según `clock`).
    private var pingSentAt: [TimeInterval] = []
    private var attempt = 0
    private var manualOnce = false
    private var isForeground = true
    private var pendingHello: Data?
    /// Cuándo se cerró el último transporte (según `clock`).
    private var closedAt: TimeInterval?
    /// Cuándo se abrió el transporte actual (según `clock`).
    private var openedAt: TimeInterval?
    /// Cuándo se abrió el último intento que falló sin llegar al welcome.
    /// Se borra al conectar.
    private var lastFailedOpenAt: TimeInterval?

    /// El ÚNICO temporizador de reconexión: la espera antes de abrir (cierre
    /// reciente o mínimo de 1 s) y el reintento del backoff. Programar uno
    /// nuevo siempre cancela el anterior.
    private var reconnectTimer: Cancellable?
    private var handshakeTimer: Cancellable?
    private var pingTimer: Cancellable?
    private var pongTimer: Cancellable?
    private var stableTimer: Cancellable?

    private struct PendingPress {
        let seq: Int
        var timer: Cancellable
        /// Último avance recibido (solo multi), para decir en qué paso falló.
        var progress: (step: Int, total: Int)?
    }
    private var pendingPresses: [String: [PendingPress]] = [:]
    private var pressSeq = 0

    init(queue: DispatchQueue,
         clock: Clock? = nil,
         version: String,
         timing: Timing = Timing(),
         tokenProvider: @escaping (UUID) -> String?,
         makeTransport: ((String, UInt16, DispatchQueue) -> Transport)? = nil,
         deliver: ((@escaping () -> Void) -> Void)? = nil,
         jitter: (() -> Double)? = nil) {
        self.queue = queue
        self.clock = clock ?? DispatchClock(queue: queue)
        self.version = version
        self.timing = timing
        self.tokenProvider = tokenProvider
        self.makeTransport = makeTransport ?? { host, port, q in NWTransport(host: host, port: port, queue: q) }
        self.deliver = deliver ?? { DispatchQueue.main.async(execute: $0) }
        self.jitter = jitter ?? { Double.random(in: DeckConnection.jitterRange) }
    }

    /// La conexión de la app: cola propia, versión del bundle y tokens del Keychain.
    static func forApp(tokens: TokenStore) -> DeckConnection {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0"
        return DeckConnection(
            queue: DispatchQueue(label: "cl.cognito.minideck.connection"),
            version: version,
            tokenProvider: { [weak tokens] id in tokens?.token(for: id) })
    }

    deinit {
        // Los bloques encolados capturan self débil: si llegamos acá no hay ninguno corriendo.
        transport?.onEvent = nil
        transport?.cancel()
        cancelTimers()
        for (_, list) in pendingPresses { list.forEach { $0.timer.cancel() } }
    }

    // MARK: - API pública (cualquier hilo)

    /// Elige el equipo. Con el mismo equipo y una conexión viva no hace nada,
    /// salvo `forceRestart` (p. ej. tras editar el token).
    func setTarget(_ target: ConnectionTarget?, forceRestart: Bool = false) {
        queue.async { [weak self] in self?.doSetTarget(target, force: forceRestart) }
    }

    /// Conecta si no hay ya una conexión en curso (idempotente).
    func connect() {
        queue.async { [weak self] in self?.doConnect() }
    }

    /// Un solo intento manual. Si falla no arranca el bucle automático.
    func retryManually() {
        queue.async { [weak self] in self?.doRetryManually() }
    }

    func press(id: String) {
        queue.async { [weak self] in self?.doPress(id: id) }
    }

    func enterBackground() {
        queue.async { [weak self] in self?.doEnterBackground() }
    }

    /// Quién recibe los JPEG del espejo. Se llama en la cola de la conexión.
    func setScreenFrameHandler(_ handler: ((Data) -> Void)?) {
        queue.async { [weak self] in self?.screenFrameHandler = handler }
    }

    /// Quién recibe el payload de cada frame de video H.264. Se llama en la cola de la conexión.
    func setScreenVideoHandler(_ handler: ((Data) -> Void)?) {
        queue.async { [weak self] in self?.screenVideoHandler = handler }
    }

    /// Pide el espejo de `monitor` (o cambia de monitor o de formato si ya había
    /// uno). Con `video` se pide H.264; sin él, JPEG.
    func startScreen(monitor: Int, video: ScreenVideoRequest? = nil) {
        queue.async { [weak self] in self?.doStartScreen(monitor: monitor, video: video) }
    }

    /// El decodificador falló: pide que el video se retome en un keyframe.
    func resyncScreen() {
        queue.async { [weak self] in self?.doResyncScreen() }
    }

    /// Deja de recibir el espejo. Los cuadros que ya venían en camino se descartan.
    func stopScreen() {
        queue.async { [weak self] in self?.doStopScreen() }
    }

    func requestMonitors(refresh: Bool) {
        queue.async { [weak self] in self?.doRequestMonitors(refresh: refresh) }
    }

    func enterForeground() {
        queue.async { [weak self] in self?.doEnterForeground() }
    }

    /// Pide la imagen de un botón. Un hash mal formado no sale nunca; sin
    /// conexión no se encola (la cola de íconos vuelve a pedir tras el welcome).
    func requestIconImage(hash: String) {
        guard IconHash.isValid(hash) else { return }
        queue.async { [weak self] in _ = self?.sendIfConnected(Messages.iconImage(hash: hash)) }
    }

    /// Sin conexión no hace nada: la suscripción vuelve a mandarse tras el welcome.
    func subscribeMetrics() {
        queue.async { [weak self] in _ = self?.sendIfConnected(Messages.metricsSubscribe) }
    }

    func unsubscribeMetrics() {
        queue.async { [weak self] in _ = self?.sendIfConnected(Messages.metricsUnsubscribe) }
    }

    // MARK: - Transiciones (en `queue`)

    private var isActive: Bool {
        switch state {
        case .connecting, .handshaking, .connected, .waitingRetry: return true
        default: return false
        }
    }

    private func doSetTarget(_ newTarget: ConnectionTarget?, force: Bool) {
        if !force, newTarget == target, isActive { return }
        let deviceChanged = newTarget?.deviceID != target?.deviceID
        target = newTarget
        if deviceChanged {
            deliver { [weak self] in
                guard let self = self else { return }
                self.screenDelegate?.connection(self, didChangeTarget: newTarget)
            }
        }
        attempt = 0
        manualOnce = false
        guard newTarget != nil else {
            teardown()
            setState(.idle)
            return
        }
        guard isForeground else {
            teardown()
            setState(.paused)
            return
        }
        // Cambio de equipo, IP o puerto: decisión del usuario, sin el mínimo de 1 s.
        startAttempt(respectFloor: false)
    }

    private func doConnect() {
        guard target != nil, isForeground, !isActive else { return }
        if state == .authRejected { return } // solo con retryManually o editando el equipo
        attempt = 0
        startAttempt(respectFloor: true)
    }

    private func doRetryManually() {
        guard target != nil, isForeground else { return }
        switch state {
        case .authRejected, .disconnected:
            manualOnce = true
        case .waitingRetry, .missingToken:
            manualOnce = false
        default:
            return
        }
        attempt = 0
        // Un toque del usuario: no espera el mínimo de 1 s (la UI ya no lo
        // ofrece con un token rechazado, que es lo que suma fallos).
        startAttempt(respectFloor: false)
    }

    private func doEnterBackground() {
        isForeground = false
        teardown()
        switch state {
        case .authRejected, .missingToken, .idle, .disconnected:
            break
        default:
            setState(.paused)
        }
    }

    private func doEnterForeground() {
        isForeground = true
        guard state == .paused else { return }
        attempt = 0
        if target == nil {
            setState(.idle)
        } else {
            // Con un backoff que estaba pendiente: el reintento viejo murió en
            // el teardown del segundo plano; este espera 1 s desde el que falló.
            startAttempt(respectFloor: true)
        }
    }

    /// `respectFloor`: no abrir antes de `minAttemptInterval` desde el último
    /// intento que falló (reintentos automáticos y vuelta al frente).
    private func startAttempt(respectFloor: Bool) {
        teardown()
        guard let target = target else {
            setState(.idle)
            return
        }
        guard let token = tokenProvider(target.deviceID), !token.isEmpty else {
            setState(.missingToken)
            return
        }
        guard let hello = try? FrameCodec.encode(json: Messages.hello(token: token, version: version)) else {
            setState(.disconnected(reason: "No se pudo armar el saludo"))
            return
        }

        let gen = generation
        setState(.connecting)
        var wait = closedAt.map { $0 + timing.reopenDelay - clock.now } ?? 0
        if respectFloor, let failedAt = lastFailedOpenAt {
            wait = max(wait, failedAt + timing.minAttemptInterval - clock.now)
        }
        guard wait > 0 else {
            openTransport(target, hello: hello, gen: gen)
            return
        }
        // teardown() ya canceló cualquier otro: este es el único vivo.
        reconnectTimer = clock.schedule(after: wait) { [weak self] in
            guard let self = self, self.generation == gen else { return }
            self.reconnectTimer = nil
            self.openTransport(target, hello: hello, gen: gen)
        }
    }

    private func openTransport(_ target: ConnectionTarget, hello: Data, gen: Int) {
        openedAt = clock.now
        pendingHello = hello
        parser = FrameParser(acceptsImages: true)
        let newTransport = makeTransport(target.host, target.port, queue)
        transport = newTransport
        newTransport.onEvent = { [weak self] event in
            self?.handle(event, gen: gen)
        }
        handshakeTimer = clock.schedule(after: timing.handshakeTimeout) { [weak self] in
            self?.fail(gen: gen, reason: "Tiempo de conexión agotado")
        }
        newTransport.start()
    }

    /// Cierra la conexión actual y mata todos sus timers. Sube la generación.
    private func teardown() {
        generation += 1
        if let old = transport {
            old.onEvent = nil
            old.cancel()
            closedAt = clock.now
        }
        transport = nil
        pendingHello = nil
        screenWanted = false
        pingSentAt = []
        cancelTimers()
        failAllPresses("Conexión perdida")
    }

    private func cancelTimers() {
        reconnectTimer?.cancel(); reconnectTimer = nil
        handshakeTimer?.cancel(); handshakeTimer = nil
        pingTimer?.cancel(); pingTimer = nil
        pongTimer?.cancel(); pongTimer = nil
        stableTimer?.cancel(); stableTimer = nil
    }

    private func handle(_ event: TransportEvent, gen: Int) {
        guard gen == generation else { return }
        switch event {
        case .ready:
            guard state == .connecting, let hello = pendingHello else { return }
            pendingHello = nil
            transport?.send(hello)
            setState(.handshaking)
        case .data(let data):
            parser.push(data)
            // Un chunk puede traer varios frames; si uno cierra la conexión, el resto se ignora.
            while gen == generation {
                let next: Frame?
                do {
                    next = try parser.nextFrame()
                } catch {
                    fail(gen: gen, reason: "El servidor mandó datos inválidos")
                    return
                }
                guard let frame = next else { return }
                if frame.type == FrameCodec.imageType {
                    // Solo si se pidió y sigue pedido: tras un stop pueden llegar rezagados.
                    if screenWanted, case .connected = state { screenFrameHandler?(frame.payload) }
                    continue
                }
                if frame.type == FrameCodec.videoType {
                    if screenWanted, case .connected = state { screenVideoHandler?(frame.payload) }
                    continue
                }
                guard let message = try? Messages.decode(frame.payload) else { continue }
                handleMessage(message, gen: gen)
            }
        case .closed(let reason):
            fail(gen: gen, reason: reason)
        }
    }

    private func handleMessage(_ message: ServerMessage, gen: Int) {
        switch message {
        case .welcome(let host, let profiles):
            if case .connected = state {
                deliverProfiles(profiles)
                return
            }
            guard state == .handshaking else { return }
            handshakeTimer?.cancel(); handshakeTimer = nil
            manualOnce = false
            lastFailedOpenAt = nil
            setState(.connected(host: host))
            deliverProfiles(profiles)
            schedulePing(gen: gen)
            stableTimer = clock.schedule(after: timing.stableAfter) { [weak self] in
                guard let self = self, self.generation == gen else { return }
                self.attempt = 0
            }
        case .result(let id, let ok, let error):
            resolvePress(id: id, ok: ok, error: error)
        case .progress(let id, let step, let total, let waitMs):
            advancePress(id: id, step: step, total: total, waitMs: waitMs)
        case .obsState(let obs):
            // Solo con la sesión ya autenticada (el servidor lo manda tras el welcome).
            guard case .connected = state else { return }
            deliver { [weak self] in
                guard let self = self else { return }
                self.delegate?.connection(self, didReceive: obs)
            }
        case .micState(let muted):
            guard case .connected = state else { return }
            deliver { [weak self] in
                guard let self = self else { return }
                self.delegate?.connection(self, didReceiveMicMuted: muted)
            }
        case .screenList(let monitors, let error):
            guard case .connected = state else { return }
            deliver { [weak self] in
                guard let self = self else { return }
                self.screenDelegate?.connection(self, didReceive: monitors, error: error)
            }
        case .screenState(let screen):
            guard case .connected = state else { return }
            // Con error, el servidor cortó el espejo (ffmpeg murió, se está
            // cerrando…). Sin error es la respuesta a un stop propio, que puede
            // llegar después de un start nuevo: ese no apaga nada.
            if !screen.active, screen.error != nil { screenWanted = false }
            deliverScreen(screen)
        case .pong(let serverTime):
            pongTimer?.cancel(); pongTimer = nil
            estimateClock(serverTime: serverTime)
        case .error(let code, _):
            switch code {
            case "auth_failed":
                rejectAuth()
            case "idle_timeout":
                fail(gen: gen, reason: "El servidor cerró por inactividad")
            case "metrics_disabled" where state != .handshaking:
                // Respuesta a metrics_subscribe: la conexión sigue.
                guard case .connected = state else { return }
                deliver { [weak self] in
                    guard let self = self else { return }
                    self.metricsDelegate?.connectionMetricsUnavailable(self)
                }
            default:
                // bad_frame, hello_timeout u otro: el servidor los cuenta como
                // fallo de login (bloquea la IP a los 5). No se reintenta solo.
                if state == .handshaking {
                    rejectHandshake(code: code)
                }
            }
        case .iconImage(let hash, let png, let error):
            guard case .connected = state else { return }
            deliver { [weak self] in
                guard let self = self else { return }
                self.iconDelegate?.connection(self, didReceiveIconImage: hash, png: png, error: error)
            }
        case .metrics(let metrics):
            guard case .connected = state else { return }
            deliver { [weak self] in
                guard let self = self else { return }
                self.metricsDelegate?.connection(self, didReceive: metrics)
            }
        case .unknown, .paired:
            break
        }
    }

    private func rejectAuth() {
        noteFailedAttempt()
        teardown()
        attempt = 0
        manualOnce = false
        setState(.authRejected)
    }

    /// El servidor rechazó el saludo con un error que no es auth_failed.
    private func rejectHandshake(code: String) {
        noteFailedAttempt()
        teardown()
        attempt = 0
        manualOnce = false
        setState(.disconnected(reason: DeckConnection.handshakeRejectedText(code)))
    }

    /// El intento actual terminó sin llegar al welcome: el próximo automático
    /// espera `minAttemptInterval` desde que se abrió este.
    private func noteFailedAttempt() {
        if case .connected = state { return }
        if let opened = openedAt {
            lastFailedOpenAt = opened
        }
    }

    private func fail(gen: Int, reason: String) {
        guard gen == generation else { return }
        noteFailedAttempt()
        teardown()
        guard isForeground else {
            setState(.paused)
            return
        }
        if manualOnce {
            manualOnce = false
            setState(.disconnected(reason: reason))
            return
        }
        let delay = DeckConnection.retryDelay(attempt: attempt, factor: jitter(), maxDelay: timing.maxBackoff)
        attempt += 1
        let retryGen = generation
        setState(.waitingRetry(seconds: Int(delay.rounded()), reason: reason))
        // teardown() ya canceló cualquier otro: este es el único vivo.
        reconnectTimer = clock.schedule(after: delay) { [weak self] in
            guard let self = self, self.generation == retryGen else { return }
            self.reconnectTimer = nil
            self.startAttempt(respectFloor: true)
        }
    }

    // MARK: - Espejo de pantalla

    private func sendIfConnected(_ json: [String: Any]) -> Bool {
        guard case .connected = state, let transport = transport,
              let frame = try? FrameCodec.encode(json: json) else { return false }
        transport.send(frame)
        return true
    }

    private func doStartScreen(monitor: Int, video: ScreenVideoRequest?) {
        guard sendIfConnected(Messages.screenStart(monitor: monitor, video: video)) else {
            screenWanted = false
            deliverScreen(.inactive(error: "offline"))
            return
        }
        screenWanted = true
        // Con video se muestra la latencia: hace falta una medida fresca del reloj del servidor.
        if video != nil { sendClockProbe() }
    }

    private func doResyncScreen() {
        guard screenWanted else { return }
        _ = sendIfConnected(Messages.screenResync)
    }

    /// Un ping suelto, sin plazo de respuesta: solo para medir el reloj.
    private func sendClockProbe() {
        if sendIfConnected(Messages.ping) {
            pingSentAt.append(clock.now)
        }
    }

    /// Los pongs llegan en el orden de los pings: este es del más viejo sin responder.
    private func estimateClock(serverTime: Int?) {
        guard !pingSentAt.isEmpty else { return }
        let sentAt = pingSentAt.removeFirst()
        guard let serverTime = serverTime, case .connected = state else { return }
        // El servidor leyó su reloj más o menos a mitad del viaje de ida y vuelta.
        let midpoint = (sentAt + clock.now) / 2
        let offsetMs = Double(serverTime) - midpoint * 1000
        deliver { [weak self] in
            guard let self = self else { return }
            self.screenDelegate?.connection(self, didEstimateServerClockOffset: offsetMs)
        }
    }

    private func doStopScreen() {
        screenWanted = false
        _ = sendIfConnected(Messages.screenStop)
    }

    private func doRequestMonitors(refresh: Bool) {
        guard sendIfConnected(Messages.screenList(refresh: refresh)) else {
            deliver { [weak self] in
                guard let self = self else { return }
                self.screenDelegate?.connection(self, didReceive: [], error: "offline")
            }
            return
        }
    }

    private func deliverScreen(_ screen: ScreenState) {
        deliver { [weak self] in
            guard let self = self else { return }
            self.screenDelegate?.connection(self, didReceive: screen)
        }
    }

    // MARK: - Ping

    private func schedulePing(gen: Int) {
        pingTimer = clock.schedule(after: timing.ping) { [weak self] in
            self?.sendPing(gen: gen)
        }
    }

    private func sendPing(gen: Int) {
        guard gen == generation, case .connected = state, let transport = transport else { return }
        if let frame = try? FrameCodec.encode(json: Messages.ping) {
            transport.send(frame)
            pingSentAt.append(clock.now)
        }
        if pongTimer == nil {
            pongTimer = clock.schedule(after: timing.pongTimeout) { [weak self] in
                self?.fail(gen: gen, reason: "El servidor no responde")
            }
        }
        schedulePing(gen: gen)
    }

    // MARK: - Press

    private func doPress(id: String) {
        guard case .connected = state,
              let transport = transport,
              let frame = try? FrameCodec.encode(json: Messages.press(id: id)) else {
            // No se encola: un atajo que se dispara minutos después es peor que un error.
            deliverPress(id: id, outcome: .failed("Sin conexión"))
            return
        }
        transport.send(frame)
        pressSeq += 1
        let seq = pressSeq
        let timer = pressTimer(id: id, seq: seq, after: timing.pressTimeout)
        pendingPresses[id, default: []].append(PendingPress(seq: seq, timer: timer, progress: nil))
    }

    private func pressTimer(id: String, seq: Int, after seconds: TimeInterval) -> Cancellable {
        return clock.schedule(after: seconds) { [weak self] in
            self?.pressTimedOut(id: id, seq: seq)
        }
    }

    /// El avance es de la pulsación más vieja de ese id (la que está corriendo).
    /// Su plazo vuelve a empezar, más lo que dure la espera anunciada.
    private func advancePress(id: String, step: Int, total: Int, waitMs: Int) {
        guard var list = pendingPresses[id], var running = list.first else { return }
        running.timer.cancel()
        running.timer = pressTimer(id: id, seq: running.seq,
                                   after: timing.pressTimeout + TimeInterval(waitMs) / 1000)
        running.progress = (step, total)
        list[0] = running
        pendingPresses[id] = list
        deliver { [weak self] in
            guard let self = self else { return }
            self.delegate?.connection(self, press: id, step: step, of: total)
        }
    }

    private func pressTimedOut(id: String, seq: Int) {
        guard var list = pendingPresses[id], let index = list.firstIndex(where: { $0.seq == seq }) else { return }
        list.remove(at: index)
        pendingPresses[id] = list.isEmpty ? nil : list
        deliverPress(id: id, outcome: .failed("Sin respuesta"))
    }

    private func resolvePress(id: String?, ok: Bool, error: String?) {
        guard let id = id, var list = pendingPresses[id], !list.isEmpty else { return }
        // "busy" rechaza a la pulsación recién llegada, no a la multi que sigue corriendo.
        let entry = error == "busy" ? list.removeLast() : list.removeFirst()
        entry.timer.cancel()
        pendingPresses[id] = list.isEmpty ? nil : list
        var reason = Messages.pressErrorText(error)
        if let progress = entry.progress {
            reason = "Paso \(progress.step)/\(progress.total): \(reason)"
        }
        deliverPress(id: id, outcome: ok ? .ok : .failed(reason))
    }

    private func failAllPresses(_ reason: String) {
        let pending = pendingPresses
        pendingPresses = [:]
        for (id, list) in pending {
            for entry in list {
                entry.timer.cancel()
                deliverPress(id: id, outcome: .failed(reason))
            }
        }
    }

    // MARK: - Hacia la UI

    private func setState(_ newState: ConnectionState) {
        guard newState != state else { return }
        state = newState
        deliver { [weak self] in
            guard let self = self else { return }
            self.delegate?.connection(self, didChange: newState)
            self.screenDelegate?.connection(self, screenDidChange: newState)
            self.iconDelegate?.connection(self, iconsDidChange: newState)
            self.metricsDelegate?.connection(self, metricsDidChange: newState)
        }
    }

    private func deliverProfiles(_ profiles: [DeckProfile]) {
        let hashes = DeckConnection.iconImageHashes(in: profiles)
        deliver { [weak self] in
            guard let self = self else { return }
            self.delegate?.connection(self, didReceive: profiles)
            self.iconDelegate?.connection(self, wantsIconImages: hashes)
        }
    }

    /// Hashes de imagen de botones y carpetas (también dentro de carpetas), en
    /// orden y sin repetir. `Messages` ya descartó los mal formados.
    static func iconImageHashes(in profiles: [DeckProfile]) -> [String] {
        var seen = Set<String>()
        var list: [String] = []
        func visit(_ buttons: [DeckButton]) {
            for button in buttons {
                if let hash = button.iconImage, seen.insert(hash).inserted {
                    list.append(hash)
                }
                if case .folder(let children) = button.kind {
                    visit(children)
                }
            }
        }
        profiles.forEach { visit($0.buttons) }
        return list
    }

    private func deliverPress(id: String, outcome: PressOutcome) {
        deliver { [weak self] in
            guard let self = self else { return }
            self.delegate?.connection(self, press: id, finished: outcome)
        }
    }
}

extension DeckConnection: IconImageRequesting, MetricsSending {}

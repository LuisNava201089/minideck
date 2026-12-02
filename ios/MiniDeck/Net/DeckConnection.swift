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
    }

    static func backoffDelay(attempt: Int, maxDelay: Int = 30) -> Int {
        let exponent = min(Swift.max(attempt, 0), 5)
        return min(maxDelay, 1 << exponent)
    }

    let queue: DispatchQueue
    /// Se asigna y se lee en el hilo de `deliver` (main en la app).
    weak var delegate: DeckConnectionDelegate?

    private let clock: Clock
    private let version: String
    private let timing: Timing
    private let tokenProvider: (UUID) -> String?
    private let makeTransport: (String, UInt16, DispatchQueue) -> Transport
    private let deliver: (@escaping () -> Void) -> Void

    // Estado: solo se toca en `queue`.
    private(set) var state: ConnectionState = .idle
    private var target: ConnectionTarget?
    private var transport: Transport?
    private var parser = FrameParser()
    private var generation = 0
    private var attempt = 0
    private var manualOnce = false
    private var isForeground = true
    private var pendingHello: Data?
    /// Cuándo se cerró el último transporte (según `clock`).
    private var closedAt: TimeInterval?

    private var openTimer: Cancellable?
    private var retryTimer: Cancellable?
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
         deliver: ((@escaping () -> Void) -> Void)? = nil) {
        self.queue = queue
        self.clock = clock ?? DispatchClock(queue: queue)
        self.version = version
        self.timing = timing
        self.tokenProvider = tokenProvider
        self.makeTransport = makeTransport ?? { host, port, q in NWTransport(host: host, port: port, queue: q) }
        self.deliver = deliver ?? { DispatchQueue.main.async(execute: $0) }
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

    func enterForeground() {
        queue.async { [weak self] in self?.doEnterForeground() }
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
        target = newTarget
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
        startAttempt()
    }

    private func doConnect() {
        guard target != nil, isForeground, !isActive else { return }
        if state == .authRejected { return } // solo con retryManually o editando el equipo
        attempt = 0
        startAttempt()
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
        startAttempt()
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
            startAttempt()
        }
    }

    private func startAttempt() {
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
        let wait = closedAt.map { $0 + timing.reopenDelay - clock.now } ?? 0
        guard wait > 0 else {
            openTransport(target, hello: hello, gen: gen)
            return
        }
        openTimer = clock.schedule(after: wait) { [weak self] in
            guard let self = self, self.generation == gen else { return }
            self.openTimer = nil
            self.openTransport(target, hello: hello, gen: gen)
        }
    }

    private func openTransport(_ target: ConnectionTarget, hello: Data, gen: Int) {
        pendingHello = hello
        parser = FrameParser()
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
        cancelTimers()
        failAllPresses("Conexión perdida")
    }

    private func cancelTimers() {
        openTimer?.cancel(); openTimer = nil
        retryTimer?.cancel(); retryTimer = nil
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
                let payload: Data?
                do {
                    payload = try parser.next()
                } catch {
                    fail(gen: gen, reason: "El servidor mandó datos inválidos")
                    return
                }
                guard let frame = payload else { return }
                guard let message = try? Messages.decode(frame) else { continue }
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
        case .pong:
            pongTimer?.cancel(); pongTimer = nil
        case .error(let code, _):
            switch code {
            case "auth_failed":
                rejectAuth()
            case "idle_timeout":
                fail(gen: gen, reason: "El servidor cerró por inactividad")
            default:
                if state == .handshaking {
                    fail(gen: gen, reason: "Error del servidor al autenticar")
                }
            }
        case .unknown, .paired:
            break
        }
    }

    private func rejectAuth() {
        teardown()
        attempt = 0
        manualOnce = false
        setState(.authRejected)
    }

    private func fail(gen: Int, reason: String) {
        guard gen == generation else { return }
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
        let delay = DeckConnection.backoffDelay(attempt: attempt, maxDelay: timing.maxBackoff)
        attempt += 1
        let retryGen = generation
        setState(.waitingRetry(seconds: delay, reason: reason))
        retryTimer = clock.schedule(after: TimeInterval(delay)) { [weak self] in
            guard let self = self, self.generation == retryGen else { return }
            self.startAttempt()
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
        }
    }

    private func deliverProfiles(_ profiles: [DeckProfile]) {
        deliver { [weak self] in
            guard let self = self else { return }
            self.delegate?.connection(self, didReceive: profiles)
        }
    }

    private func deliverPress(id: String, outcome: PressOutcome) {
        deliver { [weak self] in
            guard let self = self else { return }
            self.delegate?.connection(self, press: id, finished: outcome)
        }
    }
}

import Foundation
import UIKit
@testable import MiniDeck

// MARK: - Reloj manual

final class FakeClock: Clock {
    private(set) var now: TimeInterval = 0
    private var nextID = 0
    private var scheduled: [Int: (at: TimeInterval, block: () -> Void)] = [:]

    /// Timers vivos (programados y sin cancelar ni disparar).
    var pendingCount: Int { return scheduled.count }

    func schedule(after seconds: TimeInterval, _ block: @escaping () -> Void) -> Cancellable {
        nextID += 1
        scheduled[nextID] = (now + seconds, block)
        return FakeTimerToken(clock: self, id: nextID)
    }

    func cancel(id: Int) {
        scheduled.removeValue(forKey: id)
    }

    /// Avanza el tiempo disparando en orden los timers que vencen.
    func advance(by delta: TimeInterval) {
        let end = now + delta
        while true {
            let due = scheduled.filter { $0.value.at <= end }
            guard let next = due.min(by: { a, b in
                a.value.at < b.value.at || (a.value.at == b.value.at && a.key < b.key)
            }) else { break }
            scheduled.removeValue(forKey: next.key)
            now = next.value.at
            next.value.block()
        }
        now = end
    }
}

final class FakeTimerToken: Cancellable {
    private weak var clock: FakeClock?
    private let id: Int

    init(clock: FakeClock, id: Int) {
        self.clock = clock
        self.id = id
    }

    func cancel() {
        clock?.cancel(id: id)
    }
}

// MARK: - Transporte falso

final class FakeTransport: Transport {
    var onEvent: ((TransportEvent) -> Void)?
    let host: String
    let port: UInt16
    private(set) var started = false
    private(set) var cancelled = false
    private(set) var sent: [Data] = []
    /// Handler tal como estaba al arrancar: simula un callback de red que ya estaba en vuelo.
    private var handlerAtStart: ((TransportEvent) -> Void)?

    init(host: String, port: UInt16) {
        self.host = host
        self.port = port
    }

    func start() {
        started = true
        handlerAtStart = onEvent
    }

    func send(_ data: Data) {
        sent.append(data)
    }

    func cancel() {
        cancelled = true
    }

    func emit(_ event: TransportEvent) {
        onEvent?(event)
    }

    /// Entrega un evento aunque la conexión ya haya soltado el handler.
    func emitStale(_ event: TransportEvent) {
        handlerAtStart?(event)
    }

    var sentJSON: [[String: Any]] {
        return sent.compactMap { frame in
            let parser = FrameParser()
            parser.push(frame)
            guard let payload = (try? parser.next()) ?? nil else { return nil }
            return (try? JSONSerialization.jsonObject(with: payload, options: [])) as? [String: Any]
        }
    }

    var sentTypes: [String] {
        return sentJSON.compactMap { $0["type"] as? String }
    }
}

final class FakeFactory {
    private(set) var made: [FakeTransport] = []

    func make(host: String, port: UInt16) -> Transport {
        let transport = FakeTransport(host: host, port: port)
        made.append(transport)
        return transport
    }
}

// MARK: - Delegate que registra todo

final class Recorder: DeckConnectionDelegate {
    var states: [ConnectionState] = []
    var buttons: [[DeckButton]] = []
    var presses: [(id: String, outcome: PressOutcome)] = []

    func connection(_ connection: DeckConnection, didChange state: ConnectionState) {
        states.append(state)
    }

    /// Avances de multi recibidos, como "id paso/total".
    var steps: [String] = []

    /// De cada welcome se guardan los botones del primer perfil.
    func connection(_ connection: DeckConnection, didReceive profiles: [DeckProfile]) {
        buttons.append(profiles.first?.buttons ?? [])
    }

    func connection(_ connection: DeckConnection, press id: String, step: Int, of total: Int) {
        steps.append("\(id) \(step)/\(total)")
    }

    func connection(_ connection: DeckConnection, press id: String, finished outcome: PressOutcome) {
        presses.append((id, outcome))
    }

    var micStates: [Bool?] = []

    func connection(_ connection: DeckConnection, didReceiveMicMuted muted: Bool?) {
        micStates.append(muted)
    }

    var obsStates: [ObsState] = []

    func connection(_ connection: DeckConnection, didReceive obs: ObsState) {
        obsStates.append(obs)
    }
}

final class TokenBox {
    var tokens: [UUID: String] = [:]
}

func serverFrame(_ json: [String: Any]) -> Data {
    return try! FrameCodec.encode(json: json)
}

let sampleButtons: [[String: Any]] = [
    ["id": "copiar", "label": "Copiar", "color": "#3B82F6"],
    ["id": "pegar", "label": "Pegar", "color": "#22C55E"]
]

func welcomeFrame(host: String = "equipo-prueba", buttons: [[String: Any]] = sampleButtons) -> Data {
    return serverFrame(["type": "welcome", "host": host, "buttons": buttons])
}

/// DeckConnection con reloj, transporte y entrega falsos. Todo lo que toca el
/// estado pasa por `queue.sync`, igual que en la app pasa por la cola de conexión.
final class Harness {
    static let deviceA = ConnectionTarget(deviceID: UUID(), host: "127.0.0.1", port: 47800)
    static let deviceB = ConnectionTarget(deviceID: UUID(), host: "127.0.0.2", port: 47801)

    let queue: DispatchQueue
    let clock: FakeClock
    let factory: FakeFactory
    let tokenBox: TokenBox
    let recorder: Recorder
    let conn: DeckConnection

    /// `jitter`: factor fijo del backoff (en la app es al azar entre 0,8 y 1,2).
    init(jitter: Double = 1.0) {
        let queue = DispatchQueue(label: "test.deck")
        let clock = FakeClock()
        let factory = FakeFactory()
        let box = TokenBox()
        box.tokens[Harness.deviceA.deviceID] = "test-token-a"
        box.tokens[Harness.deviceB.deviceID] = "test-token-b"
        let recorder = Recorder()
        let conn = DeckConnection(
            queue: queue,
            clock: clock,
            version: "0.2.0",
            tokenProvider: { box.tokens[$0] },
            makeTransport: { host, port, _ in factory.make(host: host, port: port) },
            deliver: { $0() },
            jitter: { jitter })
        conn.delegate = recorder
        self.queue = queue
        self.clock = clock
        self.factory = factory
        self.tokenBox = box
        self.recorder = recorder
        self.conn = conn
    }

    func drain() {
        queue.sync {}
    }

    var state: ConnectionState {
        return queue.sync { conn.state }
    }

    var pendingTimers: Int {
        return queue.sync { clock.pendingCount }
    }

    var madeCount: Int {
        return queue.sync { factory.made.count }
    }

    var last: FakeTransport {
        return queue.sync { factory.made.last! }
    }

    var presses: [(id: String, outcome: PressOutcome)] {
        return queue.sync { recorder.presses }
    }

    func advance(_ seconds: TimeInterval) {
        queue.sync { clock.advance(by: seconds) }
    }

    /// Deja pasar la espera entre cerrar una conexión y abrir la siguiente.
    func reopen() {
        advance(0.05)
    }

    func emit(_ transport: FakeTransport, _ event: TransportEvent) {
        queue.sync { transport.emit(event) }
    }

    func sent(_ transport: FakeTransport) -> [[String: Any]] {
        return queue.sync { transport.sentJSON }
    }

    func sentTypes(_ transport: FakeTransport) -> [String] {
        return queue.sync { transport.sentTypes }
    }

    /// Elige el equipo y completa ready + welcome.
    @discardableResult
    func connectToWelcome(_ target: ConnectionTarget = Harness.deviceA) -> FakeTransport {
        conn.setTarget(target)
        drain()
        let transport = last
        emit(transport, .ready)
        emit(transport, .data(welcomeFrame()))
        return transport
    }
}

func retrySeconds(_ state: ConnectionState) -> Int? {
    if case .waitingRetry(let seconds, _) = state { return seconds }
    return nil
}

// MARK: - Brillo y Keychain falsos

final class FakeScreen: BrightnessProvider {
    var brightness: CGFloat

    init(_ value: CGFloat) {
        brightness = value
    }
}

final class FakeTokenStore: TokenStore {
    var tokens: [UUID: String] = [:]
    var failDeleteAll = false
    private(set) var deleteAllCalls = 0
    private(set) var lastKeep: Set<UUID> = []

    func token(for id: UUID) -> String? {
        return tokens[id]
    }

    func setToken(_ token: String, for id: UUID) -> Bool {
        tokens[id] = token
        return true
    }

    func deleteToken(for id: UUID) -> Bool {
        tokens[id] = nil
        return true
    }

    func deleteAll(except keep: Set<UUID>) -> Bool {
        deleteAllCalls += 1
        lastKeep = keep
        if failDeleteAll { return false }
        tokens = tokens.filter { keep.contains($0.key) }
        return true
    }
}

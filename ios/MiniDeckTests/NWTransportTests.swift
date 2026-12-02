import XCTest
import Network
@testable import MiniDeck

/// Servidor mínimo en localhost que habla el protocolo. Solo para pruebas.
final class MiniServer {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "test.server")
    private var connections: [NWConnection] = []
    private let expectedToken: String

    init(expectedToken: String) throws {
        self.expectedToken = expectedToken
        listener = try NWListener(using: .tcp, on: .any)
    }

    func start(onReady: @escaping (UInt16) -> Void) {
        listener.stateUpdateHandler = { [weak self] state in
            if case .ready = state, let port = self?.listener.port {
                onReady(port.rawValue)
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            self?.accept(connection)
        }
        listener.start(queue: queue)
    }

    func stop() {
        listener.cancel()
        connections.forEach { $0.cancel() }
    }

    private func accept(_ connection: NWConnection) {
        connections.append(connection)
        connection.start(queue: queue)
        receive(connection, parser: FrameParser())
    }

    private func receive(_ connection: NWConnection, parser: FrameParser) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self = self else { return }
            if let data = data {
                parser.push(data)
                while let payload = try? parser.next() {
                    self.handle(payload, on: connection)
                }
            }
            if isComplete || error != nil { return }
            self.receive(connection, parser: parser)
        }
    }

    private func handle(_ payload: Data, on connection: NWConnection) {
        guard let json = (try? JSONSerialization.jsonObject(with: payload, options: [])) as? [String: Any],
              let type = json["type"] as? String else { return }
        let reply: [String: Any]
        switch type {
        case "hello":
            if json["token"] as? String == expectedToken {
                reply = ["type": "welcome", "host": "servidor-prueba", "buttons": sampleButtons]
            } else {
                reply = ["type": "error", "error": "auth_failed"]
            }
        case "press":
            reply = ["type": "result", "id": json["id"] as? String ?? "", "ok": true]
        case "ping":
            reply = ["type": "pong"]
        default:
            return
        }
        connection.send(content: serverFrame(reply), completion: .contentProcessed { _ in })
    }
}

final class NWTransportTests: XCTestCase {

    private final class Delegate: DeckConnectionDelegate {
        var onState: ((ConnectionState) -> Void)?
        var onButtons: (([DeckButton]) -> Void)?
        var onPress: ((String, PressOutcome) -> Void)?
        func connection(_ connection: DeckConnection, didChange state: ConnectionState) { onState?(state) }
        func connection(_ connection: DeckConnection, didReceive profiles: [DeckProfile]) { onButtons?(profiles.first?.buttons ?? []) }
        func connection(_ connection: DeckConnection, press id: String, finished outcome: PressOutcome) { onPress?(id, outcome) }
    }

    private func startServer(token: String) throws -> (MiniServer, UInt16) {
        let server = try MiniServer(expectedToken: token)
        let ready = expectation(description: "listener listo")
        var port: UInt16 = 0
        server.start { p in
            port = p
            ready.fulfill()
        }
        wait(for: [ready], timeout: 10)
        return (server, port)
    }

    /// hello → welcome → press → result con NWConnection real, UI en main.
    func testSmokeAgainstLocalServer() throws {
        let (server, port) = try startServer(token: "test-token")
        defer { server.stop() }

        let delegate = Delegate()
        let connected = expectation(description: "conectado")
        let gotButtons = expectation(description: "botones")
        let pressed = expectation(description: "press ok")
        delegate.onState = { state in
            XCTAssertTrue(Thread.isMainThread)
            if case .connected = state { connected.fulfill() }
        }
        delegate.onButtons = { buttons in
            XCTAssertEqual(buttons.map { $0.id }, ["copiar", "pegar"])
            gotButtons.fulfill()
        }
        delegate.onPress = { id, outcome in
            XCTAssertEqual(id, "copiar")
            XCTAssertEqual(outcome, .ok)
            pressed.fulfill()
        }

        let conn = DeckConnection(queue: DispatchQueue(label: "test.nw"), version: "0.2.0",
                                  tokenProvider: { _ in "test-token" })
        conn.delegate = delegate
        conn.setTarget(ConnectionTarget(deviceID: UUID(), host: "127.0.0.1", port: port))
        wait(for: [connected, gotButtons], timeout: 10)
        conn.press(id: "copiar")
        wait(for: [pressed], timeout: 10)
        conn.setTarget(nil)
    }

    func testWrongTokenEndsInAuthRejected() throws {
        let (server, port) = try startServer(token: "test-token")
        defer { server.stop() }

        let delegate = Delegate()
        let rejected = expectation(description: "rechazado")
        delegate.onState = { state in
            if state == .authRejected { rejected.fulfill() }
        }
        let conn = DeckConnection(queue: DispatchQueue(label: "test.nw.auth"), version: "0.2.0",
                                  tokenProvider: { _ in "otro-token" })
        conn.delegate = delegate
        conn.setTarget(ConnectionTarget(deviceID: UUID(), host: "127.0.0.1", port: port))
        wait(for: [rejected], timeout: 10)
        conn.setTarget(nil)
    }

    /// Retain cycle: NWTransport se libera tras cancelar (los handlers lo capturan débil).
    func testNWTransportIsReleasedAfterCancel() throws {
        let (server, port) = try startServer(token: "test-token")
        defer { server.stop() }

        let queue = DispatchQueue(label: "test.nw.leak")
        weak var weakTransport: NWTransport?
        let ready = expectation(description: "ready")
        autoreleasepool {
            let transport = NWTransport(host: "127.0.0.1", port: port, queue: queue)
            weakTransport = transport
            transport.onEvent = { event in
                if case .ready = event { ready.fulfill() }
            }
            queue.sync { transport.start() }
            wait(for: [ready], timeout: 10)
            queue.sync { transport.cancel() }
        }
        // Network.framework entrega el cierre de forma asíncrona: se espera un
        // poco. Un ciclo de retención real nunca liberaría el objeto.
        let deadline = Date().addingTimeInterval(3)
        while weakTransport != nil && Date() < deadline {
            queue.sync {}
            RunLoop.current.run(until: Date().addingTimeInterval(0.05))
        }
        XCTAssertNil(weakTransport)
    }
}

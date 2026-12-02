import XCTest
@testable import MiniDeck

/// PairingClient con reloj y transporte falsos. La entrega es síncrona en la
/// cola de la conexión; `queue.sync` deja todo procesado.
final class PairingHarness {
    let queue = DispatchQueue(label: "test.pairing")
    let clock = FakeClock()
    let factory = FakeFactory()
    let client: PairingClient
    private(set) var results: [Result<String, PairingError>] = []

    init(timeout: TimeInterval = 8) {
        let factory = self.factory
        client = PairingClient(queue: queue, clock: clock, version: "0.3.0", timeout: timeout,
                               makeTransport: { host, port, _ in factory.make(host: host, port: port) },
                               deliver: { $0() })
    }

    func start(code: String = "123456") {
        client.start(host: "127.0.0.1", port: 47800, code: code) { [weak self] in self?.results.append($0) }
        queue.sync {}
    }

    var transport: FakeTransport { return queue.sync { factory.made.last! } }

    func emit(_ event: TransportEvent) {
        let transport = self.transport
        queue.sync { transport.emit(event) }
    }

    func advance(_ seconds: TimeInterval) {
        queue.sync { clock.advance(by: seconds) }
    }

    var sent: [[String: Any]] { let t = transport; return queue.sync { t.sentJSON } }
    var all: [Result<String, PairingError>] { return queue.sync { results } }
}

final class PairingMessagesTests: XCTestCase {

    func testPairMessage() {
        let msg = Messages.pair(code: "012345", version: "0.3.0")
        XCTAssertEqual(msg["type"] as? String, "pair")
        XCTAssertEqual(msg["code"] as? String, "012345")
        XCTAssertEqual(msg["client"] as? String, Messages.clientName)
        XCTAssertEqual(msg["version"] as? String, "0.3.0")
        XCTAssertNil(msg["token"])
    }

    func testDecodePairedAndErrorDetail() throws {
        func decode(_ json: [String: Any]) throws -> ServerMessage {
            return try Messages.decode(JSONSerialization.data(withJSONObject: json, options: []))
        }
        XCTAssertEqual(try decode(["type": "paired", "token": "tok", "host": "pc"]), .paired(token: "tok", host: "pc"))
        XCTAssertEqual(try decode(["type": "paired"]), .paired(token: "", host: ""))
        XCTAssertEqual(try decode(["type": "error", "error": "auth_failed", "detail": "pairing_off"]),
                       .error("auth_failed", detail: "pairing_off"))
        XCTAssertEqual(try decode(["type": "error", "error": "auth_failed"]), .error("auth_failed", detail: nil))
    }

    func testPairCodeValidation() {
        XCTAssertTrue(DeviceValidator.isPairCode("000000"))
        XCTAssertTrue(DeviceValidator.isPairCode("987654"))
        for bad in ["", "12345", "1234567", "12345a", "١٢٣٤٥٦", "12 345", "+12345"] {
            XCTAssertFalse(DeviceValidator.isPairCode(bad), bad)
        }
        func ok(_ code: String) -> Bool {
            if case .success = DeviceValidator.validatePairing(name: "PC", host: "127.0.0.1", port: "", code: code) { return true }
            return false
        }
        XCTAssertTrue(ok("123456"))
        XCTAssertTrue(ok(" 123456 "))
        XCTAssertFalse(ok("12345"))
        if case .success = DeviceValidator.validatePairing(name: "", host: "127.0.0.1", port: "", code: "123456") {
            XCTFail("sin nombre no vale")
        }
    }

    func testErrorTexts() {
        XCTAssertEqual(PairingError.wrongCode.message, "Código incorrecto o vencido")
        XCTAssertEqual(PairingError.notInPairingMode.message, "El PC no está en modo emparejamiento: corre npm run pair")
    }
}

final class PairingClientTests: XCTestCase {

    func testHappyPathSendsOnePairAndReturnsToken() {
        let h = PairingHarness()
        h.start(code: "654321")
        XCTAssertTrue(h.transport.started)
        XCTAssertTrue(h.sent.isEmpty, "no manda nada antes de ready")
        h.emit(.ready)
        h.emit(.ready) // un ready repetido no manda un segundo pair
        XCTAssertEqual(h.sent.count, 1)
        XCTAssertEqual(h.sent.first?["type"] as? String, "pair")
        XCTAssertEqual(h.sent.first?["code"] as? String, "654321")
        h.emit(.data(serverFrame(["type": "paired", "token": "test-token-paired", "host": "pc"])))
        h.advance(0.05)
        XCTAssertEqual(h.all, [.success("test-token-paired")])
        XCTAssertTrue(h.transport.cancelled, "corta la conexión de pair")
        XCTAssertEqual(h.queue.sync { h.clock.pendingCount }, 0)
    }

    func testWrongCode() {
        let h = PairingHarness()
        h.start()
        h.emit(.ready)
        h.emit(.data(serverFrame(["type": "error", "error": "auth_failed"])))
        XCTAssertEqual(h.all, [.failure(.wrongCode)])
    }

    func testNotInPairingMode() {
        let h = PairingHarness()
        h.start()
        h.emit(.ready)
        h.emit(.data(serverFrame(["type": "error", "error": "auth_failed", "detail": "pairing_off"])))
        XCTAssertEqual(h.all, [.failure(.notInPairingMode)])
    }

    func testClosedWithoutAnswer() {
        let h = PairingHarness()
        h.start()
        h.emit(.ready)
        h.emit(.closed("El servidor cortó la conexión"))
        XCTAssertEqual(h.all, [.failure(.network("El servidor cortó la conexión"))])
    }

    func testTimeout() {
        let h = PairingHarness(timeout: 8)
        h.start()
        h.emit(.ready)
        h.advance(7.9)
        XCTAssertTrue(h.all.isEmpty)
        h.advance(0.2)
        XCTAssertEqual(h.all, [.failure(.timeout)])
        XCTAssertTrue(h.transport.cancelled)
    }

    func testBadResponses() {
        for frame in [serverFrame(["type": "paired", "host": "pc"]),
                      serverFrame(["type": "welcome", "host": "pc", "buttons": []]),
                      serverFrame(["type": "error", "error": "bad_frame"]),
                      Data([0x01, 0x00, 0x00, 0x00, 0x01, 0x7B])] { // JSON roto
            let h = PairingHarness()
            h.start()
            h.emit(.ready)
            h.emit(.data(frame))
            XCTAssertEqual(h.all, [.failure(.badResponse)])
        }
    }

    func testOnlyFirstAnswerCounts() {
        let h = PairingHarness()
        h.start()
        h.emit(.ready)
        var both = serverFrame(["type": "error", "error": "auth_failed"])
        both.append(serverFrame(["type": "paired", "token": "x", "host": "pc"]))
        h.emit(.data(both))
        h.emit(.closed("cerrado"))
        h.advance(30)
        XCTAssertEqual(h.all, [.failure(.wrongCode)])
    }

    func testCancelNeverCompletes() {
        let h = PairingHarness()
        h.start()
        h.emit(.ready)
        h.client.cancel()
        h.queue.sync {}
        h.emit(.data(serverFrame(["type": "paired", "token": "x", "host": "pc"])))
        h.advance(30)
        XCTAssertTrue(h.all.isEmpty)
        XCTAssertTrue(h.transport.cancelled)
    }

    func testSecondStartIgnored() {
        let h = PairingHarness()
        h.start()
        h.start()
        XCTAssertEqual(h.queue.sync { h.factory.made.count }, 1)
    }
}

/// Flujo completo: "Agregar equipo" con código → token al Keychain (falso) →
/// la conexión normal manda hello con ese token.
final class DevicePairingFlowTests: XCTestCase {
    private var defaults: UserDefaults!
    private let suite = "test.pairing.flow"

    override func setUp() {
        super.setUp()
        UserDefaults().removePersistentDomain(forName: suite)
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    private func valid() -> DeviceValidator.Valid {
        guard case .success(let v) = DeviceValidator.validatePairing(name: "PC", host: "127.0.0.1", port: "", code: "123456") else {
            fatalError("datos de prueba inválidos")
        }
        return v
    }

    func testPairThenHelloWithStoredToken() {
        let store = DeviceStore(defaults: defaults)
        let tokens = FakeTokenStore()
        let h = PairingHarness()
        let flow = DevicePairing(store: store, tokens: tokens, makeClient: { h.client })
        var outcome: Result<Device, DevicePairing.Failure>?
        flow.pair(valid(), code: "123456") { outcome = $0 }
        h.queue.sync {}
        h.emit(.ready)
        XCTAssertEqual(h.sent.first?["type"] as? String, "pair")
        h.emit(.data(serverFrame(["type": "paired", "token": "test-token-flow", "host": "pc"])))
        h.advance(0.05)

        guard case .success(let device)? = outcome else { return XCTFail("se esperaba éxito: \(String(describing: outcome))") }
        XCTAssertEqual(device.port, DeviceStore.defaultPort)
        XCTAssertEqual(tokens.tokens[device.id], "test-token-flow")
        XCTAssertEqual(store.devices, [device])
        XCTAssertEqual(store.selectedID, device.id)
        let raw = defaults.data(forKey: DeviceStore.devicesKey) ?? Data()
        XCTAssertFalse(String(data: raw, encoding: .utf8)!.contains("test-token-flow"), "el token no va a la lista")

        // Conexión normal con el token guardado.
        let conn = Harness()
        conn.tokenBox.tokens[device.id] = tokens.token(for: device.id)
        conn.conn.setTarget(ConnectionTarget(deviceID: device.id, host: device.host, port: UInt16(device.port)))
        conn.drain()
        conn.emit(conn.last, .ready)
        let hello = conn.sent(conn.last).first
        XCTAssertEqual(hello?["type"] as? String, "hello")
        XCTAssertEqual(hello?["token"] as? String, "test-token-flow")
        conn.emit(conn.last, .data(welcomeFrame()))
        XCTAssertEqual(conn.state, .connected(host: "equipo-prueba"))
    }

    func testFailureSavesNothing() {
        for (frame, expected) in [
            (serverFrame(["type": "error", "error": "auth_failed"]), PairingError.wrongCode),
            (serverFrame(["type": "error", "error": "auth_failed", "detail": "pairing_off"]), PairingError.notInPairingMode),
        ] {
            let store = DeviceStore(defaults: defaults)
            let tokens = FakeTokenStore()
            let h = PairingHarness()
            let flow = DevicePairing(store: store, tokens: tokens, makeClient: { h.client })
            var outcome: Result<Device, DevicePairing.Failure>?
            flow.pair(valid(), code: "123456") { outcome = $0 }
            h.queue.sync {}
            h.emit(.ready)
            h.emit(.data(frame))
            XCTAssertEqual(outcome, .failure(.pairing(expected)))
            XCTAssertEqual(store.devices, [])
            XCTAssertNil(store.selectedID)
            XCTAssertTrue(tokens.tokens.isEmpty)
        }
    }

    func testKeychainFailureSavesNoDevice() {
        final class BrokenTokens: TokenStore {
            func token(for id: UUID) -> String? { return nil }
            func setToken(_ token: String, for id: UUID) -> Bool { return false }
            func deleteToken(for id: UUID) -> Bool { return true }
            func deleteAll(except keep: Set<UUID>) -> Bool { return true }
        }
        let store = DeviceStore(defaults: defaults)
        let h = PairingHarness()
        let flow = DevicePairing(store: store, tokens: BrokenTokens(), makeClient: { h.client })
        var outcome: Result<Device, DevicePairing.Failure>?
        flow.pair(valid(), code: "123456") { outcome = $0 }
        h.queue.sync {}
        h.emit(.ready)
        h.emit(.data(serverFrame(["type": "paired", "token": "t", "host": "pc"])))
        h.advance(0.05)
        XCTAssertEqual(outcome, .failure(.keychain))
        XCTAssertEqual(store.devices, [])
    }

    func testCancelledFlowNeverCompletes() {
        let store = DeviceStore(defaults: defaults)
        let tokens = FakeTokenStore()
        let h = PairingHarness()
        let flow = DevicePairing(store: store, tokens: tokens, makeClient: { h.client })
        var called = false
        flow.pair(valid(), code: "123456") { _ in called = true }
        h.queue.sync {}
        h.emit(.ready)
        flow.cancel()
        h.queue.sync {}
        h.emit(.data(serverFrame(["type": "paired", "token": "t", "host": "pc"])))
        XCTAssertFalse(called)
        XCTAssertTrue(tokens.tokens.isEmpty)
    }
}

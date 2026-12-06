import XCTest
import UIKit
@testable import MiniDeck

/// Token rechazado en la Botonera: se pide volver a emparejar y no se ofrece
/// reintentar (cada intento con un token malo suma un fallo en el servidor).
final class AuthRejectedDeckTests: XCTestCase {
    private let suite = "test.authrejected"
    private var defaults: UserDefaults!
    private var conn: DeckConnection!
    private var deck: DeckViewController!

    override func setUp() {
        super.setUp()
        UserDefaults().removePersistentDomain(forName: suite)
        defaults = UserDefaults(suiteName: suite)
        conn = DeckConnection(queue: DispatchQueue(label: "test.authrejected.conn"), version: "0", tokenProvider: { _ in nil })
        deck = DeckViewController(store: DeviceStore(defaults: defaults), tokens: FakeTokenStore(),
                                  brightness: BrightnessController(screen: FakeScreen(0.5)), connection: conn)
        deck.loadViewIfNeeded()
    }

    override func tearDown() {
        deck = nil
        conn = nil
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    func testRejectedTokenAsksToPairAgainWithoutRetry() {
        deck.connection(conn, didChange: .authRejected)
        XCTAssertEqual(deck.statusLabel.text, "Emparejamiento rechazado: vuelve a emparejar")
        XCTAssertFalse(deck.pairButton.isHidden)
        XCTAssertEqual(deck.pairButton.title(for: .normal), "Emparejar")
        XCTAssertTrue(deck.retryButton.isHidden, "nada de reintentar con un token rechazado")
    }

    func testPairButtonOpensPairing() {
        var opened = 0
        deck.onPairRequest = { opened += 1 }
        deck.connection(conn, didChange: .authRejected)
        deck.pairButton.sendActions(for: .touchUpInside)
        XCTAssertEqual(opened, 1)
    }

    func testNetworkDisconnectKeepsRetryAndHidesPair() {
        deck.connection(conn, didChange: .disconnected(reason: "Conexión rechazada"))
        XCTAssertFalse(deck.retryButton.isHidden)
        XCTAssertTrue(deck.pairButton.isHidden)
    }
}

/// Emparejamiento con código: un código malo suma un fallo en el servidor
/// (reject("auth_failed", true)). Un solo envío a la vez y nunca automático.
final class PairingSubmitTests: XCTestCase {
    private let suite = "test.pairing.submit"
    private var defaults: UserDefaults!
    private let queue = DispatchQueue(label: "test.pairing.submit")
    private var clock: FakeClock!
    private var factory: FakeFactory!

    override func setUp() {
        super.setUp()
        UserDefaults().removePersistentDomain(forName: suite)
        defaults = UserDefaults(suiteName: suite)
        clock = FakeClock()
        factory = FakeFactory()
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    private func makeClient() -> PairingClient {
        let factory = self.factory!
        return PairingClient(queue: queue, clock: clock, version: "0.3.0",
                             makeTransport: { host, port, _ in factory.make(host: host, port: port) },
                             deliver: { $0() })
    }

    private var made: Int {
        return queue.sync { factory.made.count }
    }

    private func emit(_ event: TransportEvent) {
        let transport = queue.sync { factory.made.last! }
        queue.sync { transport.emit(event) }
    }

    private func valid() -> DeviceValidator.Valid {
        guard case .success(let v) = DeviceValidator.validatePairing(name: "PC", host: "127.0.0.1", port: "", code: "123456") else {
            fatalError("datos de prueba inválidos")
        }
        return v
    }

    func testSecondCodeWhileSendingIsIgnored() {
        let flow = DevicePairing(store: DeviceStore(defaults: defaults), tokens: FakeTokenStore(),
                                 makeClient: { [unowned self] in self.makeClient() })
        var outcomes: [Result<Device, DevicePairing.Failure>] = []
        XCTAssertTrue(flow.pair(valid(), code: "123456") { outcomes.append($0) })
        queue.sync {}
        XCTAssertTrue(flow.isPairing)
        XCTAssertFalse(flow.pair(valid(), code: "654321") { outcomes.append($0) }, "un envío a la vez")
        queue.sync {}
        XCTAssertEqual(made, 1)

        emit(.ready)
        emit(.data(serverFrame(["type": "error", "error": "auth_failed"])))
        XCTAssertEqual(outcomes, [.failure(.pairing(.wrongCode))])
        XCTAssertFalse(flow.isPairing)

        // Sin reintento automático, aunque pase el tiempo.
        queue.sync { clock.advance(by: 600) }
        XCTAssertEqual(made, 1)

        // Un envío nuevo, a mano, sí se permite.
        XCTAssertTrue(flow.pair(valid(), code: "654321") { outcomes.append($0) })
        queue.sync {}
        XCTAssertEqual(made, 2)
    }

    func testSubmitIsDisabledWhileSending() {
        let list = DevicesViewController(store: DeviceStore(defaults: defaults), tokens: FakeTokenStore(),
                                         makePairingClient: { [unowned self] in self.makeClient() })
        list.loadViewIfNeeded()
        XCTAssertTrue(list.canSubmitPairing)
        list.submitPairing(name: "PC", host: "127.0.0.1", port: "", code: "123456")
        queue.sync {}
        XCTAssertFalse(list.canSubmitPairing, "Emparejar desactivado mientras hay un envío en curso")
        list.submitPairing(name: "PC", host: "127.0.0.1", port: "", code: "654321")
        queue.sync {}
        XCTAssertEqual(made, 1)

        emit(.ready)
        emit(.data(serverFrame(["type": "error", "error": "auth_failed"])))
        XCTAssertTrue(list.canSubmitPairing)
        queue.sync { clock.advance(by: 600) }
        XCTAssertEqual(made, 1, "el emparejamiento no se reintenta solo")
    }
}

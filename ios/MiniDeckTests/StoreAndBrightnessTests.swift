import XCTest
@testable import MiniDeck

final class BrightnessTests: XCTestCase {

    func testDimAndRestore() {
        let screen = FakeScreen(0.8)
        let b = BrightnessController(screen: screen)
        XCTAssertEqual(b.cycle(), .low)
        XCTAssertEqual(screen.brightness, 0.3, accuracy: 0.0001)
        XCTAssertEqual(b.cycle(), .minimum)
        XCTAssertEqual(screen.brightness, 0.1, accuracy: 0.0001)
        XCTAssertEqual(b.cycle(), .normal)
        XCTAssertEqual(screen.brightness, 0.8, accuracy: 0.0001)
    }

    func testRestoreDoesNotOverrideManualChange() {
        let screen = FakeScreen(0.8)
        let b = BrightnessController(screen: screen)
        b.apply(.low)
        screen.brightness = 0.55               // el usuario lo cambió en el Centro de control
        b.restore()
        XCTAssertEqual(screen.brightness, 0.55, accuracy: 0.0001)
        XCTAssertEqual(b.level, .normal)
    }

    func testRestoreWithinTolerance() {
        let screen = FakeScreen(0.8)
        let b = BrightnessController(screen: screen)
        b.apply(.low)
        screen.brightness = 0.309              // iOS puede redondear el valor
        b.restore()
        XCTAssertEqual(screen.brightness, 0.8, accuracy: 0.0001)
    }

    func testJustOutsideToleranceIsRespected() {
        let screen = FakeScreen(0.8)
        let b = BrightnessController(screen: screen)
        b.apply(.low)
        screen.brightness = 0.32
        b.restore()
        XCTAssertEqual(screen.brightness, 0.32, accuracy: 0.0001)
    }

    func testRestoreIsIdempotent() {
        let screen = FakeScreen(0.8)
        let b = BrightnessController(screen: screen)
        b.apply(.minimum)
        b.restore()
        screen.brightness = 0.4
        b.restore()
        XCTAssertEqual(screen.brightness, 0.4, accuracy: 0.0001)
    }

    func testManualChangeBetweenLevelsBecomesNewOriginal() {
        let screen = FakeScreen(0.8)
        let b = BrightnessController(screen: screen)
        b.apply(.low)
        screen.brightness = 0.6
        b.apply(.minimum)
        b.restore()
        XCTAssertEqual(screen.brightness, 0.6, accuracy: 0.0001)
    }
}

final class KeychainCleanupTests: XCTestCase {

    private var defaults: UserDefaults!
    private var suite: String!

    override func setUp() {
        super.setUp()
        suite = "test.cleanup.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    func testFirstLaunchDeletesOrphansAndMarks() {
        let tokens = FakeTokenStore()
        tokens.tokens[UUID()] = "huerfano"
        let store = DeviceStore(defaults: defaults)
        XCTAssertTrue(KeychainLaunchCleanup.run(defaults: defaults, store: store, tokens: tokens))
        XCTAssertTrue(tokens.tokens.isEmpty)
        XCTAssertTrue(defaults.bool(forKey: KeychainLaunchCleanup.didLaunchKey))

        XCTAssertTrue(KeychainLaunchCleanup.run(defaults: defaults, store: store, tokens: tokens))
        XCTAssertEqual(tokens.deleteAllCalls, 1, "con la marca puesta no se vuelve a borrar")
    }

    func testFailedDeleteDoesNotMarkAndRetriesNextLaunch() {
        let tokens = FakeTokenStore()
        tokens.failDeleteAll = true
        let store = DeviceStore(defaults: defaults)
        XCTAssertFalse(KeychainLaunchCleanup.run(defaults: defaults, store: store, tokens: tokens))
        XCTAssertFalse(defaults.bool(forKey: KeychainLaunchCleanup.didLaunchKey))

        tokens.failDeleteAll = false
        XCTAssertTrue(KeychainLaunchCleanup.run(defaults: defaults, store: store, tokens: tokens))
        XCTAssertEqual(tokens.deleteAllCalls, 2)
        XCTAssertTrue(defaults.bool(forKey: KeychainLaunchCleanup.didLaunchKey))
    }

    func testRetryKeepsTokensOfKnownDevices() {
        // La limpieza falló; el usuario agregó un equipo; la siguiente no debe borrarle el token.
        let tokens = FakeTokenStore()
        let store = DeviceStore(defaults: defaults)
        let device = Device(id: UUID(), name: "Equipo A", host: "127.0.0.1", port: 47800)
        store.upsert(device)
        tokens.tokens[device.id] = "test-token"
        tokens.tokens[UUID()] = "huerfano"
        XCTAssertTrue(KeychainLaunchCleanup.run(defaults: defaults, store: store, tokens: tokens))
        XCTAssertEqual(tokens.tokens, [device.id: "test-token"])
    }
}

final class DeviceStoreTests: XCTestCase {

    func testRoundTripWithoutToken() throws {
        let suite = "test.devices.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = DeviceStore(defaults: defaults)
        let a = Device(id: UUID(), name: "Equipo A", host: "127.0.0.1", port: 47800)
        let b = Device(id: UUID(), name: "Equipo B", host: "127.0.0.2", port: 1234)
        store.upsert(a)
        store.upsert(b)
        store.selectedID = a.id
        XCTAssertEqual(store.devices, [a, b])
        XCTAssertEqual(store.selectedDevice, a)

        let raw = try XCTUnwrap(defaults.data(forKey: DeviceStore.devicesKey))
        let text = String(data: raw, encoding: .utf8) ?? ""
        XCTAssertFalse(text.lowercased().contains("token"), "la lista no debe guardar tokens")

        store.remove(id: a.id)
        XCTAssertEqual(store.devices, [b])
        XCTAssertEqual(store.selectedID, b.id)
    }

    func testValidation() {
        func check(_ name: String, _ host: String, _ port: String, _ token: String, isNew: Bool) -> Bool {
            if case .success = DeviceValidator.validate(name: name, host: host, port: port, token: token, isNew: isNew) { return true }
            return false
        }
        XCTAssertTrue(check("Equipo", "127.0.0.1", "47800", "t", isNew: true))
        XCTAssertTrue(check("Equipo", "127.0.0.1", "", "t", isNew: true))       // puerto default
        XCTAssertTrue(check("Equipo", "127.0.0.1", "47800", "", isNew: false))  // token sin cambios
        XCTAssertFalse(check("Equipo", "127.0.0.1", "47800", "", isNew: true))
        XCTAssertFalse(check("", "127.0.0.1", "47800", "t", isNew: true))
        XCTAssertFalse(check("Equipo", "", "47800", "t", isNew: true))
        XCTAssertFalse(check("Equipo", "127.0.0.1 ; rm", "47800", "t", isNew: true))
        XCTAssertFalse(check("Equipo", "127.0.0.1", "0", "t", isNew: true))
        XCTAssertFalse(check("Equipo", "127.0.0.1", "70000", "t", isNew: true))
    }
}

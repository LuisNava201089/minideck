import XCTest
import UIKit
@testable import MiniDeck

private final class AwakeProvider: IdleTimerProvider {
    var isIdleTimerDisabled = false
}

/// Ajustes > Diagnóstico (plan, sección 7). Nunca muestra el host ni el token.
final class DiagnosticsTests: XCTestCase {
    private let suite = "test.diagnostics"
    private var defaults: UserDefaults!

    override func setUp() {
        super.setUp()
        UserDefaults().removePersistentDomain(forName: suite)
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    private func system() -> SystemSnapshot {
        return SystemSnapshot(appVersion: "0.6.0", build: "1", iosVersion: "12.5.7", model: "iPad4,4",
                              uptime: 3725, memoryMB: 61.5, maxMemoryMB: 80.25, cpuPercent: 12.3, thermal: "normal")
    }

    func testReportHasEverySectionAndNeverTheHostOrTheToken() {
        let store = DeviceStore(defaults: defaults)
        let device = Device(id: UUID(), name: "Equipo de prueba", host: "192.0.2.10", port: 47800)
        store.upsert(device)
        store.selectedID = device.id
        let tokens = FakeTokenStore()
        tokens.tokens[device.id] = "token-ficticio-de-prueba"
        let h = Harness()
        let session = ScreenSession(connection: h.conn, clock: FakeClock())
        let stats = AppStats()
        stats.record(.connected(host: "PC-DE-PRUEBA"))
        stats.record(.waitingRetry(seconds: 2, reason: "Equipo inalcanzable en la red"))
        stats.record(.connected(host: "PC-DE-PRUEBA"))
        stats.tapDelivered()
        stats.tapDelivered()
        stats.tapCancelled()
        stats.pageChanged(by: .swipe)
        stats.pageChanged(by: .bar)
        let idle = IdleTimerController(provider: AwakeProvider(), clock: FakeClock())
        idle.activate()

        let text = DiagnosticsReport.text(system: system(), session: session, stats: stats,
                                          store: store, tokens: tokens, idle: idle, launchedAt: Date())
        for section in ["Sistema", "Video", "Segundo plano", "Gesto", "Conexión", "Emparejamiento", "Pantalla encendida"] {
            XCTAssertTrue(text.contains(section), section)
        }
        XCTAssertTrue(text.contains("iPad4,4"))
        XCTAssertTrue(text.contains("toques entregados: 2"))
        XCTAssertTrue(text.contains("cancelados por el paginado: 1"))
        XCTAssertTrue(text.contains("por deslizar: 1"))
        XCTAssertTrue(text.contains("por la barra: 1"))
        XCTAssertTrue(text.contains("reconexiones: 1"))
        XCTAssertTrue(text.contains("último motivo: Equipo inalcanzable en la red"))
        XCTAssertTrue(text.contains("equipos: 1"))
        XCTAssertTrue(text.contains("token del elegido: sí"))
        XCTAssertTrue(text.contains("pantalla siempre activa: sí"))
        for secret in ["192.0.2.10", "token-ficticio-de-prueba", "PC-DE-PRUEBA", "47800"] {
            XCTAssertFalse(text.contains(secret), "no debe aparecer: \(secret)")
        }
    }

    func testSelectedDeviceWithoutTokenSaysNo() {
        let store = DeviceStore(defaults: defaults)
        let device = Device(id: UUID(), name: "Equipo", host: "192.0.2.11", port: 47800)
        store.upsert(device)
        store.selectedID = device.id
        let h = Harness()
        let text = DiagnosticsReport.text(system: system(), session: ScreenSession(connection: h.conn, clock: FakeClock()),
                                          stats: AppStats(), store: store, tokens: FakeTokenStore(),
                                          idle: IdleTimerController(provider: AwakeProvider(), clock: FakeClock()),
                                          launchedAt: Date())
        XCTAssertTrue(text.contains("token del elegido: no"))
    }

    func testCopyPutsTheReportOnThePasteboard() {
        var copied: String?
        let vc = DiagnosticsViewController(report: { "informe de prueba" }, copy: { copied = $0 }, clock: FakeClock())
        vc.loadViewIfNeeded()
        vc.viewWillAppear(false)
        XCTAssertEqual(vc.textView.text, "informe de prueba")
        vc.copyTapped()
        XCTAssertEqual(copied, "informe de prueba")
    }

    func testReportRefreshesOnlyWhileVisible() {
        let clock = FakeClock()
        var reads = 0
        let vc = DiagnosticsViewController(report: { reads += 1; return "lectura \(reads)" }, copy: { _ in }, clock: clock)
        vc.loadViewIfNeeded()
        vc.viewWillAppear(false)
        XCTAssertEqual(vc.textView.text, "lectura 1")
        clock.advance(by: DiagnosticsViewController.refreshInterval)
        XCTAssertEqual(vc.textView.text, "lectura 2")
        vc.viewDidDisappear(false)
        XCTAssertEqual(clock.pendingCount, 0)
    }

    func testAppStatsCountReconnectsAfterTheFirstConnection() {
        let stats = AppStats()
        stats.record(.connecting)
        stats.record(.connected(host: "x"))
        XCTAssertEqual(stats.reconnects, 0)
        stats.record(.disconnected(reason: "El servidor cortó la conexión"))
        stats.record(.connected(host: "x"))
        XCTAssertEqual(stats.reconnects, 1)
        XCTAssertEqual(stats.lastReason, "El servidor cortó la conexión")
    }
}

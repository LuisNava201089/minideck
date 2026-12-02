import XCTest
import UIKit
@testable import MiniDeck

private final class FakeIdleProvider: IdleTimerProvider {
    private(set) var writes: [Bool] = []
    private var value = false
    var isIdleTimerDisabled: Bool {
        get { return value }
        set { value = newValue; writes.append(newValue) }
    }

    /// Simula que el sistema la revierte por su cuenta (sin pasar por la app).
    func revert() { value = false }
}

final class IdleTimerTests: XCTestCase {

    private func make() -> (IdleTimerController, FakeIdleProvider, FakeClock) {
        let provider = FakeIdleProvider()
        let clock = FakeClock()
        let controller = IdleTimerController(provider: provider, clock: clock,
                                             date: { Date(timeIntervalSince1970: 3600) })
        return (controller, provider, clock)
    }

    func testFirstActivationForcesTransitionAndRepeatsNextCycle() {
        let (c, p, clock) = make()
        c.activate()
        XCTAssertEqual(p.writes, [false, true])
        clock.advance(by: 0)
        XCTAssertEqual(p.writes, [false, true, false, true])
        XCTAssertTrue(c.currentValue)
        XCTAssertEqual(c.revertCount, 0)
    }

    func testRevertIsRepairedAndCounted() {
        let (c, p, clock) = make()
        c.activate()
        clock.advance(by: 0)
        p.revert()
        XCTAssertFalse(c.currentValue, "se lee el valor real")
        clock.advance(by: 20)
        XCTAssertTrue(c.currentValue)
        XCTAssertEqual(c.revertCount, 1)
        XCTAssertEqual(c.lastRevert, Date(timeIntervalSince1970: 3600))
        clock.advance(by: 7200)
        XCTAssertEqual(c.revertCount, 1)
        XCTAssertEqual(clock.pendingCount, 1, "dos horas quieta: un solo timer")
    }

    func testRepeatedActivationKeepsOneTimer() {
        let (c, _, clock) = make()
        c.activate()
        c.activate()
        clock.advance(by: 0)
        c.activate()
        XCTAssertEqual(clock.pendingCount, 1)
    }

    func testBackgroundRestoresAndLeavesNoTimers() {
        let (c, p, clock) = make()
        c.activate()
        c.deactivate()
        XCTAssertFalse(p.isIdleTimerDisabled)
        XCTAssertEqual(clock.pendingCount, 0)
        clock.advance(by: 120)
        XCTAssertFalse(p.isIdleTimerDisabled)
        c.activate()
        XCTAssertTrue(p.isIdleTimerDisabled)
        XCTAssertEqual(c.revertCount, 0, "el false del background no es una reversión")
    }

    func testTabChangeReappliesAndKeepsEvidence() {
        let (c, p, clock) = make()
        let suite = "test.idle.tabs"
        UserDefaults().removePersistentDomain(forName: suite)
        let store = DeviceStore(defaults: UserDefaults(suiteName: suite)!)
        let tabs = MainTabBarController(store: store, tokens: FakeTokenStore(), idleTimer: c, launchedAt: Date())
        tabs.loadViewIfNeeded()
        XCTAssertTrue(tabs.delegate === tabs)
        c.activate()
        clock.advance(by: 0)
        p.revert()
        tabs.tabBarController(tabs, didSelect: tabs.viewControllers![1])
        XCTAssertTrue(p.isIdleTimerDisabled)
        XCTAssertEqual(c.revertCount, 1)
    }

    /// La app anfitriona de las pruebas ya arrancó: la propiedad real está activa.
    func testHostAppKeepsScreenAwake() {
        XCTAssertTrue(UIApplication.shared.isIdleTimerDisabled)
    }

    func testDiagnosticsText() {
        let utc = TimeZone(secondsFromGMT: 0)!
        let launched = Date(timeIntervalSince1970: 11 * 3600 + 52 * 60)
        XCTAssertEqual(IdleDiagnostics.text(isDisabled: true, launchedAt: launched, revertCount: 0,
                                            lastRevert: nil, timeZone: utc),
                       "pantalla siempre activa: sí · abierta desde 11:52")
        XCTAssertEqual(IdleDiagnostics.text(isDisabled: false, launchedAt: launched, revertCount: 2,
                                            lastRevert: launched.addingTimeInterval(18 * 60), timeZone: utc),
                       "pantalla siempre activa: no · abierta desde 11:52 · revertida 2 (última 12:10)")
    }

    func testDiagnosticsLabelRefreshesEveryFiveSecondsOnlyWhileVisible() {
        let clock = FakeClock()
        var reads = 0
        let screen = PlaceholderViewController(text: "Pantalla", diagnostics: { reads += 1; return "lectura \(reads)" },
                                               clock: clock)
        screen.loadViewIfNeeded()
        screen.viewWillAppear(false)
        XCTAssertEqual(screen.diagnosticsLabel.text, "lectura 1")
        clock.advance(by: 5)
        XCTAssertEqual(screen.diagnosticsLabel.text, "lectura 2")
        screen.viewDidDisappear(false)
        XCTAssertEqual(clock.pendingCount, 0)
    }
}

import XCTest
@testable import MiniDeck

/// 50 ms entre cerrar una conexión propia y abrir otra.
final class ReconnectDelayTests: XCTestCase {

    private func switchDevice(_ h: Harness) -> FakeTransport {
        let old = h.connectToWelcome()
        h.conn.setTarget(Harness.deviceB)
        h.drain()
        return old
    }

    func testFirstConnectionIsImmediate() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        XCTAssertEqual(h.madeCount, 1)
    }

    func testWaitsFiftyMillisecondsAfterClosing() {
        let h = Harness()
        let old = switchDevice(h)
        XCTAssertTrue(old.cancelled)
        XCTAssertEqual(h.state, .connecting)
        h.advance(0.049)
        XCTAssertEqual(h.madeCount, 1)
        h.advance(0.002)
        XCTAssertEqual(h.madeCount, 2)
        XCTAssertTrue(h.last.started)
        XCTAssertEqual(h.last.host, Harness.deviceB.host)
    }

    func testChangingTargetTwiceDuringWaitOpensOnlyTheLast() {
        let h = Harness()
        _ = switchDevice(h)
        h.advance(0.02)
        h.conn.setTarget(Harness.deviceA)
        h.conn.connect()
        h.drain()
        h.advance(0.029)
        XCTAssertEqual(h.madeCount, 1, "el plazo cuenta desde el cierre")
        h.advance(0.002)
        XCTAssertEqual(h.madeCount, 2)
        XCTAssertEqual(h.last.host, Harness.deviceA.host)
        h.advance(1)
        XCTAssertEqual(h.madeCount, 2)
    }

    func testBackgroundDuringWaitOpensNothing() {
        let h = Harness()
        _ = switchDevice(h)
        h.conn.enterBackground()
        h.drain()
        XCTAssertEqual(h.pendingTimers, 0)
        h.advance(1)
        XCTAssertEqual(h.madeCount, 1)
        XCTAssertEqual(h.state, .paused)
    }

    func testQuickForegroundAfterBackgroundAlsoWaits() {
        let h = Harness()
        h.connectToWelcome()
        h.conn.enterBackground()
        h.conn.enterForeground()
        h.drain()
        XCTAssertEqual(h.madeCount, 1)
        h.reopen()
        XCTAssertEqual(h.madeCount, 2)
    }

    func testRemovingTargetDuringWaitLeavesNoTimers() {
        let h = Harness()
        _ = switchDevice(h)
        h.conn.setTarget(nil)
        h.drain()
        XCTAssertEqual(h.pendingTimers, 0)
        h.advance(1)
        XCTAssertEqual(h.madeCount, 1)
        XCTAssertEqual(h.state, .idle)
    }

    func testPairingSuccessIsDeliveredFiftyMillisecondsAfterClosing() {
        let h = PairingHarness()
        h.start()
        h.emit(.ready)
        h.emit(.data(serverFrame(["type": "paired", "token": "t", "host": "pc"])))
        XCTAssertTrue(h.transport.cancelled)
        h.advance(0.049)
        XCTAssertTrue(h.all.isEmpty)
        h.advance(0.002)
        XCTAssertEqual(h.all, [.success("t")])
    }

    func testCancellingPairingDuringWaitNeverCompletes() {
        let h = PairingHarness()
        h.start()
        h.emit(.ready)
        h.emit(.data(serverFrame(["type": "paired", "token": "t", "host": "pc"])))
        h.client.cancel()
        h.queue.sync {}
        h.advance(1)
        XCTAssertTrue(h.all.isEmpty)
        XCTAssertEqual(h.queue.sync { h.clock.pendingCount }, 0)
    }
}

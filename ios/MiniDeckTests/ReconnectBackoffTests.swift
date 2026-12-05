import XCTest
@testable import MiniDeck

/// Arreglo del bucle de autenticación: espera con jitter entre 1 y 30 s, nunca
/// más de un intento por segundo, errores del saludo sin reintento automático y
/// un solo temporizador de reconexión vivo (revisión adversarial).
final class ReconnectBackoffTests: XCTestCase {

    // MARK: - Espera con jitter

    func testRetryDelayStaysBetweenOneAndThirtySeconds() {
        for attempt in 0..<10 {
            for factor in [0.0, 0.8, 1.0, 1.2, 5.0] {
                let delay = DeckConnection.retryDelay(attempt: attempt, factor: factor)
                XCTAssertGreaterThanOrEqual(delay, 1, "intento \(attempt), factor \(factor)")
                XCTAssertLessThanOrEqual(delay, 30, "intento \(attempt), factor \(factor)")
            }
        }
        XCTAssertEqual(DeckConnection.retryDelay(attempt: 0, factor: 0.8), 1, accuracy: 0.0001)
        XCTAssertEqual(DeckConnection.retryDelay(attempt: 3, factor: 0.8), 6.4, accuracy: 0.0001)
        XCTAssertEqual(DeckConnection.retryDelay(attempt: 3, factor: 1.2), 9.6, accuracy: 0.0001)
        XCTAssertEqual(DeckConnection.retryDelay(attempt: 5, factor: 1.2), 30, accuracy: 0.0001)
    }

    func testAutomaticRetryUsesTheJitter() {
        let h = Harness(jitter: 1.2)
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        h.emit(h.last, .closed("Conexión rechazada"))
        h.advance(1.18)
        XCTAssertEqual(h.madeCount, 1)
        h.advance(0.04)
        XCTAssertEqual(h.madeCount, 2)
    }

    /// Con el jitter más bajo, el primer reintento igual espera 1 s completo.
    func testLowJitterNeverRetriesBeforeOneSecond() {
        let h = Harness(jitter: 0.8)
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        h.emit(h.last, .closed("x"))          // t = 0: espera 1 (0,8 sube a 1)
        h.advance(0.98)
        XCTAssertEqual(h.madeCount, 1)
        h.advance(0.04)                        // t = 1,02
        XCTAssertEqual(h.madeCount, 2)
        h.emit(h.last, .closed("x"))          // t = 1,02: espera 2 × 0,8 = 1,6
        h.advance(1.56)
        XCTAssertEqual(h.madeCount, 2)
        h.advance(0.04)                        // t = 2,62
        XCTAssertEqual(h.madeCount, 3)
    }

    // MARK: - Errores del saludo

    /// El servidor cuenta estos rechazos para bloquear la IP: no se reintentan solos.
    func testHandshakeErrorsOtherThanAuthFailedDoNotRetry() {
        for code in ["bad_frame", "hello_timeout", "otro_codigo"] {
            let h = Harness()
            h.conn.setTarget(Harness.deviceA)
            h.drain()
            let t = h.last
            h.emit(t, .ready)
            h.emit(t, .data(serverFrame(["type": "error", "error": code])))
            h.emit(t, .closed("El servidor cerró la conexión"))
            XCTAssertEqual(h.state, .disconnected(reason: DeckConnection.handshakeRejectedText(code)), code)
            XCTAssertTrue(t.cancelled, code)
            XCTAssertEqual(h.pendingTimers, 0, code)
            h.advance(600)
            XCTAssertEqual(h.madeCount, 1, code)
        }
    }

    func testManualRetryAfterHandshakeErrorIsSingleShot() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        h.emit(h.last, .ready)
        h.emit(h.last, .data(serverFrame(["type": "error", "error": "bad_frame"])))
        h.conn.retryManually()
        h.drain()
        h.reopen()
        XCTAssertEqual(h.madeCount, 2)
        h.emit(h.last, .ready)
        h.emit(h.last, .data(serverFrame(["type": "error", "error": "bad_frame"])))
        XCTAssertEqual(h.state, .disconnected(reason: DeckConnection.handshakeRejectedText("bad_frame")))
        h.advance(600)
        XCTAssertEqual(h.madeCount, 2)
    }

    // MARK: - Revisión adversarial: un solo temporizador de reconexión

    /// Volver de segundo plano con un backoff pendiente: el reintento viejo no
    /// sobrevive y el intento nuevo espera 1 s desde el intento que falló.
    func testForegroundWithPendingBackoff() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)     // intento 1 en t = 0
        h.drain()
        h.advance(0.3)
        h.emit(h.last, .closed("Conexión rechazada"))
        XCTAssertEqual(retrySeconds(h.state), 1)
        XCTAssertEqual(h.pendingTimers, 1, "solo el reintento")
        h.advance(0.2)                         // t = 0,5
        h.conn.enterBackground()
        h.drain()
        XCTAssertEqual(h.pendingTimers, 0)
        h.conn.enterForeground()
        h.drain()
        XCTAssertEqual(h.madeCount, 1, "menos de 1 s desde el intento que falló")
        XCTAssertEqual(h.pendingTimers, 1, "un solo temporizador de reconexión")
        h.advance(0.48)                        // t = 0,98
        XCTAssertEqual(h.madeCount, 1)
        h.advance(0.04)                        // t = 1,02
        XCTAssertEqual(h.madeCount, 2)
        h.advance(0.5)                         // pasa t = 1,3 (el reintento viejo): nada más
        XCTAssertEqual(h.madeCount, 2)
    }

    /// Reintento manual durante el backoff: abre uno solo y el reintento pendiente muere.
    func testManualRetryDuringBackoff() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        h.emit(h.last, .closed("x"))          // t = 0: espera 1
        h.advance(1.01)
        h.emit(h.last, .closed("x"))          // t = 1,01: espera 2, hasta 3,01
        XCTAssertEqual(retrySeconds(h.state), 2)
        XCTAssertEqual(h.madeCount, 2)
        h.advance(1)                           // t = 2,01
        h.conn.retryManually()
        h.drain()
        h.reopen()
        XCTAssertEqual(h.madeCount, 3)
        XCTAssertEqual(h.state, .connecting)
        XCTAssertEqual(h.pendingTimers, 1, "solo el plazo del saludo")
        h.advance(1.5)                         // pasa t = 3,01: el reintento viejo no abre nada
        XCTAssertEqual(h.madeCount, 3)
    }

    /// Cambiar la IP del equipo durante el backoff: el intento va a la IP nueva
    /// y el reintento pendiente (a la vieja) no abre nada.
    func testChangingTheHostDuringBackoff() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        h.emit(h.last, .closed("x"))          // reintento a la IP vieja en t = 1
        let moved = ConnectionTarget(deviceID: Harness.deviceA.deviceID, host: "127.0.0.9", port: Harness.deviceA.port)
        h.conn.setTarget(moved)
        h.drain()
        h.reopen()
        XCTAssertEqual(h.madeCount, 2)
        XCTAssertEqual(h.last.host, "127.0.0.9")
        XCTAssertEqual(h.pendingTimers, 1, "solo el plazo del saludo")
        h.advance(2)
        XCTAssertEqual(h.madeCount, 2)
        XCTAssertEqual(h.queue.sync { h.factory.made.filter { $0.host == Harness.deviceA.host }.count }, 1)
    }
}

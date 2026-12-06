import XCTest
@testable import MiniDeck

/// Revisión adversarial: la reanudación del video (60 s desde que la app vuelve)
/// mezclada con el backoff de la conexión. La conexión es la real (con
/// transporte falso); los avisos a la sesión se entregan a mano en el hilo
/// principal, como en ScreenSessionTests.
final class ResumeWithBackoffTests: XCTestCase {

    private var h: Harness!
    private var clock: FakeClock!
    private var session: ScreenSession!
    private var transport: FakeTransport!

    override func setUp() {
        super.setUp()
        h = Harness()
        clock = FakeClock()
        session = ScreenSession(connection: h.conn, clock: clock,
                                decoder: ScreenDecoder(queue: DispatchQueue(label: "test.resume.decode"), deliver: { _ in }),
                                pipeline: ScreenVideoPipeline(decoder: FakeH264Decoder(),
                                                              queue: DispatchQueue(label: "test.resume.video"),
                                                              deliver: { _ in }))
        h.conn.screenDelegate = nil
        transport = h.connectToWelcome()
        h.drain()
        deliver(.connected(host: "equipo-prueba"))
        XCTAssertTrue(session.start())
        h.drain()
    }

    override func tearDown() {
        session = nil
        transport = nil
        h = nil
        super.tearDown()
    }

    // MARK: - Ayudas

    private func deliver(_ state: ConnectionState) {
        session.connection(h.conn, screenDidChange: state)
        h.drain()
    }

    private func starts(_ on: FakeTransport) -> Int {
        return h.sent(on).filter {
            ($0["type"] as? String) == "screen" && ($0["action"] as? String) == "start"
        }.count
    }

    /// El tiempo pasa igual en la conexión y en la sesión, de a medio segundo.
    private func advance(_ seconds: TimeInterval) {
        var left = seconds
        while left > 0.0001 {
            let step = min(0.5, left)
            h.advance(step)
            clock.advance(by: step)
            left -= step
        }
    }

    /// Segundo plano y vuelta, en el orden de AppDelegate (sesión primero).
    private func roundTrip() {
        session.enterBackground()
        h.conn.enterBackground()
        h.drain()
        deliver(.paused)
        session.enterForeground()
        h.conn.enterForeground()
        h.drain()
        h.reopen()
        deliver(h.state)
    }

    /// Falla el intento en curso (la Wi-Fi todavía no despertó) y avisa a la sesión.
    private func failCurrent() {
        h.emit(h.last, .closed("Equipo inalcanzable en la red"))
        deliver(h.state)
    }

    /// Avanza hasta que se abre un transporte nuevo; false si no pasa en `limit` s.
    private func advanceUntilNewAttempt(limit: TimeInterval) -> Bool {
        let before = h.madeCount
        var waited = 0.0
        while waited < limit {
            advance(0.5)
            waited += 0.5
            if h.madeCount > before { return true }
        }
        return false
    }

    // MARK: - Casos

    /// Cinco intentos fallidos (1 + 2 + 4 + 8 + 16 s) con la reanudación armada:
    /// el primer .connected, dentro de los 60 s, manda UN solo start.
    func testConnectingWithinTheWindowAfterBackoffSendsOneStart() {
        roundTrip()
        XCTAssertEqual(session.mode, .suspended)
        for _ in 0..<5 {
            failCurrent()
            XCTAssertEqual(session.mode, .suspended, "un reintento no cancela la reanudación")
            XCTAssertEqual(h.pendingTimers, 1, "un solo temporizador de reconexión")
            XCTAssertTrue(advanceUntilNewAttempt(limit: 31))
        }
        let fresh = h.last
        h.emit(fresh, .ready)
        h.emit(fresh, .data(welcomeFrame()))
        deliver(h.state)
        XCTAssertEqual(session.mode, .running)
        XCTAssertEqual(starts(fresh), 1)
        // Un welcome repetido no manda otro start.
        h.emit(fresh, .data(welcomeFrame()))
        deliver(h.state)
        XCTAssertEqual(starts(fresh), 1)
        XCTAssertEqual(starts(transport), 1, "el socket viejo solo tuvo el start original")
    }

    /// Seis intentos fallidos (61 s de espera): la ventana vence antes y el
    /// .connected posterior no arranca el video.
    func testConnectingAfterTheWindowSendsNoStart() {
        roundTrip()
        for _ in 0..<6 {
            failCurrent()
            XCTAssertEqual(h.pendingTimers, 1, "un solo temporizador de reconexión")
            XCTAssertTrue(advanceUntilNewAttempt(limit: 31))
        }
        XCTAssertEqual(session.mode, .stopped)
        XCTAssertEqual(session.message, ScreenSession.resumeFailedText)
        let fresh = h.last
        h.emit(fresh, .ready)
        h.emit(fresh, .data(welcomeFrame()))
        deliver(h.state)
        XCTAssertEqual(starts(fresh), 0)
        XCTAssertEqual(session.mode, .stopped)
    }
}

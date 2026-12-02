import XCTest
@testable import MiniDeck

/// Máquina de estados de reconexión con reloj y transporte falsos.
final class DeckConnectionTests: XCTestCase {

    // MARK: - Camino feliz

    func testHelloIsSentOnReadyWithStringVersion() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        XCTAssertEqual(h.state, .connecting)
        let t = h.last
        XCTAssertTrue(t.started)
        XCTAssertEqual(t.host, "127.0.0.1")
        XCTAssertEqual(t.port, 47800)

        h.emit(t, .ready)
        XCTAssertEqual(h.state, .handshaking)
        let hello = h.sent(t)
        XCTAssertEqual(hello.count, 1)
        XCTAssertEqual(hello[0]["type"] as? String, "hello")
        XCTAssertEqual(hello[0]["client"] as? String, "ipad")
        XCTAssertEqual(hello[0]["version"] as? String, "0.2.0")
        XCTAssertEqual(hello[0]["token"] as? String, "test-token-a")
    }

    func testWelcomeConnectsAndDeliversButtons() {
        let h = Harness()
        h.connectToWelcome()
        XCTAssertEqual(h.state, .connected(host: "equipo-prueba"))
        let buttons = h.queue.sync { h.recorder.buttons }
        XCTAssertEqual(buttons.last?.map { $0.id }, ["copiar", "pegar"])
    }

    func testBackoffSequenceCapsAtThirty() {
        XCTAssertEqual((0..<8).map { DeckConnection.backoffDelay(attempt: $0) }, [1, 2, 4, 8, 16, 30, 30, 30])
        XCTAssertEqual(DeckConnection.backoffDelay(attempt: 1000), 30)
    }

    func testReconnectsWithGrowingBackoff() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        h.emit(h.last, .closed("Conexión rechazada"))
        XCTAssertEqual(retrySeconds(h.state), 1)
        XCTAssertEqual(h.madeCount, 1)
        h.advance(1)
        XCTAssertEqual(h.madeCount, 2)
        h.emit(h.last, .closed("x"))
        XCTAssertEqual(retrySeconds(h.state), 2)
        h.advance(1.9)
        XCTAssertEqual(h.madeCount, 2)
        h.advance(0.1)
        XCTAssertEqual(h.madeCount, 3)
        h.emit(h.last, .closed("x"))
        XCTAssertEqual(retrySeconds(h.state), 4)
    }

    func testBackoffResetsOnlyAfterStableConnection() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        h.emit(h.last, .closed("x"))          // espera 1
        h.advance(1)
        var t = h.last
        h.emit(t, .ready)
        h.emit(t, .data(welcomeFrame()))
        h.advance(2)                           // conectado poco tiempo (desalojo)
        h.emit(t, .closed("x"))
        XCTAssertEqual(retrySeconds(h.state), 2, "un welcome no debe reiniciar el backoff")
        h.advance(2)
        t = h.last
        h.emit(t, .ready)
        h.emit(t, .data(welcomeFrame()))
        h.advance(10)                          // estable: reinicia
        h.emit(t, .data(serverFrame(["type": "pong"])))
        h.emit(t, .closed("x"))
        XCTAssertEqual(retrySeconds(h.state), 1)
    }

    func testIdleTimeoutReconnects() {
        let h = Harness()
        let t = h.connectToWelcome()
        h.emit(t, .data(serverFrame(["type": "error", "error": "idle_timeout"])))
        XCTAssertEqual(h.state, .waitingRetry(seconds: 1, reason: "El servidor cerró por inactividad"))
        XCTAssertTrue(t.cancelled)
        h.advance(1)
        XCTAssertEqual(h.madeCount, 2)
    }

    func testPingEveryTenSecondsAndPongKeepsAlive() {
        let h = Harness()
        let t = h.connectToWelcome()
        h.advance(9.9)
        XCTAssertEqual(h.sentTypes(t), ["hello"])
        h.advance(0.1)
        XCTAssertEqual(h.sentTypes(t), ["hello", "ping"])
        h.advance(1)
        h.emit(t, .data(serverFrame(["type": "pong"])))
        h.advance(9)
        XCTAssertEqual(h.sentTypes(t), ["hello", "ping", "ping"])
        h.emit(t, .data(serverFrame(["type": "pong"])))
        h.advance(9.9)                         // el pong canceló el plazo de 5 s
        if case .connected = h.state {} else { XCTFail("debería seguir conectado: \(h.state)") }
    }

    func testMissingPongReconnects() {
        let h = Harness()
        let t = h.connectToWelcome()
        h.advance(10)                          // ping
        h.advance(4.9)
        if case .connected = h.state {} else { XCTFail("aún dentro del plazo del pong") }
        h.advance(0.1)
        XCTAssertEqual(h.state, .waitingRetry(seconds: 1, reason: "El servidor no responde"))
        XCTAssertTrue(t.cancelled)
    }

    func testHandshakeTimeout() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        h.emit(h.last, .ready)
        h.advance(8)
        XCTAssertEqual(retrySeconds(h.state), 1)
    }

    func testMissingTokenDoesNotConnect() {
        let h = Harness()
        h.queue.sync { h.tokenBox.tokens[Harness.deviceA.deviceID] = nil }
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        XCTAssertEqual(h.state, .missingToken)
        XCTAssertEqual(h.madeCount, 0)
        h.advance(120)
        XCTAssertEqual(h.madeCount, 0)
        XCTAssertEqual(h.pendingTimers, 0)
    }

    // MARK: - auth_failed

    func testAuthFailedDoesNotRetry() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        let t = h.last
        h.emit(t, .ready)
        h.emit(t, .data(serverFrame(["type": "error", "error": "auth_failed"])))
        h.emit(t, .closed("El servidor cerró la conexión"))
        XCTAssertEqual(h.state, .authRejected)
        XCTAssertEqual(h.pendingTimers, 0)
        h.advance(600)
        XCTAssertEqual(h.madeCount, 1)

        // Ni el foreground ni un connect() lo reactivan.
        h.conn.enterBackground()
        h.conn.enterForeground()
        h.conn.connect()
        h.drain()
        h.advance(600)
        XCTAssertEqual(h.state, .authRejected)
        XCTAssertEqual(h.madeCount, 1)
    }

    func testManualRetryIsSingleShotWhenAuthFailsAgain() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        h.emit(h.last, .ready)
        h.emit(h.last, .data(serverFrame(["type": "error", "error": "auth_failed"])))
        XCTAssertEqual(h.state, .authRejected)

        h.conn.retryManually()
        h.drain()
        h.reopen()
        XCTAssertEqual(h.madeCount, 2)
        h.emit(h.last, .ready)
        h.emit(h.last, .data(serverFrame(["type": "error", "error": "auth_failed"])))
        XCTAssertEqual(h.state, .authRejected)
        XCTAssertEqual(h.pendingTimers, 0)
        h.advance(600)
        XCTAssertEqual(h.madeCount, 2, "el reintento manual no debe reactivar el bucle automático")
    }

    func testManualRetryThatFailsByNetworkDoesNotLoop() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        h.emit(h.last, .ready)
        h.emit(h.last, .data(serverFrame(["type": "error", "error": "auth_failed"])))
        h.conn.retryManually()
        h.drain()
        h.reopen()
        h.emit(h.last, .closed("Conexión rechazada"))
        XCTAssertEqual(h.state, .disconnected(reason: "Conexión rechazada"))
        h.advance(600)
        XCTAssertEqual(h.madeCount, 2)
    }

    func testManualRetrySuccessRestoresAutomaticReconnect() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        h.emit(h.last, .ready)
        h.emit(h.last, .data(serverFrame(["type": "error", "error": "auth_failed"])))
        h.conn.retryManually()
        h.drain()
        h.reopen()
        let t = h.last
        h.emit(t, .ready)
        h.emit(t, .data(welcomeFrame()))
        h.emit(t, .closed("x"))
        XCTAssertEqual(retrySeconds(h.state), 1)
    }

    func testEditingDeviceLeavesAuthRejected() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        h.emit(h.last, .ready)
        h.emit(h.last, .data(serverFrame(["type": "error", "error": "auth_failed"])))
        h.queue.sync { h.tokenBox.tokens[Harness.deviceA.deviceID] = "test-token-nuevo" }
        h.conn.setTarget(Harness.deviceA, forceRestart: true)
        h.drain()
        XCTAssertEqual(h.state, .connecting)
        h.reopen()
        h.emit(h.last, .ready)
        XCTAssertEqual(h.sent(h.last).first?["token"] as? String, "test-token-nuevo")
    }

    // MARK: - Press

    func testPressResults() {
        let h = Harness()
        let t = h.connectToWelcome()
        h.conn.press(id: "copiar")
        h.conn.press(id: "pegar")
        h.drain()
        XCTAssertEqual(h.sentTypes(t), ["hello", "press", "press"])
        h.emit(t, .data(serverFrame(["type": "result", "id": "copiar", "ok": true])))
        h.emit(t, .data(serverFrame(["type": "result", "id": "pegar", "ok": false, "error": "action_failed"])))
        let presses = h.presses
        XCTAssertEqual(presses.count, 2)
        XCTAssertEqual(presses[0].id, "copiar")
        XCTAssertEqual(presses[0].outcome, .ok)
        XCTAssertEqual(presses[1].outcome, .failed("La acción falló"))
        XCTAssertEqual(h.pendingTimers, 2, "solo ping y estable; ningún timeout de press vivo")
    }

    func testPressTimeout() {
        let h = Harness()
        h.connectToWelcome()
        h.conn.press(id: "copiar")
        h.drain()
        h.advance(5)
        XCTAssertEqual(h.presses.last?.outcome, .failed("Sin respuesta"))
    }

    // MARK: - Revisión adversarial (una prueba por caso)

    /// Reconexión mientras llega un frame: un frame de la conexión vieja no toca la nueva.
    func testStaleFrameDuringReconnectIsIgnored() {
        let h = Harness()
        let old = h.connectToWelcome()
        h.emit(old, .closed("x"))
        h.advance(1)
        XCTAssertEqual(h.madeCount, 2)
        XCTAssertEqual(h.state, .connecting)

        let buttonsBefore = h.queue.sync { h.recorder.buttons.count }
        h.queue.sync {
            old.emitStale(.data(serverFrame(["type": "error", "error": "auth_failed"])))
            old.emitStale(.data(welcomeFrame(host: "otro")))
            old.emitStale(.closed("tarde"))
        }
        XCTAssertEqual(h.state, .connecting)
        XCTAssertEqual(h.queue.sync { h.recorder.buttons.count }, buttonsBefore)
        XCTAssertEqual(h.madeCount, 2)
    }

    /// Frames detrás de un auth_failed en el mismo chunk no se procesan.
    func testFramesAfterAuthFailedInSameChunkAreDropped() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        let t = h.last
        h.emit(t, .ready)
        var chunk = serverFrame(["type": "error", "error": "auth_failed"])
        chunk.append(welcomeFrame())
        h.emit(t, .data(chunk))
        XCTAssertEqual(h.state, .authRejected)
        XCTAssertTrue(h.queue.sync { h.recorder.buttons.isEmpty })
    }

    /// Doble connect: un solo transporte.
    func testDoubleConnectCreatesSingleTransport() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.conn.connect()
        h.conn.connect()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        XCTAssertEqual(h.madeCount, 1)
        h.emit(h.last, .ready)
        h.emit(h.last, .data(welcomeFrame()))
        h.conn.connect()
        h.drain()
        XCTAssertEqual(h.madeCount, 1)
        XCTAssertEqual(h.sentTypes(h.last), ["hello"])
    }

    /// Press durante la reconexión: falla al instante y no se manda después.
    func testPressDuringReconnectFailsAndIsNotQueued() {
        let h = Harness()
        let t1 = h.connectToWelcome()
        h.conn.press(id: "copiar")             // en vuelo cuando se corta
        h.drain()
        h.emit(t1, .closed("x"))
        XCTAssertEqual(h.presses.last?.outcome, .failed("Conexión perdida"))

        h.conn.press(id: "pegar")              // durante la espera
        h.drain()
        XCTAssertEqual(h.presses.last?.id, "pegar")
        XCTAssertEqual(h.presses.last?.outcome, .failed("Sin conexión"))

        h.advance(1)
        let t2 = h.last
        h.emit(t2, .ready)
        h.conn.press(id: "pegar")              // durante el hello
        h.drain()
        h.emit(t2, .data(welcomeFrame()))
        XCTAssertEqual(h.sentTypes(t2), ["hello"], "nada encolado se dispara al reconectar")
        XCTAssertEqual(h.presses.count, 3)
    }

    /// Cambio de equipo a mitad de una conexión.
    func testChangingDeviceMidConnection() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        let ta = h.last
        h.emit(ta, .ready)                     // A en pleno hello
        h.conn.setTarget(Harness.deviceB)
        h.drain()
        XCTAssertTrue(ta.cancelled)
        h.reopen()
        let tb = h.last
        XCTAssertEqual(h.madeCount, 2)
        XCTAssertEqual(tb.host, "127.0.0.2")
        XCTAssertEqual(tb.port, 47801)

        h.queue.sync { ta.emitStale(.data(welcomeFrame(host: "A"))) }
        XCTAssertEqual(h.state, .connecting)

        h.emit(tb, .ready)
        XCTAssertEqual(h.sent(tb).first?["token"] as? String, "test-token-b")
        h.emit(tb, .data(welcomeFrame(host: "B")))
        XCTAssertEqual(h.state, .connected(host: "B"))
    }

    /// Background durante el hello: corta, no deja timers y al volver reconecta.
    func testBackgroundDuringHello() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        let t1 = h.last
        h.emit(t1, .ready)
        XCTAssertEqual(h.state, .handshaking)
        h.conn.enterBackground()
        h.drain()
        XCTAssertEqual(h.state, .paused)
        XCTAssertTrue(t1.cancelled)
        XCTAssertEqual(h.pendingTimers, 0)

        h.queue.sync { t1.emitStale(.data(welcomeFrame())) }
        XCTAssertEqual(h.state, .paused)
        h.advance(120)
        XCTAssertEqual(h.madeCount, 1)

        h.conn.enterForeground()
        h.drain()
        XCTAssertEqual(h.madeCount, 2)
        XCTAssertEqual(h.state, .connecting)
    }

    /// El timer de ping no sobrevive a la desconexión (fuga).
    func testNoTimersLeakAfterDisconnect() {
        let h = Harness()
        let t = h.connectToWelcome()
        h.advance(10)                          // ping + pong pendiente
        h.conn.press(id: "copiar")
        h.drain()
        XCTAssertEqual(h.pendingTimers, 3)     // ping siguiente, pong, press

        h.emit(t, .closed("x"))
        XCTAssertEqual(h.pendingTimers, 1, "solo debe quedar el timer de reintento")
        let pingsBefore = h.sentTypes(t).filter { $0 == "ping" }.count
        h.advance(0.5)
        XCTAssertEqual(h.sentTypes(t).filter { $0 == "ping" }.count, pingsBefore)

        h.conn.setTarget(nil)
        h.drain()
        XCTAssertEqual(h.state, .idle)
        XCTAssertEqual(h.pendingTimers, 0)
    }

    /// Retain cycles: la conexión se libera aunque el transporte, el reloj y los
    /// timers sigan vivos (todos la capturan débil).
    func testConnectionIsReleased() {
        let queue = DispatchQueue(label: "test.leak")
        let clock = FakeClock()
        let factory = FakeFactory()
        let recorder = Recorder()
        weak var weakConnection: DeckConnection?

        do {
            let conn = DeckConnection(queue: queue, clock: clock, version: "0.2.0",
                                      tokenProvider: { _ in "test-token" },
                                      makeTransport: { host, port, _ in factory.make(host: host, port: port) },
                                      deliver: { $0() })
            conn.delegate = recorder
            weakConnection = conn
            conn.setTarget(Harness.deviceA)
            queue.sync {}
            let t = queue.sync { factory.made.last! }
            queue.sync {
                t.emit(.ready)
                t.emit(.data(welcomeFrame()))
            }
            conn.press(id: "copiar")
            queue.sync {}
            XCTAssertGreaterThan(queue.sync { clock.pendingCount }, 0)
        }
        queue.sync {}
        XCTAssertNil(weakConnection)
        XCTAssertEqual(clock.pendingCount, 0, "deinit cancela sus timers")
        XCTAssertTrue(factory.made.allSatisfy { $0.cancelled })
    }

    /// Los avisos a la UI llegan en el hilo principal.
    func testDelegateIsCalledOnMainThread() {
        final class MainCheck: DeckConnectionDelegate {
            var onState: ((Bool) -> Void)?
            func connection(_ connection: DeckConnection, didChange state: ConnectionState) { onState?(Thread.isMainThread) }
            func connection(_ connection: DeckConnection, didReceive profiles: [DeckProfile]) {}
            func connection(_ connection: DeckConnection, press id: String, finished outcome: PressOutcome) {}
        }
        let check = MainCheck()
        let exp = expectation(description: "estado en main")
        check.onState = { isMain in
            XCTAssertTrue(isMain)
            exp.fulfill()
        }
        let conn = DeckConnection(queue: DispatchQueue(label: "test.main"), clock: FakeClock(), version: "0.2.0",
                                  tokenProvider: { _ in nil },
                                  makeTransport: { host, port, _ in FakeTransport(host: host, port: port) })
        conn.delegate = check
        conn.setTarget(Harness.deviceA)        // sin token → missingToken
        withExtendedLifetime(conn) {
            wait(for: [exp], timeout: 5)
        }
    }
}

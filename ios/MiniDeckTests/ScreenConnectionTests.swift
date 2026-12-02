import XCTest
@testable import MiniDeck

/// Registra lo que recibe la pestaña Pantalla. Todo ocurre en la cola del Harness
/// (deliver síncrono y handler de JPEG), así que se lee con `h.queue.sync`.
final class ScreenRecorder: DeckScreenDelegate {
    var states: [ConnectionState] = []
    var lists: [(monitors: [ScreenMonitor], error: String?)] = []
    var screens: [ScreenState] = []
    /// JPEG entregados al handler de frames.
    var frames: [Data] = []
    /// Orden de llegada de todo: "conn", "list", "state", "jpeg".
    var events: [String] = []

    func connection(_ connection: DeckConnection, screenDidChange state: ConnectionState) {
        states.append(state)
        events.append("conn")
    }

    func connection(_ connection: DeckConnection, didReceive monitors: [ScreenMonitor], error: String?) {
        lists.append((monitors: monitors, error: error))
        events.append("list")
    }

    func connection(_ connection: DeckConnection, didReceive screen: ScreenState) {
        screens.append(screen)
        events.append("state")
    }

    func frameArrived(_ data: Data) {
        frames.append(data)
        events.append("jpeg")
    }
}

func imageFrame(_ bytes: [UInt8]) -> Data {
    return try! FrameCodec.encode(payload: Data(bytes), type: FrameCodec.imageType)
}

final class ScreenConnectionTests: XCTestCase {

    private let jpegA: [UInt8] = (0..<200).map { UInt8($0 % 251) }
    private let jpegB: [UInt8] = (0..<64).map { UInt8(255 - $0) }

    /// Harness con el recorder ya enchufado y el handler instalado, sin conectar.
    private func makeIdle() -> (Harness, ScreenRecorder) {
        let h = Harness()
        let rec = ScreenRecorder()
        h.conn.screenDelegate = rec
        h.conn.setScreenFrameHandler { data in rec.frameArrived(data) }
        h.drain()
        return (h, rec)
    }

    private func makeConnected() -> (Harness, FakeTransport, ScreenRecorder) {
        let (h, rec) = makeIdle()
        let t = h.connectToWelcome()
        h.drain()
        return (h, t, rec)
    }

    private func frames(_ h: Harness, _ rec: ScreenRecorder) -> [Data] {
        return h.queue.sync { rec.frames }
    }

    private func screenMessages(_ h: Harness, _ t: FakeTransport) -> [[String: Any]] {
        return h.sent(t).filter { ($0["type"] as? String) == "screen" }
    }

    private func actions(_ h: Harness, _ t: FakeTransport) -> [String] {
        return screenMessages(h, t).compactMap { $0["action"] as? String }
    }

    private func isConnected(_ state: ConnectionState) -> Bool {
        if case .connected = state { return true }
        return false
    }

    private func isWaitingRetry(_ state: ConnectionState) -> Bool {
        if case .waitingRetry = state { return true }
        return false
    }

    // MARK: - Pedir y detener

    func testStartScreenSendsStart() {
        let (h, t, _) = makeConnected()
        h.conn.startScreen(monitor: 1)
        h.drain()
        let messages = screenMessages(h, t)
        XCTAssertEqual(messages.count, 1)
        XCTAssertEqual(messages.first?["action"] as? String, "start")
        XCTAssertEqual(messages.first?["monitor"] as? Int, 1)
    }

    func testFramesOnlyDeliveredAfterStart() {
        let (h, t, rec) = makeConnected()
        h.emit(t, .data(imageFrame(jpegA)))
        XCTAssertTrue(frames(h, rec).isEmpty)
        XCTAssertTrue(isConnected(h.state), "un JPEG sin pedir se descarta sin cortar")

        h.conn.startScreen(monitor: 0)
        h.drain()
        h.emit(t, .data(imageFrame(jpegA)))
        XCTAssertEqual(frames(h, rec), [Data(jpegA)])
    }

    func testStopSendsStopAndLateFramesAreDropped() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0)
        h.drain()
        h.emit(t, .data(imageFrame(jpegA)))
        h.conn.stopScreen()
        h.drain()
        XCTAssertEqual(actions(h, t), ["start", "stop"])
        h.emit(t, .data(imageFrame(jpegB)))
        XCTAssertEqual(frames(h, rec), [Data(jpegA)])
    }

    func testStopReplyAfterNewStartDoesNotTurnOffDelivery() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0)
        h.conn.stopScreen()
        h.conn.startScreen(monitor: 0)
        h.drain()
        XCTAssertEqual(actions(h, t), ["start", "stop", "start"])
        // La respuesta al stop, sin error, llega después del start nuevo.
        h.emit(t, .data(serverFrame(["type": "screenState", "active": false])))
        h.emit(t, .data(imageFrame(jpegA)))
        h.emit(t, .data(imageFrame(jpegB)))
        XCTAssertEqual(frames(h, rec), [Data(jpegA), Data(jpegB)])
        XCTAssertEqual(h.queue.sync { rec.screens }, [ScreenState.inactive()])
    }

    func testStateWithErrorTurnsOffDelivery() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0)
        h.drain()
        h.emit(t, .data(imageFrame(jpegA)))
        h.emit(t, .data(serverFrame(["type": "screenState", "active": false, "error": "capture_failed"])))
        h.emit(t, .data(imageFrame(jpegB)))
        XCTAssertEqual(frames(h, rec), [Data(jpegA)])
        XCTAssertEqual(h.queue.sync { rec.screens }, [ScreenState.inactive(error: "capture_failed")])
    }

    // MARK: - Chunks

    func testMixedJpegAndJsonInOneChunk() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0)
        h.conn.press(id: "copiar")
        h.drain()
        var chunk = Data()
        chunk.append(serverFrame(["type": "pong"]))
        chunk.append(imageFrame(jpegA))
        chunk.append(serverFrame(["type": "result", "id": "copiar", "ok": true]))
        chunk.append(serverFrame(["type": "screenState", "active": true, "monitor": 0]))
        h.emit(t, .data(chunk))

        XCTAssertEqual(frames(h, rec), [Data(jpegA)])
        XCTAssertEqual(h.presses.count, 1)
        XCTAssertEqual(h.presses.first?.outcome, PressOutcome.ok)
        let events: [String] = h.queue.sync { rec.events }
        XCTAssertEqual(Array(events.suffix(2)), ["jpeg", "state"])
        XCTAssertEqual(h.queue.sync { rec.screens.count }, 1)
    }

    func testJpegSplitInThreeByteChunksArrivesOnce() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0)
        h.drain()
        let whole = imageFrame(jpegA)
        var offset = 0
        while offset < whole.count {
            let end = min(offset + 3, whole.count)
            h.emit(t, .data(whole.subdata(in: offset..<end)))
            offset = end
        }
        XCTAssertEqual(frames(h, rec), [Data(jpegA)])
    }

    // MARK: - Pong y errores

    func testPongStillCancelsDeadlineWhileMirroring() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0)
        h.drain()
        h.advance(10)
        XCTAssertEqual(h.sentTypes(t), ["hello", "screen", "ping"])
        var chunk = Data()
        chunk.append(imageFrame(jpegA))
        chunk.append(serverFrame(["type": "pong"]))
        h.emit(t, .data(chunk))
        h.advance(5)
        XCTAssertTrue(isConnected(h.state), "no debe decir que el servidor no responde: \(h.state)")
        XCTAssertEqual(frames(h, rec).count, 1)
    }

    func testOversizeImageHeaderDropsConnection() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0)
        h.drain()
        h.emit(t, .data(Data([0x02, 0x00, 0x10, 0x00, 0x01])))
        XCTAssertTrue(isWaitingRetry(h.state), "\(h.state)")
        XCTAssertTrue(frames(h, rec).isEmpty)
    }

    // MARK: - Reconexión y background

    func testReconnectDoesNotResumeMirroring() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0)
        h.drain()
        h.emit(t, .data(imageFrame(jpegA)))
        h.emit(t, .closed("x"))
        XCTAssertTrue(isWaitingRetry(h.state))
        h.advance(1)
        XCTAssertEqual(h.madeCount, 2)
        let t2 = h.last
        h.emit(t2, .ready)
        h.emit(t2, .data(welcomeFrame()))
        XCTAssertTrue(isConnected(h.state))
        h.emit(t2, .data(imageFrame(jpegB)))
        XCTAssertEqual(frames(h, rec), [Data(jpegA)])
        XCTAssertEqual(h.sentTypes(t2), ["hello"])

        // Con un start nuevo sí vuelve a entregar.
        h.conn.startScreen(monitor: 0)
        h.drain()
        h.emit(t2, .data(imageFrame(jpegB)))
        XCTAssertEqual(frames(h, rec), [Data(jpegA), Data(jpegB)])
    }

    func testBackgroundCancelsTransportAndNoDeliveryUntilNewStart() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0)
        h.drain()
        h.conn.enterBackground()
        h.drain()
        XCTAssertTrue(t.cancelled)
        h.conn.enterForeground()
        h.drain()
        h.reopen()
        XCTAssertEqual(h.madeCount, 2)
        let t2 = h.last
        h.emit(t2, .ready)
        h.emit(t2, .data(welcomeFrame()))
        h.emit(t2, .data(imageFrame(jpegA)))
        XCTAssertTrue(frames(h, rec).isEmpty)

        h.conn.startScreen(monitor: 0)
        h.drain()
        h.emit(t2, .data(imageFrame(jpegA)))
        XCTAssertEqual(frames(h, rec), [Data(jpegA)])
    }

    func testSwitchingDeviceDropsStaleFrames() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0)
        h.drain()
        h.emit(t, .data(imageFrame(jpegA)))
        h.conn.setTarget(Harness.deviceB)
        h.drain()
        h.queue.sync { t.emitStale(.data(imageFrame(jpegB))) }
        XCTAssertEqual(frames(h, rec), [Data(jpegA)])
    }

    // MARK: - Sin conexión

    func testStartScreenWithoutTargetReportsOffline() {
        let (h, rec) = makeIdle()
        h.conn.startScreen(monitor: 0)
        h.drain()
        XCTAssertEqual(h.queue.sync { rec.screens }, [ScreenState.inactive(error: "offline")])
        XCTAssertEqual(h.madeCount, 0)
    }

    func testStartScreenBeforeWelcomeReportsOfflineAndSendsNothing() {
        let (h, rec) = makeIdle()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        let t = h.last
        h.emit(t, .ready)
        h.conn.startScreen(monitor: 0)
        h.drain()
        XCTAssertEqual(h.queue.sync { rec.screens }, [ScreenState.inactive(error: "offline")])
        XCTAssertEqual(h.sentTypes(t), ["hello"])
        // Y tras el welcome no se entrega nada: el start fallido no queda pedido.
        h.emit(t, .data(welcomeFrame()))
        h.emit(t, .data(imageFrame(jpegA)))
        XCTAssertTrue(frames(h, rec).isEmpty)
    }

    // MARK: - Monitores

    func testRequestMonitorsRefreshSendsList() {
        let (h, t, _) = makeConnected()
        h.conn.requestMonitors(refresh: true)
        h.drain()
        let messages = screenMessages(h, t)
        XCTAssertEqual(messages.count, 1)
        XCTAssertEqual(messages.first?["action"] as? String, "list")
        XCTAssertEqual(messages.first?["refresh"] as? Bool, true)
    }

    func testRequestMonitorsOfflineDeliversEmptyListWithError() {
        let (h, rec) = makeIdle()
        h.conn.requestMonitors(refresh: true)
        h.drain()
        let lists: [(monitors: [ScreenMonitor], error: String?)] = h.queue.sync { rec.lists }
        XCTAssertEqual(lists.count, 1)
        XCTAssertTrue(lists[0].monitors.isEmpty)
        XCTAssertEqual(lists[0].error, "offline")
    }

    func testServerScreenListReachesDelegate() {
        let (h, t, rec) = makeConnected()
        let monitors: [[String: Any]] = [
            ["index": 0, "name": "Principal", "width": 1920, "height": 1080],
            ["index": 1, "name": "Lateral", "width": 1280, "height": 720]
        ]
        h.emit(t, .data(serverFrame(["type": "screenList", "monitors": monitors])))
        let lists: [(monitors: [ScreenMonitor], error: String?)] = h.queue.sync { rec.lists }
        XCTAssertEqual(lists.count, 1)
        XCTAssertNil(lists[0].error)
        XCTAssertEqual(lists[0].monitors, [
            ScreenMonitor(index: 0, name: "Principal", width: 1920, height: 1080),
            ScreenMonitor(index: 1, name: "Lateral", width: 1280, height: 720)
        ])
    }

    // MARK: - Estados

    func testScreenDelegateReceivesSameStateChanges() {
        let (h, _, rec) = makeConnected()
        let main: [ConnectionState] = h.queue.sync { h.recorder.states }
        let screen: [ConnectionState] = h.queue.sync { rec.states }
        XCTAssertEqual(main, [ConnectionState.connecting, ConnectionState.handshaking,
                              ConnectionState.connected(host: "equipo-prueba")])
        XCTAssertEqual(screen, main)
    }
}

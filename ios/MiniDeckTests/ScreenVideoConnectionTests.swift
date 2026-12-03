import XCTest
@testable import MiniDeck

/// Como ScreenRecorder, pero también anota los frames de vídeo y el desfase
/// de reloj. Todo ocurre en la cola del Harness: se lee con `h.queue.sync`.
final class VideoScreenRecorder: DeckScreenDelegate {
    var screens: [ScreenState] = []
    /// Payloads de frames 0x03 entregados al handler de vídeo.
    var videos: [Data] = []
    var jpegs: [Data] = []
    var offsets: [Double] = []
    /// Orden de llegada: "conn", "state", "video", "jpeg", "offset".
    var events: [String] = []

    func connection(_ connection: DeckConnection, screenDidChange state: ConnectionState) {
        events.append("conn")
    }

    func connection(_ connection: DeckConnection, didReceive monitors: [ScreenMonitor], error: String?) {
        events.append("list")
    }

    func connection(_ connection: DeckConnection, didReceive screen: ScreenState) {
        screens.append(screen)
        events.append("state")
    }

    func connection(_ connection: DeckConnection, didEstimateServerClockOffset offsetMs: Double) {
        offsets.append(offsetMs)
        events.append("offset")
    }

    func videoArrived(_ data: Data) {
        videos.append(data)
        events.append("video")
    }

    func jpegArrived(_ data: Data) {
        jpegs.append(data)
        events.append("jpeg")
    }
}

/// Frames 0x03 y la medida del reloj del servidor, contra DeckConnection con transporte falso.
final class ScreenVideoConnectionTests: XCTestCase {

    private let request = ScreenVideoRequest(width: 1440, height: 1080)

    private func makeIdle() -> (Harness, VideoScreenRecorder) {
        let h = Harness()
        let rec = VideoScreenRecorder()
        h.conn.screenDelegate = rec
        h.conn.setScreenVideoHandler { data in rec.videoArrived(data) }
        h.conn.setScreenFrameHandler { data in rec.jpegArrived(data) }
        h.drain()
        return (h, rec)
    }

    private func makeConnected() -> (Harness, FakeTransport, VideoScreenRecorder) {
        let (h, rec) = makeIdle()
        let t = h.connectToWelcome()
        h.drain()
        return (h, t, rec)
    }

    private func videos(_ h: Harness, _ rec: VideoScreenRecorder) -> [Data] {
        return h.queue.sync { rec.videos }
    }

    private func offsets(_ h: Harness, _ rec: VideoScreenRecorder) -> [Double] {
        return h.queue.sync { rec.offsets }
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

    private func pong(_ serverTime: Int?) -> Data {
        if let serverTime = serverTime {
            return serverFrame(["type": "pong", "t": serverTime])
        }
        return serverFrame(["type": "pong"])
    }

    // MARK: - Entrega de frames

    func testVideoFramesOnlyDeliveredAfterStart() {
        let (h, t, rec) = makeConnected()
        let payload = H264Fixture.keyframe()
        h.emit(t, .data(H264Fixture.frame(payload)))
        XCTAssertTrue(videos(h, rec).isEmpty)
        XCTAssertTrue(isConnected(h.state), "un frame de vídeo sin pedir se descarta sin cortar")

        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        h.emit(t, .data(H264Fixture.frame(payload)))
        XCTAssertEqual(videos(h, rec), [payload])
    }

    func testVideoFramesStopAfterStopScreen() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        let first = H264Fixture.keyframe(time: 1)
        h.emit(t, .data(H264Fixture.frame(first)))
        h.conn.stopScreen()
        h.drain()
        h.emit(t, .data(H264Fixture.frame(H264Fixture.pFrame(time: 2))))
        XCTAssertEqual(videos(h, rec), [first])
        XCTAssertTrue(isConnected(h.state))
    }

    func testVideoFrameBeforeWelcomeIsNotDelivered() {
        let (h, rec) = makeIdle()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        let t = h.last
        h.emit(t, .ready)
        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        h.emit(t, .data(welcomeFrame()))
        h.emit(t, .data(H264Fixture.frame(H264Fixture.keyframe())))
        XCTAssertTrue(videos(h, rec).isEmpty, "el start fallido (sin welcome) no deja el espejo pedido")
        XCTAssertEqual(h.sentTypes(t), ["hello"])
    }

    func testStateWithErrorTurnsOffVideoDelivery() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        h.emit(t, .data(serverFrame(["type": "screenState", "active": false, "error": "capture_failed"])))
        h.emit(t, .data(H264Fixture.frame(H264Fixture.keyframe())))
        XCTAssertTrue(videos(h, rec).isEmpty)
    }

    func testStaleVideoFrameFromOldTransportIsDropped() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        let first = H264Fixture.keyframe(time: 1)
        h.emit(t, .data(H264Fixture.frame(first)))
        h.conn.setTarget(Harness.deviceB)
        h.drain()
        h.queue.sync { t.emitStale(.data(H264Fixture.frame(H264Fixture.pFrame(time: 2)))) }
        XCTAssertEqual(videos(h, rec), [first])
    }

    func testOversizeVideoHeaderDropsConnection() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        h.emit(t, .data(Data([0x03, 0x00, 0x10, 0x00, 0x01])))
        XCTAssertTrue(isWaitingRetry(h.state), "\(h.state)")
        XCTAssertTrue(videos(h, rec).isEmpty)
    }

    // MARK: - Chunks

    func testVideoJsonAndJpegInOneChunkKeepOrder() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        let video1 = H264Fixture.keyframe(time: 1)
        let video2 = H264Fixture.pFrame(time: 2)
        let jpeg: [UInt8] = [0xFF, 0xD8, 0x01, 0x02]
        var chunk = Data()
        chunk.append(H264Fixture.frame(video1))
        chunk.append(serverFrame(["type": "screenState", "active": true, "monitor": 0, "codec": "h264"]))
        chunk.append(imageFrame(jpeg))
        chunk.append(H264Fixture.frame(video2))
        h.emit(t, .data(chunk))

        XCTAssertEqual(videos(h, rec), [video1, video2])
        XCTAssertEqual(h.queue.sync { rec.jpegs }, [Data(jpeg)])
        let events: [String] = h.queue.sync { rec.events }
        XCTAssertEqual(Array(events.suffix(4)), ["video", "state", "jpeg", "video"])
        XCTAssertEqual(h.queue.sync { rec.screens.count }, 1)
        XCTAssertTrue(isConnected(h.state))
    }

    func testVideoSplitInThreeByteChunksArrivesOnce() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        let payload = H264Fixture.keyframe(time: 77)
        let whole = H264Fixture.frame(payload)
        var offset = 0
        while offset < whole.count {
            let end = min(offset + 3, whole.count)
            h.emit(t, .data(whole.subdata(in: offset..<end)))
            offset = end
        }
        XCTAssertEqual(videos(h, rec), [payload])
    }

    // MARK: - Reconexión

    func testReconnectDoesNotDeliverVideoUntilNewStart() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        let first = H264Fixture.keyframe(time: 1)
        h.emit(t, .data(H264Fixture.frame(first)))
        h.emit(t, .closed("x"))
        XCTAssertTrue(isWaitingRetry(h.state))
        h.advance(1)
        XCTAssertEqual(h.madeCount, 2)
        let t2 = h.last
        h.emit(t2, .ready)
        h.emit(t2, .data(welcomeFrame()))
        XCTAssertTrue(isConnected(h.state))
        h.emit(t2, .data(H264Fixture.frame(H264Fixture.keyframe(time: 2))))
        XCTAssertEqual(videos(h, rec), [first])
        XCTAssertEqual(h.sentTypes(t2), ["hello"])

        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        let third = H264Fixture.keyframe(time: 3)
        h.emit(t2, .data(H264Fixture.frame(third)))
        XCTAssertEqual(videos(h, rec), [first, third])
    }

    // MARK: - start / ping / resync

    func testStartWithVideoSendsCodecSizeAndAProbePing() {
        let (h, t, _) = makeConnected()
        h.conn.startScreen(monitor: 1, video: request)
        h.drain()
        let messages = screenMessages(h, t)
        XCTAssertEqual(messages.count, 1)
        XCTAssertEqual(messages.first?["action"] as? String, "start")
        XCTAssertEqual(messages.first?["monitor"] as? Int, 1)
        XCTAssertEqual(messages.first?["codec"] as? String, "h264")
        XCTAssertEqual(messages.first?["width"] as? Int, 1440)
        XCTAssertEqual(messages.first?["height"] as? Int, 1080)
        XCTAssertEqual(h.sentTypes(t), ["hello", "screen", "ping"])
    }

    func testStartWithoutVideoSendsNoPing() {
        let (h, t, _) = makeConnected()
        h.conn.startScreen(monitor: 0)
        h.drain()
        XCTAssertEqual(h.sentTypes(t), ["hello", "screen"])
        XCTAssertNil(screenMessages(h, t).first?["codec"])
    }

    func testStartWithVideoWithoutConnectionSendsNoPing() {
        let (h, rec) = makeIdle()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        let t = h.last
        h.emit(t, .ready)
        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        XCTAssertEqual(h.sentTypes(t), ["hello"])
        XCTAssertEqual(h.queue.sync { rec.screens }, [ScreenState.inactive(error: "offline")])
    }

    func testResyncSendsResyncWhileMirrorIsRequested() {
        let (h, t, _) = makeConnected()
        h.conn.startScreen(monitor: 0, video: request)
        h.conn.resyncScreen()
        h.drain()
        XCTAssertEqual(actions(h, t), ["start", "resync"])
        let last = screenMessages(h, t).last
        XCTAssertEqual(last?["type"] as? String, "screen")
        XCTAssertEqual(last?["action"] as? String, "resync")
        XCTAssertEqual(last?.count, 2)
    }

    func testResyncBeforeStartSendsNothing() {
        let (h, t, _) = makeConnected()
        h.conn.resyncScreen()
        h.drain()
        XCTAssertEqual(h.sentTypes(t), ["hello"])
    }

    func testResyncAfterStopSendsNothing() {
        let (h, t, _) = makeConnected()
        h.conn.startScreen(monitor: 0, video: request)
        h.conn.stopScreen()
        h.conn.resyncScreen()
        h.drain()
        XCTAssertEqual(actions(h, t), ["start", "stop"])
    }

    func testResyncWithoutConnectionSendsNothing() {
        let (h, rec) = makeIdle()
        h.conn.resyncScreen()
        h.drain()
        XCTAssertEqual(h.madeCount, 0)
        XCTAssertTrue(h.queue.sync { rec.screens.isEmpty })
    }

    func testResyncAfterServerErrorSendsNothing() {
        let (h, t, _) = makeConnected()
        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        h.emit(t, .data(serverFrame(["type": "screenState", "active": false, "error": "capture_failed"])))
        h.conn.resyncScreen()
        h.drain()
        XCTAssertEqual(actions(h, t), ["start"])
    }

    func testResyncAfterReconnectWithoutNewStartSendsNothing() {
        let (h, t, _) = makeConnected()
        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        h.emit(t, .closed("x"))
        h.advance(1)
        let t2 = h.last
        h.emit(t2, .ready)
        h.emit(t2, .data(welcomeFrame()))
        h.conn.resyncScreen()
        h.drain()
        XCTAssertEqual(h.sentTypes(t2), ["hello"])
    }

    // MARK: - Estimación del reloj del servidor
    //
    // El FakeClock arranca en 0 y un salto grande dispararía el ping periódico
    // (a los 10 s) y su plazo: por eso las pruebas trabajan alrededor de t = 5 s.

    func testClockOffsetIsServerTimeMinusRoundTripMidpoint() {
        let (h, t, rec) = makeConnected()
        h.advance(5)
        h.conn.startScreen(monitor: 0, video: request)
        h.drain()
        h.advance(0.2)
        h.emit(t, .data(pong(500_000)))
        let got = offsets(h, rec)
        XCTAssertEqual(got.count, 1)
        // Punto medio: 5.1 s -> 5100 ms.
        XCTAssertEqual(got.first ?? 0, 500_000 - 5_100, accuracy: 0.001)
    }

    func testPongWithoutServerTimeDoesNotReportButConsumesItsPing() {
        let (h, t, rec) = makeConnected()
        h.advance(5)
        h.conn.startScreen(monitor: 0, video: request)   // ping 1 en t=5
        h.drain()
        h.advance(1)
        h.conn.startScreen(monitor: 0, video: request)   // ping 2 en t=6
        h.drain()
        h.advance(1)
        h.emit(t, .data(pong(nil)))                       // consume el ping 1, no avisa
        XCTAssertTrue(offsets(h, rec).isEmpty)
        h.advance(1)
        h.emit(t, .data(pong(100_000)))                   // es del ping 2: punto medio (6 + 8) / 2 = 7 s
        let got = offsets(h, rec)
        XCTAssertEqual(got.count, 1)
        XCTAssertEqual(got.first ?? 0, 100_000 - 7_000, accuracy: 0.001)
    }

    func testTwoPendingPingsAreMatchedInOrder() {
        let (h, t, rec) = makeConnected()
        h.advance(5)
        h.conn.startScreen(monitor: 0, video: request)   // ping 1 en t=5
        h.drain()
        h.advance(1)
        h.conn.startScreen(monitor: 0, video: request)   // ping 2 en t=6
        h.drain()
        h.advance(1)
        h.emit(t, .data(pong(100_000)))                   // (5 + 7) / 2 = 6 s
        h.advance(1)
        h.emit(t, .data(pong(200_000)))                   // (6 + 8) / 2 = 7 s
        let got = offsets(h, rec)
        XCTAssertEqual(got.count, 2)
        XCTAssertEqual(got.first ?? 0, 100_000 - 6_000, accuracy: 0.001)
        XCTAssertEqual(got.last ?? 0, 200_000 - 7_000, accuracy: 0.001)
    }

    func testPongWithoutAnyPendingPingDoesNotReport() {
        let (h, t, rec) = makeConnected()
        h.advance(5)
        h.emit(t, .data(pong(500_000)))
        XCTAssertTrue(offsets(h, rec).isEmpty)
        XCTAssertTrue(isConnected(h.state))
    }

    func testStartWithoutVideoNeverReportsAnOffset() {
        let (h, t, rec) = makeConnected()
        h.conn.startScreen(monitor: 0)
        h.drain()
        h.emit(t, .data(pong(500_000)))
        XCTAssertTrue(offsets(h, rec).isEmpty)
    }

    func testProbePongAndPeriodicPingPongAreMatchedInOrder() {
        let (h, t, rec) = makeConnected()
        h.advance(5)
        h.conn.startScreen(monitor: 0, video: request)   // sonda en t=5
        h.drain()
        h.advance(5)                                      // t=10: sale el ping periódico
        XCTAssertEqual(h.sentTypes(t), ["hello", "screen", "ping", "ping"])
        h.emit(t, .data(pong(50_000)))                    // de la sonda: (5 + 10) / 2 = 7.5 s
        h.advance(0.2)
        h.emit(t, .data(pong(60_000)))                    // del ping periódico: (10 + 10.2) / 2 = 10.1 s
        let got = offsets(h, rec)
        XCTAssertEqual(got.count, 2)
        XCTAssertEqual(got.first ?? 0, 50_000 - 7_500, accuracy: 0.001)
        XCTAssertEqual(got.last ?? 0, 60_000 - 10_100, accuracy: 0.001)
        h.advance(5)
        XCTAssertTrue(isConnected(h.state), "\(h.state)")
    }

    func testPendingPingsAreForgottenOnReconnect() {
        let (h, t, rec) = makeConnected()
        h.advance(5)
        h.conn.startScreen(monitor: 0, video: request)   // ping en t=5 que nunca se contesta
        h.drain()
        h.emit(t, .closed("x"))
        h.advance(1)                                      // reconecta en t=6
        let t2 = h.last
        h.emit(t2, .ready)
        h.emit(t2, .data(welcomeFrame()))
        h.conn.startScreen(monitor: 0, video: request)   // ping nuevo en t=6
        h.drain()
        h.advance(0.2)
        h.emit(t2, .data(pong(100_000)))
        let got = offsets(h, rec)
        XCTAssertEqual(got.count, 1)
        // Si quedara el ping viejo (t=5) saldría el punto medio 5.6 s en vez de 6.1 s.
        XCTAssertEqual(got.first ?? 0, 100_000 - 6_100, accuracy: 0.001)
    }

    func testPongAfterPlainStopStillPairsWithTheProbe() {
        let (h, t, rec) = makeConnected()
        h.advance(5)
        h.conn.startScreen(monitor: 0, video: request)
        h.conn.stopScreen()
        h.drain()
        h.advance(1)
        h.emit(t, .data(pong(100_000)))                   // (5 + 6) / 2 = 5.5 s
        let got = offsets(h, rec)
        XCTAssertEqual(got.count, 1)
        XCTAssertEqual(got.first ?? 0, 100_000 - 5_500, accuracy: 0.001)
    }
}

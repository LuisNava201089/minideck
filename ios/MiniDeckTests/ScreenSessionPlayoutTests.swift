import XCTest
import UIKit
@testable import MiniDeck

private final class PlayoutIdleProvider: IdleTimerProvider {
    var isIdleTimerDisabled = false
}

/// El colchón dentro de la sesión (B3b): revisión adversarial con una prueba
/// por caso, escalón automático por carga, motivos de cancelación de la
/// reanudación y lo que se muestra en Diagnóstico.
///
/// La sesión usa un reloj manual y un ticker manual: cada `tick()` es un
/// latido de pantalla en la hora actual del reloj.
final class ScreenSessionPlayoutTests: XCTestCase {

    private final class Rig {
        let h = Harness()
        let clock = FakeClock()
        let fake = FakeH264Decoder()
        let ticker = FakeTicker()
        let counters = VideoCounters()
        let videoQueue = DispatchQueue(label: "test.playout.video")
        private let lock = NSLock()
        private var videoDeliveries: [() -> Void] = []
        var pipeline: ScreenVideoPipeline!
        var session: ScreenSession!
        var transport: FakeTransport!

        init(target: TimeInterval = 0.060) {
            pipeline = ScreenVideoPipeline(decoder: fake, queue: videoQueue, deliver: { [weak self] block in
                guard let self = self else { return }
                self.lock.lock()
                self.videoDeliveries.append(block)
                self.lock.unlock()
            }, counters: counters, delivery: .inOrder)
            session = ScreenSession(connection: h.conn, clock: clock,
                                    decoder: ScreenDecoder(queue: DispatchQueue(label: "test.playout.decode"), deliver: { _ in }),
                                    pipeline: pipeline,
                                    playout: ScreenSession.Playout(config: ScreenPlayoutConfig(targetDelay: target),
                                                                   ticker: ticker))
            h.conn.screenDelegate = nil
            transport = h.connectToWelcome()
            h.drain()
        }

        func deliver(_ state: ConnectionState) {
            session.connection(h.conn, screenDidChange: state)
            h.drain()
        }

        func connect() {
            deliver(.connected(host: "equipo-prueba"))
        }

        func start() {
            connect()
            session.start()
            h.drain()
        }

        func flush() {
            videoQueue.sync {}
            lock.lock()
            let blocks = videoDeliveries
            videoDeliveries = []
            lock.unlock()
            blocks.forEach { $0() }
        }

        var pendingDeliveries: Int {
            lock.lock()
            defer { lock.unlock() }
            return videoDeliveries.count
        }

        func feed(_ payload: Data) {
            pipeline.submit(payload)
            flush()
        }

        func tick() {
            ticker.fire()
        }

        /// Avanza el reloj y da un latido.
        func tick(after seconds: TimeInterval) {
            clock.advance(by: seconds)
            ticker.fire()
        }

        /// Acciones de video mandadas (start, stop, resync). Sin "list": la pide
        /// la vista al engancharse y no es parte del ciclo del video.
        func actions() -> [String] {
            h.drain()
            return h.sent(transport).filter { ($0["type"] as? String) == "screen" }
                .compactMap { $0["action"] as? String }
                .filter { $0 != "list" }
        }

        func lastScreen() -> [String: Any]? {
            h.drain()
            return h.sent(transport).filter {
                ($0["type"] as? String) == "screen" && ($0["action"] as? String) != "list"
            }.last
        }

        func twoMonitors() {
            session.connection(h.conn, didReceive: [
                ScreenMonitor(index: 0, name: "Pantalla 1", width: 2560, height: 1440),
                ScreenMonitor(index: 3, name: "Pantalla 2", width: 1920, height: 1080)
            ], error: nil)
        }

        func goBackground() {
            session.enterBackground()
            h.conn.enterBackground()
            h.drain()
            deliver(.paused)
        }

        func comeBack() {
            session.enterForeground()
            h.conn.enterForeground()
            h.drain()
            h.reopen()
            let fresh = h.last
            deliver(.connecting)
            h.emit(fresh, .ready)
            deliver(.handshaking)
            h.emit(fresh, .data(welcomeFrame()))
            deliver(.connected(host: "equipo-prueba"))
            transport = fresh
        }

        var lastVideoTime: UInt32? {
            if case .video(let frame)? = session.lastFrame { return frame.serverTime }
            return nil
        }
    }

    private final class ViewSpy: ScreenSessionObserver {
        private(set) var shown: [UInt32] = []
        private(set) var widths: [Int] = []
        private(set) var halts = 0

        func screenSessionDidChange(_ session: ScreenSession) {}
        func screenSession(_ session: ScreenSession, show frame: ScreenFrame) {
            if case .video(let video) = frame {
                shown.append(video.serverTime)
                widths.append(video.width)
            }
        }
        func screenSessionDidHalt(_ session: ScreenSession) {
            halts += 1
        }
        func screenSessionWantsControls(_ session: ScreenSession) {}
    }

    /// Cuadros que llegan por tick (60 Hz): en cada tick se avanza el reloj,
    /// entra lo que llega, se entrega y late la pantalla. Devuelve, por cuadro
    /// mostrado, el tick en que se vio.
    @discardableResult
    private func play(_ rig: Rig, _ view: ViewSpy, arrivals: [Int: [UInt32]], ticks: Int,
                      keyframeAt firstMs: UInt32? = nil) -> [UInt32: Int] {
        var seenAt: [UInt32: Int] = [:]
        for index in 0...ticks {
            if index > 0 { rig.clock.advance(by: 1.0 / 60) }
            for ms in arrivals[index] ?? [] {
                rig.pipeline.submit(ms == firstMs ? H264Fixture.keyframe(time: ms) : H264Fixture.pFrame(time: ms))
            }
            rig.flush()
            let before = view.shown.count
            rig.tick()
            for ms in view.shown[before...] where seenAt[ms] == nil {
                seenAt[ms] = index
            }
        }
        return seenAt
    }

    // MARK: - Retraso objetivo y ticker

    func testAttachedFramesWaitTheTargetDelay() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.tick()
        XCTAssertEqual(view.shown, [], "no sale apenas llega")
        rig.tick(after: 0.059)
        XCTAssertEqual(view.shown, [])
        rig.tick(after: 0.002)
        XCTAssertEqual(view.shown, [0])
        XCTAssertEqual(rig.session.stats.framesShown, 1)
        XCTAssertEqual(rig.lastVideoTime, 0)
    }

    func testTheTickerRunsOnlyWhileRunningWithAViewAttached() {
        let rig = Rig()
        let view = ViewSpy()
        rig.connect()
        rig.session.attach(view)
        XCTAssertFalse(rig.ticker.isRunning, "detenido: sin ticker")
        rig.session.start()
        XCTAssertTrue(rig.ticker.isRunning)
        rig.session.pause()
        XCTAssertFalse(rig.ticker.isRunning)
        rig.session.start()
        XCTAssertTrue(rig.ticker.isRunning)
        rig.session.detach(view)
        XCTAssertFalse(rig.ticker.isRunning, "fuera de vista: sin ticker")
        rig.session.attach(view)
        XCTAssertTrue(rig.ticker.isRunning)
        rig.session.stop()
        XCTAssertFalse(rig.ticker.isRunning)
    }

    func testOffscreenFramesSkipTheBufferAndTheTickerStaysOff() {
        let rig = Rig()
        rig.start()
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.feed(H264Fixture.pFrame(time: 33))
        rig.feed(H264Fixture.pFrame(time: 67))
        XCTAssertFalse(rig.ticker.isRunning)
        XCTAssertEqual(rig.session.bufferedCount, 0)
        XCTAssertEqual(rig.lastVideoTime, 67, "directo a lastFrame, el más nuevo")
        XCTAssertEqual(rig.session.stats.framesOffscreen, 3)
    }

    // MARK: - Adversarial: colchón vaciándose y llenándose a ráfagas

    func testBufferDrainsAndRefillsInBurstsWithoutFreezingOrRepeating() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        var arrivals: [Int: [UInt32]] = [:]
        // 0..9 parejos; 10..15 retenidos 200 ms por la Wi-Fi y llegan juntos; 16..25 parejos.
        for k in 0..<10 { arrivals[2 * k, default: []].append(playoutMs(k)) }
        for k in 10..<16 { arrivals[31, default: []].append(playoutMs(k)) }
        for k in 16..<26 { arrivals[2 * k, default: []].append(playoutMs(k)) }
        // Hasta 2 ticks después del último cuadro (más, y sería otro vacío).
        let seenAt = play(rig, view, arrivals: arrivals, ticks: 56, keyframeAt: 0)

        XCTAssertEqual(view.shown, (0..<26).map { playoutMs($0) }, "todos, en orden, una vez")
        XCTAssertEqual(view.halts, 0, "vacío no es detener: la imagen se queda")
        XCTAssertNotNil(rig.session.lastFrame)
        XCTAssertEqual(rig.session.mode, .running)
        XCTAssertEqual(rig.session.stats.underruns, 1, "un vacío durante el corte")
        let burst = (10..<16).compactMap { seenAt[playoutMs($0)] }
        XCTAssertEqual(burst.count, 6)
        for i in stride(from: 1, to: burst.count, by: 1) {
            XCTAssertEqual(burst[i] - burst[i - 1], 1, "los atrasados salen uno por tick")
        }
        XCTAssertEqual(rig.actions(), ["start"], "ni stop ni resync")
        XCTAssertEqual(rig.fake.invalidateCount, 0)
    }

    func testABigBurstIsTrimmedButTheDecoderGetsEveryFrame() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        var arrivals: [Int: [UInt32]] = [:]
        for k in 0..<4 { arrivals[2 * k, default: []].append(playoutMs(k)) }
        // 12 cuadros (367 ms) tras un corte, en dos latidos seguidos: cada vuelta
        // al hilo principal trae 6 (bajo el tope de 8 del pipeline), así que el
        // exceso se junta en el colchón y es el colchón el que recorta.
        for k in 4..<10 { arrivals[40, default: []].append(playoutMs(k)) }
        for k in 10..<16 { arrivals[41, default: []].append(playoutMs(k)) }
        play(rig, view, arrivals: arrivals, ticks: 60, keyframeAt: 0)

        XCTAssertEqual(rig.counters.overwritten, 0, "nada se pisó antes de llegar al colchón")
        XCTAssertGreaterThan(rig.session.stats.framesDropped, 0, "se recortó el colchón")
        XCTAssertEqual(rig.fake.decodeCalls.count, 16, "el decodificador recibió todos")
        XCTAssertEqual(rig.fake.invalidateCount, 0, "no se tocó el decodificador")
        XCTAssertEqual(rig.actions(), ["start"], "sin resync: no hace falta keyframe")
        XCTAssertEqual(view.shown, view.shown.sorted(), "nunca hacia atrás")
        XCTAssertEqual(Set(view.shown).count, view.shown.count, "ninguno dos veces")
        XCTAssertEqual(view.shown.last, playoutMs(15), "termina en el más nuevo")
    }

    func testTwelveInOneTurnCountTheFourOverTheCapAsOverwritten() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        // 12 decodificados antes de una sola vuelta al hilo principal.
        rig.pipeline.submit(H264Fixture.keyframe(time: playoutMs(0)))
        for k in 1..<12 {
            rig.pipeline.submit(H264Fixture.pFrame(time: playoutMs(k)))
        }
        rig.flush()
        XCTAssertEqual(rig.fake.decodeCalls.count, 12, "el decodificador recibió todos")
        XCTAssertEqual(rig.counters.overwritten, 4, "los 4 sobre el tope de 8 quedan en cuadros pisados")
        XCTAssertEqual(rig.session.stats.framesDecoded, 8, "a la sesión llegan los 8 más nuevos")
    }

    // MARK: - Adversarial: cambio de escalón en medio de un keyframe

    func testStepChangeInTheMiddleOfAKeyframeNeverShowsTheOldSize() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.tick(after: 0.07)
        XCTAssertEqual(view.shown, [0])
        // Uno ya decodificado, esperando en el colchón.
        rig.feed(H264Fixture.pFrame(time: 33))
        // Y la cola atascada a medio keyframe: 13 esperando.
        rig.videoQueue.suspend()
        rig.pipeline.submit(H264Fixture.keyframe(time: 67))
        for k in 3..<15 {
            rig.pipeline.submit(H264Fixture.pFrame(time: playoutMs(k)))
        }
        XCTAssertGreaterThanOrEqual(rig.pipeline.depth, ScreenLoadGovernor.highDepth)
        rig.tick()
        rig.tick(after: ScreenLoadGovernor.sustain)
        XCTAssertEqual(rig.actions(), ["start", "start"], "bajó de escalón")
        XCTAssertEqual(rig.lastScreen()?["width"] as? Int, 1280)
        XCTAssertEqual(rig.session.ladder.current, .h264(width: 1280, height: 960))
        XCTAssertEqual(rig.session.stats.loadDrops, 1)
        XCTAssertEqual(rig.session.bufferedCount, 0)

        rig.videoQueue.resume()
        rig.flush()
        rig.tick(after: 0.5)
        XCTAssertEqual(view.shown, [0], "nada del tamaño viejo: ni lo del colchón ni lo encolado")
        XCTAssertEqual(rig.fake.decodeCalls.count, 2, "lo encolado antes del cambio no se decodifica")

        rig.fake.size = (width: 1280, height: 960)
        rig.feed(H264Fixture.keyframe(time: 2000))
        rig.tick(after: 0.07)
        XCTAssertEqual(view.shown, [0, 2000])
        XCTAssertEqual(view.widths.last, 1280)
        XCTAssertEqual(rig.fake.configureCalls.count, 2, "el keyframe nuevo configura")
        XCTAssertEqual(rig.session.mode, .running)
    }

    // MARK: - Adversarial: segundo plano con el colchón lleno

    func testBackgroundWithAFullBufferDropsItAndNothingShowsLater() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.feed(H264Fixture.pFrame(time: 33))
        rig.feed(H264Fixture.pFrame(time: 67))
        XCTAssertEqual(rig.session.bufferedCount, 3, "de partida, colchón lleno")
        rig.goBackground()
        XCTAssertEqual(rig.session.mode, .suspended)
        XCTAssertFalse(rig.ticker.isRunning)
        XCTAssertEqual(rig.session.bufferedCount, 0)
        XCTAssertNil(rig.session.lastFrame)
        rig.clock.advance(by: 1)
        rig.ticker.onTick?()    // un latido rezagado
        XCTAssertEqual(view.shown, [], "nada de lo de antes del segundo plano")

        rig.comeBack()
        XCTAssertEqual(rig.session.mode, .running)
        XCTAssertTrue(rig.ticker.isRunning, "la vista sigue enganchada: vuelve el ticker")
        rig.feed(H264Fixture.keyframe(time: 5000))
        rig.tick(after: 0.07)
        XCTAssertEqual(view.shown, [5000])
    }

    // MARK: - Adversarial: cuadros después de detener

    func testFramesArrivingAfterStopAreNeverShown() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.feed(H264Fixture.pFrame(time: 33))
        rig.pipeline.submit(H264Fixture.pFrame(time: 67))
        rig.videoQueue.sync {}
        XCTAssertEqual(rig.pendingDeliveries, 1, "de partida hay uno decodificado sin entregar")
        rig.session.stop()
        rig.flush()
        rig.pipeline.onFrame?(ScreenVideoFrame(image: FakeH264Decoder.makeBuffer(), serverTime: 99, width: 64, height: 48))
        rig.clock.advance(by: 1)
        rig.ticker.onTick?()
        XCTAssertEqual(view.shown, [])
        XCTAssertNil(rig.session.lastFrame)
        XCTAssertEqual(rig.session.bufferedCount, 0)
        XCTAssertFalse(rig.ticker.isRunning)
        XCTAssertEqual(rig.session.mode, .stopped)
    }

    func testFramesAfterPauseAreNeverShown() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.session.pause()
        rig.pipeline.onFrame?(ScreenVideoFrame(image: FakeH264Decoder.makeBuffer(), serverTime: 99, width: 64, height: 48))
        rig.clock.advance(by: 1)
        rig.ticker.onTick?()
        XCTAssertEqual(view.shown, [])
        XCTAssertEqual(rig.session.bufferedCount, 0)
    }

    // MARK: - Adversarial: monitor, memoria y vista

    func testChangingMonitorWithAFullBufferNeverShowsTheOldMonitor() {
        let rig = Rig()
        let view = ViewSpy()
        rig.connect()
        rig.twoMonitors()
        rig.session.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.feed(H264Fixture.pFrame(time: 33))
        rig.session.selectMonitor(position: 1)
        XCTAssertEqual(rig.session.bufferedCount, 0)
        rig.tick(after: 1)
        XCTAssertEqual(view.shown, [])
        XCTAssertEqual(rig.lastScreen()?["monitor"] as? Int, 3)
    }

    func testMemoryWarningLeavesOneFrameInTheBufferAndTheVideoGoesOn() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.feed(H264Fixture.pFrame(time: 33))
        rig.feed(H264Fixture.pFrame(time: 67))
        rig.session.didReceiveMemoryWarning()
        XCTAssertEqual(rig.session.bufferedCount, 1)
        XCTAssertNil(rig.session.lastFrame)
        XCTAssertEqual(rig.session.mode, .running)
        rig.tick(after: 0.2)
        XCTAssertEqual(view.shown, [67], "sale el más nuevo")
        XCTAssertEqual(rig.fake.invalidateCount, 0)
    }

    func testLeavingTheViewWithAFullBufferKeepsTheNewestAndStopsNothing() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.feed(H264Fixture.pFrame(time: 33))
        rig.feed(H264Fixture.pFrame(time: 67))
        rig.session.detach(view)
        XCTAssertFalse(rig.ticker.isRunning)
        XCTAssertEqual(rig.session.bufferedCount, 0)
        XCTAssertEqual(rig.lastVideoTime, 67, "el más nuevo queda guardado")
        XCTAssertEqual(rig.session.mode, .running)
        XCTAssertEqual(rig.actions(), ["start"], "cambiar de vista no detiene ni reinicia")
        XCTAssertEqual(rig.fake.invalidateCount, 0)
        rig.feed(H264Fixture.pFrame(time: 100))
        XCTAssertEqual(rig.lastVideoTime, 100)
    }

    func testAttachingStartsWithAnEmptyBufferAndTheLastFrame() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.feed(H264Fixture.pFrame(time: 33))
        rig.session.attach(view)
        XCTAssertEqual(view.shown, [33], "el último cuadro al instante")
        XCTAssertEqual(rig.session.bufferedCount, 0)
        XCTAssertTrue(rig.ticker.isRunning)
        rig.feed(H264Fixture.pFrame(time: 67))
        rig.tick(after: 0.07)
        XCTAssertEqual(view.shown, [33, 67])
    }

    func testRapidAttachAndDetachNeverStopsTheVideoNorGoesBackInTime() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.feed(H264Fixture.keyframe(time: 0))
        var ms: UInt32 = 0
        for round in 0..<20 {
            rig.session.attach(view)
            XCTAssertTrue(rig.ticker.isRunning, "vuelta \(round)")
            XCTAssertEqual(rig.session.bufferedCount, 0, "el colchón parte vacío")
            if round % 3 == 0 { rig.session.attach(view) }      // doble aviso
            ms += 33
            rig.feed(H264Fixture.pFrame(time: ms))
            if round % 2 == 0 { rig.tick(after: 0.07) } else { rig.tick(after: 0.01) }
            rig.session.detach(view)
            XCTAssertFalse(rig.ticker.isRunning, "vuelta \(round)")
            XCTAssertEqual(rig.session.bufferedCount, 0)
            if round % 4 == 0 { rig.session.detach(view) }      // doble aviso
            ms += 33
            rig.feed(H264Fixture.pFrame(time: ms))
            XCTAssertEqual(rig.lastVideoTime, ms)
        }
        XCTAssertEqual(view.shown, view.shown.sorted(), "nunca un cuadro más viejo que uno ya visto")
        XCTAssertEqual(rig.ticker.starts, rig.ticker.stops, "cada arranque con su pausa")
        XCTAssertEqual(rig.actions(), ["start"])
        XCTAssertEqual(rig.fake.invalidateCount, 0)
        XCTAssertEqual(rig.session.mode, .running)
    }

    func testTheSessionIsReleasedWhileItsTickerRuns() {
        weak var released: ScreenSession?
        let ticker = FakeTicker()
        let view = ViewSpy()
        let h = Harness()
        autoreleasepool {
            let session = ScreenSession(connection: h.conn, clock: FakeClock(),
                                        playout: ScreenSession.Playout(config: ScreenPlayoutConfig(targetDelay: 0.06),
                                                                       ticker: ticker))
            session.connection(h.conn, screenDidChange: .connected(host: "equipo-prueba"))
            session.attach(view)
            session.start()
            XCTAssertTrue(ticker.isRunning)
            released = session
        }
        XCTAssertNil(released, "el ticker no retiene a la sesión")
        ticker.onTick?()
    }

    func testTheDisplayLinkTickerRunsAndDoesNotRetainItself() {
        weak var released: DisplayLinkTicker?
        autoreleasepool {
            let ticker = DisplayLinkTicker()
            ticker.start()
            XCTAssertTrue(ticker.isRunning)
            ticker.stop()
            XCTAssertFalse(ticker.isRunning)
            ticker.start()
            released = ticker
        }
        XCTAssertNil(released, "el CADisplayLink no retiene al ticker")
    }

    // MARK: - Escalón automático

    private func congest(_ rig: Rig) {
        rig.videoQueue.suspend()
        for k in 0..<ScreenLoadGovernor.highDepth {
            rig.pipeline.submit(H264Fixture.pFrame(time: playoutMs(100 + k)))
        }
        rig.tick()
        rig.tick(after: ScreenLoadGovernor.sustain)
        rig.videoQueue.resume()
        rig.flush()
    }

    func testSustainedQueueStepsDownAndSixtyCalmSecondsStepBackUp() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        congest(rig)
        XCTAssertEqual(rig.lastScreen()?["width"] as? Int, 1280)
        XCTAssertTrue(rig.session.notice?.contains("1280×960") ?? false)
        for _ in 0..<59 { rig.tick(after: 1) }
        XCTAssertEqual(rig.actions(), ["start", "start"], "antes de 60 s tranquilo no sube")
        rig.tick(after: 2)
        XCTAssertEqual(rig.actions(), ["start", "start", "start"])
        XCTAssertEqual(rig.lastScreen()?["width"] as? Int, 1440)
        XCTAssertEqual(rig.session.stats.loadRaises, 1)
        XCTAssertTrue(rig.session.notice?.contains("1440×1080") ?? false)
    }

    func testAFailureRestartsTheCalmBeforeSteppingUp() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        congest(rig)
        for _ in 0..<30 { rig.tick(after: 1) }
        rig.pipeline.onFailure?(.tooSlow)
        XCTAssertEqual(rig.actions(), ["start", "start", "resync"])
        for _ in 0..<45 { rig.tick(after: 1) }
        XCTAssertEqual(rig.actions(), ["start", "start", "resync"], "la calma volvió a contar desde el fallo")
        for _ in 0..<20 { rig.tick(after: 1) }
        XCTAssertEqual(rig.lastScreen()?["width"] as? Int, 1440)
    }

    func testTheAutomaticStepNeverGoesToJpeg() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        congest(rig)
        congest(rig)
        XCTAssertEqual(rig.actions(), ["start", "start"], "en 1280×960 la carga no baja más")
        XCTAssertEqual(rig.session.ladder.current, .h264(width: 1280, height: 960))
    }

    func testTheLoadIsAlsoWatchedOffscreen() {
        let rig = Rig()
        rig.start()
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.videoQueue.suspend()
        for k in 0..<ScreenLoadGovernor.highDepth {
            rig.pipeline.submit(H264Fixture.pFrame(time: playoutMs(100 + k)))
        }
        // Sin vista no hay ticker: se mide al llegar cada cuadro (aquí, dos que
        // salieron de la cola mientras seguía alta).
        let late = ScreenVideoFrame(image: FakeH264Decoder.makeBuffer(), serverTime: 50, width: 64, height: 48)
        rig.pipeline.onFrame?(late)
        rig.clock.advance(by: ScreenLoadGovernor.sustain)
        rig.pipeline.onFrame?(late)
        rig.videoQueue.resume()
        rig.flush()
        XCTAssertFalse(rig.ticker.isRunning)
        XCTAssertEqual(rig.lastScreen()?["width"] as? Int, 1280)
    }

    // MARK: - Motivo de cancelación de la reanudación

    private func suspended() -> Rig {
        let rig = Rig()
        rig.start()
        rig.goBackground()
        XCTAssertEqual(rig.session.mode, .suspended, "de partida hay una reanudación pendiente")
        return rig
    }

    func testStopWhileSuspendedSaysStop() {
        let rig = suspended()
        rig.session.stop()
        XCTAssertEqual(rig.session.lastResumeCancel, .stopped)
    }

    func testDeviceChangeWhileSuspendedSaysDevice() {
        let rig = suspended()
        rig.session.connection(rig.h.conn, didChangeTarget: Harness.deviceB)
        XCTAssertEqual(rig.session.lastResumeCancel, .deviceChanged)
    }

    func testNoDeviceWhileSuspendedSaysDevice() {
        let rig = suspended()
        rig.session.enterForeground()
        rig.deliver(.idle)
        XCTAssertEqual(rig.session.lastResumeCancel, .deviceChanged)
    }

    func testAuthRejectedWhileSuspendedSaysRejected() {
        let rig = suspended()
        rig.session.enterForeground()
        rig.deliver(.authRejected)
        XCTAssertEqual(rig.session.lastResumeCancel, .authRejected)
    }

    func testMissingTokenWhileSuspendedSaysMissingToken() {
        let rig = suspended()
        rig.session.enterForeground()
        rig.deliver(.missingToken)
        XCTAssertEqual(rig.session.lastResumeCancel, .missingToken)
    }

    func testTimeoutWhileSuspendedSaysTimeout() {
        let rig = suspended()
        rig.session.enterForeground()
        rig.clock.advance(by: ScreenSession.resumeTimeout)
        XCTAssertEqual(rig.session.lastResumeCancel, .timedOut)
    }

    func testDropBeforeBackgroundSaysDropped() {
        let rig = Rig()
        rig.start()
        rig.session.enterBackground()
        rig.deliver(.waitingRetry(seconds: 1, reason: "El servidor cerró la conexión"))
        XCTAssertEqual(rig.session.mode, .stopped)
        XCTAssertEqual(rig.session.lastResumeCancel, .droppedBeforeBackground)
        XCTAssertEqual(ScreenSession.ResumeCancel.droppedBeforeBackground.text,
                       "se cortó antes de pasar a segundo plano")
    }

    func testEveryCauseHasItsOwnText() {
        let causes: [ScreenSession.ResumeCancel] = [.stopped, .deviceChanged, .authRejected,
                                                    .missingToken, .timedOut, .droppedBeforeBackground]
        let texts = causes.map { $0.text }
        XCTAssertFalse(texts.contains(where: { $0.isEmpty }))
        XCTAssertEqual(Set(texts).count, 6, "seis causas, seis textos")
    }

    func testANewSuspensionForgetsTheOldCause() {
        let rig = suspended()
        rig.session.stop()
        XCTAssertEqual(rig.session.lastResumeCancel, .stopped)
        rig.comeBack()
        XCTAssertEqual(rig.session.mode, .stopped, "cancelada: no se reanuda")
        rig.session.start()
        rig.h.drain()
        rig.goBackground()
        XCTAssertNil(rig.session.lastResumeCancel)
    }

    func testTheContainerRecordsTheRealCause() {
        let suite = "test.playout.root"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        let rig = Rig()
        let counters = VideoCounters()
        // El contenedor va sobre una conexión aparte, sin equipo (como en
        // VideoCountersTests): la del rig ya está conectada y el contenedor le
        // cambiaría el equipo al cargarse. Solo importa que observe el modo.
        let other = Harness()
        let root = RootContainerViewController(store: DeviceStore(defaults: defaults), tokens: FakeTokenStore(),
                                               idleTimer: IdleTimerController(provider: PlayoutIdleProvider(), clock: FakeClock()),
                                               launchedAt: Date(), connection: other.conn, screenSession: rig.session,
                                               settings: AppSettings(defaults: defaults),
                                               brightness: BrightnessController(screen: FakeScreen(0.8)),
                                               stats: AppStats(), counters: counters, clock: FakeClock())
        root.loadViewIfNeeded()
        other.conn.delegate = other.recorder
        rig.session.modeObserver = root
        rig.start()
        rig.goBackground()
        rig.session.enterForeground()
        rig.clock.advance(by: ScreenSession.resumeTimeout)
        let turn = expectation(description: "vuelta del hilo principal")
        DispatchQueue.main.async { turn.fulfill() }
        wait(for: [turn], timeout: 2)
        XCTAssertEqual(counters.lastResume, .cancelled(reason: ScreenSession.ResumeCancel.timedOut.text))
        defaults.removePersistentDomain(forName: suite)
    }

    // MARK: - Diferidos: último fallo y fps

    func testTheLastDecoderFailureTextIsKept() {
        let rig = Rig()
        rig.fake.decodeFailures = [2: .decodeFailed(-12909)]
        rig.start()
        XCTAssertNil(rig.session.lastDecoderError)
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.feed(H264Fixture.pFrame(time: 33))
        XCTAssertEqual(rig.session.lastDecoderError, "error -12909")
    }

    func testDecodedAndShownFpsAreMeasuredApart() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.feed(H264Fixture.pFrame(time: 33))
        rig.feed(H264Fixture.pFrame(time: 67))
        rig.feed(H264Fixture.pFrame(time: 100))
        XCTAssertEqual(rig.session.decodedFps, 2, accuracy: 0.01, "4 cuadros en la ventana de 2 s")
        XCTAssertEqual(rig.session.shownFps, 0, accuracy: 0.01, "todavía en el colchón")
        for _ in 0..<10 { rig.tick(after: 1.0 / 60) }
        XCTAssertEqual(view.shown.count, 4)
        XCTAssertEqual(rig.session.shownFps, 2, accuracy: 0.01)
    }

    func testBufferDelayIsMeasuredFromArrivalToScreen() {
        let rig = Rig()
        let view = ViewSpy()
        rig.start()
        rig.session.attach(view)
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.tick(after: 0.1)
        let delay = rig.session.bufferDelay
        XCTAssertEqual(delay?.p50 ?? -1, 100, accuracy: 0.5, "ms reales de llegada a pantalla")
    }

    // MARK: - App

    func testTheAppSessionUsesTheBufferAndInOrderDelivery() {
        let session = ScreenSession.forApp(connection: Harness().conn, counters: VideoCounters())
        XCTAssertEqual(session.playoutConfig?.targetDelay, 0.060)
        XCTAssertEqual(ScreenPlayoutConfig.appTargetDelay, 0.060)
        XCTAssertEqual(session.videoDelivery, .inOrder)
        XCTAssertTrue(session.playoutTicker is DisplayLinkTicker)
    }

    // MARK: - Diagnóstico

    func testReportShowsBufferJitterFpsOverwrittenAndTheLastFailure() {
        let suite = "test.playout.report"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        let box = PlayoutClockBox()
        box.now = 100
        let counters = VideoCounters(now: { box.now })
        counters.noteOverwritten()
        counters.noteOverwritten()
        counters.noteArrival(at: 100, serverTime: 0)
        counters.noteArrival(at: 100.033, serverTime: 33)
        counters.noteArrival(at: 100.133, serverTime: 67)
        counters.noteArrival(at: 100.166, serverTime: 100)
        box.now = 100.2

        let rig = Rig()
        rig.fake.decodeFailures = [2: .decodeFailed(-12909)]
        rig.start()
        rig.feed(H264Fixture.keyframe(time: 0))
        rig.feed(H264Fixture.pFrame(time: 33))

        let system = SystemSnapshot(appVersion: "0.6.0", build: "1", iosVersion: "12.5.7", model: "iPad4,4",
                                    uptime: 10, memoryMB: nil, maxMemoryMB: nil, cpuPercent: nil, thermal: "normal")
        let text = DiagnosticsReport.text(system: system, session: rig.session, stats: AppStats(),
                                          store: DeviceStore(defaults: defaults), tokens: FakeTokenStore(),
                                          idle: IdleTimerController(provider: PlayoutIdleProvider(), clock: FakeClock()),
                                          launchedAt: Date(), counters: counters)
        XCTAssertTrue(text.contains("variación de llegada (30 s): p50 0 ms · p95 66 ms"), text)
        XCTAssertTrue(text.contains("colchón: objetivo 60 ms"), text)
        XCTAssertTrue(text.contains("cuadros pisados en la entrega: 2"), text)
        XCTAssertTrue(text.contains("fps decodificados: "), text)
        XCTAssertTrue(text.contains(" · mostrados: "), text)
        XCTAssertTrue(text.contains("último fallo del decodificador: error -12909"), text)
        XCTAssertTrue(text.contains("escalones automáticos: bajadas 0 · subidas 0"), text)
        XCTAssertTrue(text.contains("cola máxima: "), "las líneas de antes siguen")

        let plain = DiagnosticsReport.text(system: system, session: ScreenSession(connection: Harness().conn, clock: FakeClock()),
                                           stats: AppStats(), store: DeviceStore(defaults: defaults), tokens: FakeTokenStore(),
                                           idle: IdleTimerController(provider: PlayoutIdleProvider(), clock: FakeClock()),
                                           launchedAt: Date())
        XCTAssertTrue(plain.contains("colchón: apagado"), plain)
        XCTAssertTrue(plain.contains("variación de llegada (30 s): —"), plain)
        XCTAssertTrue(plain.contains("último fallo del decodificador: —"), plain)
        defaults.removePersistentDomain(forName: suite)
    }
}

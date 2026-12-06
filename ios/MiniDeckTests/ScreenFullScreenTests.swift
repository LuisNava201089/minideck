import XCTest
import UIKit
@testable import MiniDeck

/// Pantalla completa, video H.264 y respaldo en la pestaña Pantalla.
///
/// Igual que ScreenViewControllerTests: los avisos de la conexión se entregan a
/// mano desde el hilo principal, el reloj es manual y las entregas de los dos
/// decodificadores (JPEG y video) se corren con `flushDecoder` / `flushVideo`.
final class ScreenFullScreenTests: XCTestCase {

    private var h: Harness!
    private var transport: FakeTransport!
    private var clock: FakeClock!
    private var decodeQueue: DispatchQueue!
    private var videoQueue: DispatchQueue!
    private var deliveries: [() -> Void] = []
    private var videoDeliveries: [() -> Void] = []
    private let lock = NSLock()
    private var fake: FakeH264Decoder!
    private var decoder: ScreenDecoder!
    private var pipeline: ScreenVideoPipeline!
    private var session: ScreenSession!
    private var vc: ScreenViewController!

    override func setUp() {
        super.setUp()
        h = Harness()
        clock = FakeClock()
        decodeQueue = DispatchQueue(label: "test.fullscreen.decode")
        videoQueue = DispatchQueue(label: "test.fullscreen.video")
        deliveries = []
        videoDeliveries = []
        fake = FakeH264Decoder()
        decoder = ScreenDecoder(queue: decodeQueue, deliver: { [weak self] block in
            guard let self = self else { return }
            self.lock.lock()
            self.deliveries.append(block)
            self.lock.unlock()
        })
        pipeline = ScreenVideoPipeline(decoder: fake, queue: videoQueue, deliver: { [weak self] block in
            guard let self = self else { return }
            self.lock.lock()
            self.videoDeliveries.append(block)
            self.lock.unlock()
        })
        session = ScreenSession(connection: h.conn, clock: clock, decoder: decoder, pipeline: pipeline)
        vc = ScreenViewController(session: session,
                                  diagnostics: { "diagnóstico de prueba" },
                                  clock: clock)
        h.conn.screenDelegate = nil
        transport = h.connectToWelcome()
        h.drain()
        vc.loadViewIfNeeded()
        vc.viewWillAppear(false)
    }

    override func tearDown() {
        vc = nil
        session = nil
        pipeline = nil
        decoder = nil
        fake = nil
        transport = nil
        h = nil
        super.tearDown()
    }

    // MARK: - Ayudas

    private func connect() {
        session.connection(h.conn, screenDidChange: .connected(host: "equipo-prueba"))
        h.drain()
    }

    /// Conectado y con el espejo iniciado.
    private func startRunning() {
        connect()
        vc.startTapped()
    }

    private func screenMessages() -> [[String: Any]] {
        h.drain()
        return h.sent(transport).filter { ($0["type"] as? String) == "screen" }
    }

    private func actions() -> [String] {
        return screenMessages().compactMap { $0["action"] as? String }
    }

    private func flushDecoder() {
        decodeQueue.sync {}
        lock.lock()
        let blocks = deliveries
        deliveries = []
        lock.unlock()
        blocks.forEach { $0() }
    }

    private func flushVideo() {
        videoQueue.sync {}
        lock.lock()
        let blocks = videoDeliveries
        videoDeliveries = []
        lock.unlock()
        blocks.forEach { $0() }
    }

    /// Manda un payload de video al pipeline y entrega lo que salga.
    private func feedVideo(_ payload: Data) {
        pipeline.submit(payload)
        flushVideo()
    }

    private func isShown(_ view: UIView) -> Bool {
        return !view.isHidden
    }

    private func controlsAreShown() -> Bool {
        return isShown(vc.controlsView)
    }

    private func advance(_ seconds: TimeInterval) {
        clock.advance(by: seconds)
    }

    private var timeout: TimeInterval {
        return ScreenViewController.controlsTimeout
    }

    private func assertWindowed(file: StaticString = #file, line: UInt = #line) {
        XCTAssertFalse(vc.isFullScreen, file: file, line: line)
        XCTAssertFalse(vc.prefersStatusBarHidden, file: file, line: line)
        XCTAssertTrue(vc.controlsVisible, file: file, line: line)
        XCTAssertTrue(controlsAreShown(), file: file, line: line)
    }

    // MARK: - Iniciar

    func testStartAsksForH264At1440x1080() {
        connect()
        vc.startTapped()
        let start = screenMessages().last
        XCTAssertEqual(start?["action"] as? String, "start")
        XCTAssertEqual(start?["codec"] as? String, "h264")
        XCTAssertEqual(start?["width"] as? Int, 1440)
        XCTAssertEqual(start?["height"] as? Int, 1080)
        XCTAssertEqual(start?["monitor"] as? Int, 0)
    }

    func testStartEntersFullScreenWithControlsVisible() {
        startRunning()
        XCTAssertTrue(vc.isFullScreen)
        XCTAssertTrue(vc.prefersStatusBarHidden)
        XCTAssertTrue(vc.controlsVisible)
        XCTAssertTrue(controlsAreShown())
        XCTAssertFalse(vc.fpsLabel.isHidden)
    }

    func testStartWhileOfflineDoesNotEnterFullScreen() {
        vc.startTapped()
        XCTAssertFalse(vc.isFullScreen)
        XCTAssertFalse(vc.prefersStatusBarHidden)
    }

    func testControlsHideAfterThreeSecondsAndNotBefore() {
        startRunning()
        XCTAssertEqual(ScreenViewController.controlsTimeout, 3)
        advance(timeout - 0.1)
        XCTAssertTrue(controlsAreShown(), "antes de los 3 s siguen a la vista")
        XCTAssertFalse(vc.fpsLabel.isHidden)
        advance(0.2)
        XCTAssertFalse(vc.controlsVisible)
        XCTAssertFalse(controlsAreShown())
        XCTAssertTrue(vc.fpsLabel.isHidden)
        XCTAssertTrue(vc.isFullScreen, "ocultar los controles no sale de pantalla completa")
    }

    // MARK: - Tres dedos

    func testThreeFingerTapShowsHiddenControlsAndTheyHideAgainAfterThreeSeconds() {
        startRunning()
        advance(timeout + 0.1)
        XCTAssertFalse(controlsAreShown())

        vc.threeFingerTapped()
        XCTAssertTrue(vc.controlsVisible)
        XCTAssertTrue(controlsAreShown())
        XCTAssertFalse(vc.fpsLabel.isHidden)
        advance(timeout - 0.1)
        XCTAssertTrue(controlsAreShown())
        advance(0.2)
        XCTAssertFalse(controlsAreShown())
    }

    func testThreeFingerTapHidesVisibleControlsRightAway() {
        startRunning()
        XCTAssertTrue(controlsAreShown())
        vc.threeFingerTapped()
        XCTAssertFalse(vc.controlsVisible)
        XCTAssertFalse(controlsAreShown())
        XCTAssertTrue(vc.fpsLabel.isHidden)
        advance(10)
        XCTAssertFalse(controlsAreShown(), "el temporizador viejo no los vuelve a mostrar")
    }

    func testThreeFingerTapOutsideFullScreenDoesNothing() {
        startRunning()
        vc.fullScreenTapped()
        assertWindowed()
        vc.threeFingerTapped()
        assertWindowed()
        advance(10)
        assertWindowed()
    }

    func testThreeFingerTapWhileStoppedDoesNothing() {
        connect()
        vc.threeFingerTapped()
        assertWindowed()
    }

    func testGestureNeedsThreeTouchesOneTapAndLivesInTheMainView() {
        guard let gesture = vc.threeFingerTap else {
            XCTFail("falta el gesto de tres dedos")
            return
        }
        XCTAssertEqual(gesture.numberOfTouchesRequired, 3)
        XCTAssertEqual(gesture.numberOfTapsRequired, 1)
        let attached = vc.view.gestureRecognizers?.contains(where: { $0 === gesture }) ?? false
        XCTAssertTrue(attached)
    }

    func testRevealingAgainRestartsTheCountdown() {
        startRunning()
        XCTAssertEqual(ScreenViewController.controlsTimeout, 3)
        advance(2)                                // t = 2: siguen a la vista
        XCTAssertTrue(controlsAreShown())
        vc.refreshTapped()                       // muestra de nuevo y reinicia los 3 s
        advance(2)                                // t = 4: el temporizador viejo (vence a los 3 s) ya habría ocultado
        XCTAssertTrue(controlsAreShown(), "el temporizador viejo debe cancelarse")
        advance(1.1)                              // t = 5.1: vence el nuevo (2 + 3)
        XCTAssertFalse(controlsAreShown())
    }

    func testChangingMonitorWhileRunningRevealsHiddenControls() {
        connect()
        session.connection(h.conn, didReceive: [
            ScreenMonitor(index: 0, name: "Pantalla 1", width: 2560, height: 1440),
            ScreenMonitor(index: 3, name: "Pantalla 2", width: 1920, height: 1080)
        ], error: nil)
        vc.startTapped()
        advance(timeout + 0.1)
        XCTAssertFalse(controlsAreShown())
        vc.monitorControl.selectedSegmentIndex = 1
        vc.monitorChanged()
        XCTAssertTrue(controlsAreShown())
        advance(timeout + 0.1)
        XCTAssertFalse(controlsAreShown())
    }

    // MARK: - Detener y pantalla completa a mano

    func testStopLeavesFullScreenAndNoTimerHidesTheControlsLater() {
        startRunning()
        vc.stopTapped()
        assertWindowed()
        advance(10)
        assertWindowed()
        XCTAssertFalse(vc.controlsView.isHidden)
    }

    func testStopWhileControlsAreHiddenShowsThemAgain() {
        startRunning()
        advance(timeout + 0.1)
        XCTAssertFalse(controlsAreShown())
        vc.stopTapped()
        assertWindowed()
    }

    func testFullScreenButtonLeavesWithoutStoppingAndEntersAgain() {
        startRunning()
        vc.fullScreenTapped()
        XCTAssertFalse(vc.isFullScreen)
        XCTAssertFalse(vc.prefersStatusBarHidden)
        XCTAssertEqual(session.mode, .running)
        XCTAssertEqual(actions(), ["list", "start"], "no se manda stop")
        XCTAssertEqual(vc.fullScreenButton.title(for: .normal), "Pantalla completa")
        advance(10)
        XCTAssertTrue(controlsAreShown(), "fuera de pantalla completa no hay temporizador que los oculte")

        vc.fullScreenTapped()
        XCTAssertTrue(vc.isFullScreen)
        XCTAssertTrue(vc.prefersStatusBarHidden)
        XCTAssertEqual(session.mode, .running)
        XCTAssertEqual(actions(), ["list", "start"])
        XCTAssertEqual(vc.fullScreenButton.title(for: .normal), "Salir de pantalla completa")
        advance(timeout + 0.1)
        XCTAssertFalse(controlsAreShown(), "al volver a entrar corre otra vez el temporizador")
    }

    func testFullScreenButtonWhileStoppedDoesNothing() {
        connect()
        vc.fullScreenTapped()
        XCTAssertFalse(vc.isFullScreen)
        XCTAssertFalse(vc.fullScreenButton.isEnabled)
        XCTAssertEqual(session.mode, .stopped)
    }

    func testFullScreenButtonIsEnabledOnlyWhileRunningOrPaused() {
        startRunning()
        XCTAssertTrue(vc.fullScreenButton.isEnabled)
        vc.pauseTapped()
        XCTAssertTrue(vc.fullScreenButton.isEnabled)
        vc.stopTapped()
        XCTAssertFalse(vc.fullScreenButton.isEnabled)
    }

    // MARK: - Pausa

    func testPauseKeepsControlsVisibleEvenAfterTenSeconds() {
        startRunning()
        vc.pauseTapped()
        XCTAssertTrue(vc.isFullScreen, "pausar no sale de pantalla completa")
        advance(10)
        XCTAssertTrue(vc.controlsVisible)
        XCTAssertTrue(controlsAreShown())
    }

    func testPauseWithHiddenControlsShowsThemAndLeavesThemThere() {
        startRunning()
        advance(timeout + 0.1)
        XCTAssertFalse(controlsAreShown())
        vc.pauseTapped()
        XCTAssertTrue(controlsAreShown())
        advance(10)
        XCTAssertTrue(controlsAreShown())
    }

    func testResumingFromPauseHidesTheControlsAgainAfterThreeSeconds() {
        // Pausar deja los controles sin temporizador; al reanudar (Iniciar) en
        // pantalla completa tienen que volver a esconderse solos.
        startRunning()
        vc.pauseTapped()
        vc.startTapped()
        XCTAssertEqual(session.mode, .running)
        XCTAssertTrue(vc.isFullScreen)
        advance(timeout + 0.1)
        XCTAssertFalse(controlsAreShown())
    }

    func testFullScreenToggleWhilePausedKeepsControlsWithoutTimer() {
        startRunning()
        vc.pauseTapped()
        vc.fullScreenTapped()
        vc.fullScreenTapped()
        XCTAssertTrue(vc.isFullScreen)
        advance(10)
        XCTAssertTrue(controlsAreShown())
    }

    // MARK: - Salidas de pantalla completa

    func testLosingTheConnectionLeavesFullScreen() {
        startRunning()
        session.connection(h.conn, screenDidChange: .connecting)
        assertWindowed()
        XCTAssertEqual(session.mode, .stopped)
    }

    func testLosingTheConnectionWithHiddenControlsLeavesThemVisible() {
        startRunning()
        advance(timeout + 0.1)
        session.connection(h.conn, screenDidChange: .connecting)
        assertWindowed()
    }

    func testServerErrorLeavesFullScreen() {
        startRunning()
        session.connection(h.conn, didReceive: ScreenState.inactive(error: "capture_failed"))
        assertWindowed()
        XCTAssertEqual(session.mode, .stopped)
    }

    func testServerStateWithoutErrorWhileRunningLeavesFullScreen() {
        startRunning()
        session.connection(h.conn, didReceive: ScreenState.inactive())
        assertWindowed()
        XCTAssertEqual(session.mode, .stopped)
    }

    // Plan 4.1 y 4.2: salir de la vista no detiene y al volver sigue en completa
    // (antes: testLeavingTheTabLeavesFullScreen).
    func testLeavingTheTabKeepsFullScreenAndTheMirror() {
        startRunning()
        vc.viewDidDisappear(false)
        XCTAssertTrue(vc.isFullScreen)
        XCTAssertTrue(vc.prefersStatusBarHidden)
        XCTAssertTrue(vc.controlsVisible)
        XCTAssertTrue(controlsAreShown())
        XCTAssertEqual(session.mode, .running)
    }

    // Plan 4.2: en segundo plano queda suspended. Salir de completa no lo dice el plan: se conserva.
    func testEnteringBackgroundLeavesFullScreen() {
        startRunning()
        session.enterBackground()
        assertWindowed()
        XCTAssertEqual(session.mode, .suspended)
    }

    // Plan 4.1: al volver a Pantalla sigue en completa (antes: testLeavingTheTabWhilePausedLeavesFullScreen).
    func testLeavingTheTabWhilePausedKeepsFullScreen() {
        startRunning()
        vc.pauseTapped()
        vc.viewDidDisappear(false)
        XCTAssertTrue(vc.isFullScreen)
        XCTAssertTrue(vc.prefersStatusBarHidden)
        XCTAssertTrue(vc.controlsVisible)
        XCTAssertTrue(controlsAreShown())
        XCTAssertEqual(session.mode, .paused)
    }

    // MARK: - Barra inferior (antes, de pestañas)

    /// El contenedor visto desde Pantalla: solo recibe "ocultar / mostrar la barra".
    private final class BarHostSpy: UIViewController, BottomBarHosting {
        private(set) var barHidden = false
        func setBottomBarHidden(_ hidden: Bool) { barHidden = hidden }
    }

    private func embedInTabBar() -> BarHostSpy {
        let host = BarHostSpy()
        host.addChild(vc)
        return host
    }

    func testTabBarIsHiddenOnStartAndShownOnStop() {
        let tabs = embedInTabBar()
        XCTAssertFalse(tabs.barHidden)
        startRunning()
        XCTAssertTrue(tabs.barHidden)
        vc.stopTapped()
        XCTAssertFalse(tabs.barHidden)
    }

    func testTabBarComesBackWhenLeavingFullScreenByButton() {
        let tabs = embedInTabBar()
        startRunning()
        vc.fullScreenTapped()
        XCTAssertFalse(tabs.barHidden)
        vc.fullScreenTapped()
        XCTAssertTrue(tabs.barHidden)
    }

    func testTabBarComesBackWhenTheConnectionIsLost() {
        let tabs = embedInTabBar()
        startRunning()
        session.connection(h.conn, screenDidChange: .connecting)
        XCTAssertFalse(tabs.barHidden)
    }

    func testTabBarComesBackWhenLeavingTheTab() {
        let tabs = embedInTabBar()
        startRunning()
        vc.viewDidDisappear(false)
        XCTAssertFalse(tabs.barHidden)
    }

    // MARK: - Respaldo cuando falla el video

    func testVideoFailuresClimbTheLadderResyncThenSmallerH264ThenJpeg() {
        // decode 1: keyframe bueno; 2: P que falla; 3, 4 y 5: keyframes que fallan.
        fake.decodeFailures = [2: .decodeFailed(-12909), 3: .decodeFailed(-12909),
                               4: .decodeFailed(-12909), 5: .decodeFailed(-12909)]
        startRunning()
        XCTAssertNil(session.notice)
        feedVideo(H264Fixture.keyframe(time: 1))
        XCTAssertTrue(isShown(vc.videoView))
        advance(timeout + 0.1)
        XCTAssertFalse(controlsAreShown())

        // Primer fallo: pide un keyframe, sin cambiar de formato.
        feedVideo(H264Fixture.pFrame(time: 2))
        XCTAssertEqual(actions(), ["list", "start", "resync"])
        XCTAssertNil(session.notice)

        // Segundo fallo: nuevo start con 1280x960 y un aviso, con los controles de vuelta a la vista.
        feedVideo(H264Fixture.keyframe(time: 3))
        XCTAssertEqual(actions(), ["list", "start", "resync", "start"])
        let second = screenMessages().last
        XCTAssertEqual(second?["codec"] as? String, "h264")
        XCTAssertEqual(second?["width"] as? Int, 1280)
        XCTAssertEqual(second?["height"] as? Int, 960)
        XCTAssertNotNil(session.notice)
        XCTAssertTrue(session.notice?.contains("1280×960") ?? false)
        XCTAssertTrue(controlsAreShown(), "el aviso vuelve a mostrar los controles")
        XCTAssertTrue(isShown(vc.noticeLabel))
        XCTAssertTrue(vc.noticeLabel.text?.contains("1280×960") ?? false)

        advance(timeout + 0.1)
        XCTAssertFalse(controlsAreShown())
        XCTAssertFalse(isShown(vc.noticeLabel), "con los controles ocultos el aviso también se oculta")

        // Dos fallos más: resync y después JPEG (start sin codec), con otro aviso.
        feedVideo(H264Fixture.keyframe(time: 4))
        XCTAssertEqual(actions(), ["list", "start", "resync", "start", "resync"])
        feedVideo(H264Fixture.keyframe(time: 5))
        XCTAssertEqual(actions(), ["list", "start", "resync", "start", "resync", "start"])
        let third = screenMessages().last
        XCTAssertNil(third?["codec"])
        XCTAssertNil(third?["width"])
        XCTAssertNil(third?["height"])
        XCTAssertEqual(third?["monitor"] as? Int, 0)
        XCTAssertTrue(session.notice?.contains("JPEG") ?? false)
        XCTAssertTrue(controlsAreShown(), "el segundo aviso también muestra los controles")
        XCTAssertTrue(isShown(vc.noticeLabel))
        XCTAssertEqual(session.mode, .running)
    }

    func testResyncDoesNotShowANotice() {
        fake.decodeFailures = [2: .decodeFailed(-12909)]
        startRunning()
        feedVideo(H264Fixture.keyframe(time: 1))
        feedVideo(H264Fixture.pFrame(time: 2))
        XCTAssertEqual(actions(), ["list", "start", "resync"])
        XCTAssertNil(session.notice)
        XCTAssertFalse(isShown(vc.noticeLabel))
    }

    func testHealthyFramesAfterAResyncForgiveItSoTheNextFailureResyncsAgain() {
        // 1: keyframe, 2: P que falla, luego 60 cuadros sanos y otro fallo (decode 63).
        fake.decodeFailures = [2: .decodeFailed(-12909), 63: .decodeFailed(-12909)]
        startRunning()
        feedVideo(H264Fixture.keyframe(time: 1))
        feedVideo(H264Fixture.pFrame(time: 2))                     // falla: resync
        feedVideo(H264Fixture.keyframe(time: 3))                   // decode 3
        for i in 0..<ScreenVideoLadder.healthyFrames {            // decode 4 ... 63: el 63 falla
            feedVideo(H264Fixture.pFrame(time: UInt32(10 + i)))
        }
        XCTAssertEqual(actions(), ["list", "start", "resync", "resync"])
        XCTAssertNil(session.notice)
    }

    func testFailureAfterStopOrPauseIsIgnored() {
        startRunning()
        vc.pauseTapped()
        pipeline.onFailure?(ScreenVideoFailure.decoder(-1))
        vc.stopTapped()
        pipeline.onFailure?(ScreenVideoFailure.tooSlow)
        XCTAssertEqual(actions(), ["list", "start", "stop"])
        XCTAssertNil(session.notice)
    }

    func testStopClearsTheNotice() {
        fake.decodeFailures = [1: .decodeFailed(-1), 2: .decodeFailed(-1)]
        startRunning()
        feedVideo(H264Fixture.keyframe(time: 1))
        feedVideo(H264Fixture.keyframe(time: 2))
        XCTAssertNotNil(session.notice)
        vc.stopTapped()
        XCTAssertNil(session.notice)
        XCTAssertFalse(isShown(vc.noticeLabel))
    }

    // MARK: - Aviso del servidor

    func testServerFallbackShowsTheNoticeAndKeepsRunning() {
        startRunning()
        session.connection(h.conn, didReceive: ScreenState(active: true, monitor: 0, width: 1024, height: 768, fps: 15,
                                                      error: nil, fallback: "h264_unavailable"))
        XCTAssertEqual(session.notice, Messages.screenFallbackText("h264_unavailable"))
        XCTAssertTrue(isShown(vc.noticeLabel))
        XCTAssertEqual(session.mode, .running)
        XCTAssertEqual(actions(), ["list", "start"], "no se detiene")
    }

    func testServerFallbackWithHiddenControlsRevealsThem() {
        startRunning()
        advance(timeout + 0.1)
        XCTAssertFalse(controlsAreShown())
        session.connection(h.conn, didReceive: ScreenState(active: true, monitor: 0, width: 1024, height: 768, fps: 15,
                                                      error: nil, fallback: "h264_stalled"))
        XCTAssertEqual(session.notice, Messages.screenFallbackText("h264_stalled"))
        XCTAssertTrue(controlsAreShown())
    }

    func testActiveStateWithoutFallbackLeavesNoNotice() {
        startRunning()
        session.connection(h.conn, didReceive: ScreenState(active: true, monitor: 0, width: 1440, height: 1080, fps: 30,
                                                      error: nil, codec: .h264, bitrate: 6000))
        XCTAssertNil(session.notice)
        XCTAssertEqual(session.mode, .running)
    }

    func testServerFallbackWhileStoppedIsIgnored() {
        connect()
        session.connection(h.conn, didReceive: ScreenState(active: true, monitor: 0, width: 1024, height: 768, fps: 15,
                                                      error: nil, fallback: "h264_unavailable"))
        XCTAssertNil(session.notice)
    }

    // MARK: - Indicador

    func testIndicatorWithoutFramesNamesNoFormat() {
        startRunning()
        let text = session.indicatorText()
        XCTAssertFalse(text.contains("H.264"))
        XCTAssertFalse(text.contains("JPEG"))
        XCTAssertTrue(text.contains("fps"))
    }

    func testIndicatorAfterAVideoFrameShowsFormatAndSize() {
        startRunning()
        feedVideo(H264Fixture.keyframe(time: 1))
        let text = session.indicatorText()
        XCTAssertTrue(text.contains("H.264 64×48"), text)
        XCTAssertFalse(text.contains("ms"), "sin desfase de reloj no hay latencia: \(text)")
        XCTAssertEqual(vc.fpsLabel.text, text)
    }

    func testIndicatorShowsLatencyWhenTheClockOffsetIsKnown() {
        startRunning()
        // latencia = ahora*1000 + desfase - reloj del cuadro = 40 ms.
        let offset = 100_000 - clock.now * 1000
        session.connection(h.conn, didEstimateServerClockOffset: offset)
        feedVideo(H264Fixture.keyframe(time: 99_960))
        let text = session.indicatorText()
        XCTAssertTrue(text.contains("H.264 64×48"), text)
        XCTAssertTrue(text.contains("~40 ms"), text)
    }

    func testLatencyOutsideTheSaneRangeIsNotShown() {
        startRunning()
        let offset = 100_000 - clock.now * 1000
        session.connection(h.conn, didEstimateServerClockOffset: offset)
        feedVideo(H264Fixture.keyframe(time: 100_005))              // -5 ms: reloj mal estimado
        XCTAssertFalse(session.indicatorText().contains("ms"))
        feedVideo(H264Fixture.pFrame(time: 94_000))                 // 6000 ms: más de maxLatencyMs
        XCTAssertFalse(session.indicatorText().contains("ms"))
        XCTAssertNil(session.latencyMs)
    }

    func testLatencyIsSmoothedAcrossFrames() {
        startRunning()
        let offset = 100_000 - clock.now * 1000
        session.connection(h.conn, didEstimateServerClockOffset: offset)
        feedVideo(H264Fixture.keyframe(time: 99_960))              // 40 ms
        feedVideo(H264Fixture.pFrame(time: 99_860))                // 140 ms -> 40 * 0.9 + 140 * 0.1 = 50
        XCTAssertTrue(session.indicatorText().contains("~50 ms"), session.indicatorText())
    }

    func testClockOffsetIsForgottenWhenTheConnectionDrops() {
        startRunning()
        session.connection(h.conn, didEstimateServerClockOffset: 100_000 - clock.now * 1000)
        session.connection(h.conn, screenDidChange: .connecting)
        connect()
        vc.startTapped()
        feedVideo(H264Fixture.keyframe(time: 99_960))
        XCTAssertFalse(session.indicatorText().contains("ms"), session.indicatorText())
    }

    func testIndicatorAfterAJpegShowsJpegAndNoLatency() {
        startRunning()
        session.connection(h.conn, didEstimateServerClockOffset: 100_000 - clock.now * 1000)
        feedVideo(H264Fixture.keyframe(time: 99_960))
        XCTAssertTrue(session.indicatorText().contains("~40 ms"))

        decoder.submit(screenTestJPEG(width: 16, height: 8))
        flushDecoder()
        let text = session.indicatorText()
        XCTAssertTrue(text.contains("JPEG 16×8"), text)
        XCTAssertFalse(text.contains("ms"), text)
        XCTAssertFalse(text.contains("H.264"), text)
        XCTAssertTrue(vc.videoView.isHidden, "el JPEG tapa al video")
    }

    // MARK: - Cuadros tardíos

    func testVideoFrameDecodedBeforeStopIsNotShown() {
        startRunning()
        pipeline.submit(H264Fixture.keyframe(time: 1))
        videoQueue.sync {}
        vc.stopTapped()
        flushVideo()
        XCTAssertTrue(vc.videoView.isHidden)
        XCTAssertNil(session.shownCodec)
        XCTAssertEqual(session.mode, .stopped)
    }

    func testVideoFrameDecodedBeforePauseIsNotShown() {
        startRunning()
        pipeline.submit(H264Fixture.keyframe(time: 1))
        videoQueue.sync {}
        vc.pauseTapped()
        flushVideo()
        XCTAssertTrue(vc.videoView.isHidden)
        XCTAssertNil(session.shownCodec)
        XCTAssertEqual(session.mode, .paused)
    }

    func testFrameCallbackAfterStopOrPauseIsIgnoredEvenWithoutAReset() {
        startRunning()
        let late = ScreenVideoFrame(image: FakeH264Decoder.makeBuffer(), serverTime: 1, width: 64, height: 48)
        vc.pauseTapped()
        pipeline.onFrame?(late)
        XCTAssertTrue(vc.videoView.isHidden)
        vc.stopTapped()
        pipeline.onFrame?(late)
        XCTAssertTrue(vc.videoView.isHidden)
        XCTAssertNil(session.shownCodec)
        XCTAssertNil(session.shownSize?.width)
    }

    func testPayloadSubmittedBeforeStopIsNeverDecoded() {
        startRunning()
        videoQueue.suspend()
        pipeline.submit(H264Fixture.keyframe(time: 1))
        vc.stopTapped()
        videoQueue.resume()
        flushVideo()
        XCTAssertTrue(fake.decodeCalls.isEmpty)
        XCTAssertTrue(vc.videoView.isHidden)
    }

    func testStopClearsTheVideoAndStartsAgainWaitingForAKeyframe() {
        startRunning()
        feedVideo(H264Fixture.keyframe(time: 1))
        XCTAssertTrue(isShown(vc.videoView))
        vc.stopTapped()
        XCTAssertTrue(vc.videoView.isHidden)
        XCTAssertNil(session.shownCodec)
        XCTAssertNil(session.shownSize?.width)

        vc.startTapped()
        feedVideo(H264Fixture.pFrame(time: 2))
        XCTAssertTrue(vc.videoView.isHidden, "tras reiniciar un P suelto no se muestra")
        feedVideo(H264Fixture.keyframe(time: 3))
        XCTAssertTrue(isShown(vc.videoView))
        XCTAssertEqual(fake.configureCalls.count, 2, "el reset suelta la sesión: se configura de nuevo")
    }

    func testVideoFrameFromTheTransportReachesTheScreen() {
        startRunning()
        h.drain()
        h.emit(transport, .data(H264Fixture.frame(H264Fixture.keyframe(time: 1))))
        flushVideo()
        XCTAssertTrue(isShown(vc.videoView))
        XCTAssertEqual(session.shownCodec, .h264)
        XCTAssertEqual(session.shownSize?.width, 64)
        XCTAssertEqual(session.shownSize?.height, 48)
        XCTAssertTrue(vc.messageLabel.isHidden)
    }
}

import XCTest
import UIKit
@testable import MiniDeck

/// Revisión adversarial del ciclo del video (docs/plan-ios-tanda1.md, sección 5).
///
/// La sesión vive sin vista. Los avisos de la conexión se le entregan a mano en
/// el hilo principal, en el orden en que llegarían en la app; la conexión real
/// (con transporte falso) se usa para ver qué se mandó y a qué socket.
///
/// No es `final`: ScreenSessionBufferedTests hereda todas estas pruebas y
/// cambia solo la configuración (colchón y entrega).
class ScreenSessionTests: XCTestCase {

    /// Configuración de la entrega del pipeline. Las subclases la cambian; nada más.
    var delivery: ScreenVideoPipeline.Delivery {
        return .latest
    }

    /// Colchón de reproducción; nil = modo inmediato. Las subclases lo cambian.
    func makePlayout() -> ScreenSession.Playout? {
        return nil
    }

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

    override func setUp() {
        super.setUp()
        h = Harness()
        clock = FakeClock()
        decodeQueue = DispatchQueue(label: "test.session.decode")
        videoQueue = DispatchQueue(label: "test.session.video")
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
        }, delivery: delivery)
        session = ScreenSession(connection: h.conn, clock: clock, decoder: decoder, pipeline: pipeline,
                                playout: makePlayout())
        // Los avisos se entregan a mano: el Harness los daría en su cola, no en el hilo principal.
        h.conn.screenDelegate = nil
        transport = h.connectToWelcome()
        h.drain()
    }

    override func tearDown() {
        session = nil
        pipeline = nil
        decoder = nil
        fake = nil
        transport = nil
        h = nil
        super.tearDown()
    }

    // MARK: - Ayudas

    private func deliver(_ state: ConnectionState) {
        session.connection(h.conn, screenDidChange: state)
        h.drain()
    }

    private func connect() {
        deliver(.connected(host: "equipo-prueba"))
    }

    private func startRunning() {
        connect()
        session.start()
        h.drain()
    }

    /// Sin vista enganchada la sesión no pide la lista de monitores al conectar
    /// (como antes, que solo la pedía con la pestaña a la vista): no aparece "list".
    private func actions(_ on: FakeTransport? = nil) -> [String] {
        h.drain()
        return h.sent(on ?? transport).filter { ($0["type"] as? String) == "screen" }
            .compactMap { $0["action"] as? String }
    }

    private func lastScreen(_ on: FakeTransport) -> [String: Any]? {
        h.drain()
        return h.sent(on).filter { ($0["type"] as? String) == "screen" }.last
    }

    private func flushVideo() {
        videoQueue.sync {}
        lock.lock()
        let blocks = videoDeliveries
        videoDeliveries = []
        lock.unlock()
        blocks.forEach { $0() }
    }

    private func flushDecoder() {
        decodeQueue.sync {}
        lock.lock()
        let blocks = deliveries
        deliveries = []
        lock.unlock()
        blocks.forEach { $0() }
    }

    private func feedVideo(_ payload: Data) {
        pipeline.submit(payload)
        flushVideo()
    }

    private func twoMonitors() {
        session.connection(h.conn, didReceive: [
            ScreenMonitor(index: 0, name: "Pantalla 1", width: 2560, height: 1440),
            ScreenMonitor(index: 3, name: "Pantalla 2", width: 1920, height: 1080)
        ], error: nil)
    }

    /// La app pasa a segundo plano como en AppDelegate (sesión primero, después
    /// la conexión) y el `.paused` de la conexión llega al hilo principal.
    private func goBackground() {
        session.enterBackground()
        h.conn.enterBackground()
        h.drain()
        deliver(.paused)
    }

    /// Vuelve al frente, la conexión abre un socket nuevo y completa el welcome.
    /// Devuelve el transporte nuevo.
    @discardableResult
    private func comeBack() -> FakeTransport {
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
        return fresh
    }

    private func makeView() -> ScreenViewController {
        let vc = ScreenViewController(session: session, diagnostics: { "diagnóstico de prueba" }, clock: clock)
        vc.loadViewIfNeeded()
        vc.viewWillAppear(false)
        return vc
    }

    private func hasFrame() -> Bool {
        return session.lastFrame != nil
    }

    // MARK: - 1. Cambiar de vista

    func testLeavingTheViewWhileRunningSendsNoStopAndKeepsThePipeline() {
        let vc = makeView()
        connect()
        vc.startTapped()
        feedVideo(H264Fixture.keyframe(time: 1))
        vc.viewDidDisappear(false)
        videoQueue.sync {}
        XCTAssertEqual(actions(), ["list", "start"], "salir de la vista no manda stop")
        XCTAssertEqual(session.mode, .running)
        XCTAssertEqual(fake.invalidateCount, 0, "el pipeline no se resetea")
        feedVideo(H264Fixture.pFrame(time: 2))
        XCTAssertEqual(fake.decodeCalls.count, 2, "se sigue decodificando fuera de vista")
        XCTAssertTrue(hasFrame())
    }

    // MARK: - 2. Destruir la vista

    func testDestroyingTheViewDoesNotCutFrames() {
        connect()
        autoreleasepool {
            var vc: ScreenViewController? = makeView()
            vc?.startTapped()
            vc?.viewDidDisappear(false)
            vc = nil
        }
        XCTAssertEqual(session.mode, .running)
        h.emit(transport, .data(H264Fixture.frame(H264Fixture.keyframe(time: 1))))
        flushVideo()
        XCTAssertEqual(session.shownCodec, .h264, "los receptores son de la sesión, no de la vista")
        XCTAssertTrue(hasFrame())
        XCTAssertEqual(actions(), ["list", "start"])
    }

    // MARK: - 3. Al engancharse, el último cuadro

    func testAttachingGetsTheLastFrameRightAway() {
        startRunning()
        feedVideo(H264Fixture.keyframe(time: 1))
        XCTAssertTrue(hasFrame())
        let vc = makeView()
        XCTAssertFalse(vc.videoView.isHidden, "el cuadro guardado se ve sin esperar el siguiente")
        XCTAssertTrue(vc.messageLabel.isHidden)
    }

    func testAttachingGetsTheLastJpegRightAway() {
        startRunning()
        decoder.submit(screenTestJPEG(width: 16, height: 8))
        flushDecoder()
        let vc = makeView()
        XCTAssertNotNil(vc.imageView.image)
    }

    // MARK: - 4. Cuadro de un monitor anterior

    func testChangingMonitorDropsTheStoredFrame() {
        connect()
        twoMonitors()
        session.start()
        feedVideo(H264Fixture.keyframe(time: 1))
        XCTAssertTrue(hasFrame())
        session.selectMonitor(position: 1)
        XCTAssertFalse(hasFrame(), "el cuadro guardado era del monitor anterior")
        XCTAssertEqual(lastScreen(transport)?["monitor"] as? Int, 3)
        let vc = makeView()
        XCTAssertTrue(vc.videoView.isHidden)
        XCTAssertNil(vc.imageView.image)
    }

    func testStopDropsTheStoredFrame() {
        startRunning()
        feedVideo(H264Fixture.keyframe(time: 1))
        XCTAssertTrue(hasFrame(), "de partida hay un cuadro guardado")
        session.stop()
        XCTAssertFalse(hasFrame())
        XCTAssertEqual(session.mode, .stopped)
    }

    // MARK: - 5. Segundo plano en running

    func testBackgroundWhileRunningSuspendsResetsThePipelineAndSendsNoStop() {
        startRunning()
        feedVideo(H264Fixture.keyframe(time: 1))
        // Un cuadro ya decodificado, todavía sin entregar al hilo principal.
        pipeline.submit(H264Fixture.pFrame(time: 2))
        videoQueue.sync {}
        session.enterBackground()
        XCTAssertEqual(session.mode, .suspended)
        flushVideo()
        XCTAssertFalse(hasFrame(), "el cuadro de la generación vieja no se guarda")
        XCTAssertEqual(fake.invalidateCount, 1, "suelta la sesión de VideoToolbox")
        XCTAssertEqual(actions(), ["start"], "no se manda stop: la conexión se cierra igual")
    }

    func testOldGenerationFailureWhileSuspendedIsIgnored() {
        startRunning()
        session.enterBackground()
        pipeline.onFailure?(.tooSlow)
        pipeline.onFailure?(.decoder(-1))
        XCTAssertEqual(actions(), ["start"])
        XCTAssertNil(session.notice)
        XCTAssertEqual(session.mode, .suspended)
    }

    func testLateJpegAfterSuspendIsNotStored() {
        startRunning()
        decoder.submit(screenTestJPEG(width: 16, height: 8))
        decodeQueue.sync {}
        XCTAssertEqual(session.mode, .running, "de partida corre")
        lock.lock()
        let pending = deliveries.count
        lock.unlock()
        XCTAssertEqual(pending, 1, "de partida hay un JPEG decodificado sin entregar")
        XCTAssertFalse(hasFrame())
        session.enterBackground()
        flushDecoder()
        XCTAssertFalse(hasFrame())
    }

    // MARK: - 6. Ida y vuelta rápida

    func testQuickRoundTripNeverSendsStartToTheClosedSocket() {
        startRunning()
        let old = transport!
        session.enterBackground()
        h.conn.enterBackground()
        session.enterForeground()
        h.conn.enterForeground()
        h.drain()
        // El .paused todavía no llegó al hilo principal: tocar Iniciar no hace nada.
        XCTAssertFalse(session.start())
        XCTAssertEqual(actions(old), ["start"], "nada al socket cerrado")
        XCTAssertTrue(old.cancelled)

        deliver(.paused)
        h.reopen()
        let fresh = h.last
        XCTAssertFalse(fresh === old)
        deliver(.connecting)
        h.emit(fresh, .ready)
        h.emit(fresh, .data(welcomeFrame()))
        XCTAssertEqual(actions(fresh), [], "nada antes del .connected")
        deliver(.connected(host: "equipo-prueba"))
        XCTAssertEqual(actions(fresh), ["start"])
        XCTAssertEqual(actions(old), ["start"])
        XCTAssertEqual(session.mode, .running)
    }

    // MARK: - 7. offline rezagado

    func testLateOfflineReplyDoesNotCancelTheResume() {
        startRunning()
        goBackground()
        session.connection(h.conn, didReceive: ScreenState.inactive(error: "offline"))
        session.connection(h.conn, didReceive: ScreenState.inactive())
        XCTAssertEqual(session.mode, .suspended)
        let fresh = comeBack()
        XCTAssertEqual(actions(fresh), ["start"])
        XCTAssertEqual(session.mode, .running)
    }

    func testOfflineMonitorListWhileSuspendedChangesNothing() {
        startRunning()
        goBackground()
        session.connection(h.conn, didReceive: [], error: "offline")
        XCTAssertEqual(session.mode, .suspended)
        let fresh = comeBack()
        XCTAssertEqual(actions(fresh), ["start"])
    }

    // MARK: - 8. Un solo start

    func testResumeSendsOneStartEvenWithASecondWelcome() {
        startRunning()
        goBackground()
        let fresh = comeBack()
        h.emit(fresh, .data(welcomeFrame()))
        deliver(.connected(host: "equipo-prueba"))
        deliver(.connected(host: "otro-nombre"))
        XCTAssertEqual(actions(fresh), ["start"])
        XCTAssertEqual(session.mode, .running)
    }

    func testResumeKeepsTheLadderStep() {
        fake.decodeFailures = [1: .decodeFailed(-1), 2: .decodeFailed(-1)]
        startRunning()
        feedVideo(H264Fixture.keyframe(time: 1))   // resync
        feedVideo(H264Fixture.keyframe(time: 2))   // baja a 1280x960
        XCTAssertEqual(actions(), ["start", "resync", "start"])
        goBackground()
        let fresh = comeBack()
        let start = lastScreen(fresh)
        XCTAssertEqual(start?["action"] as? String, "start")
        XCTAssertEqual(start?["width"] as? Int, 1280)
        XCTAssertEqual(start?["height"] as? Int, 960)
    }

    // MARK: - 9. Corte justo antes de ir a segundo plano

    func testDropJustBeforeBackgroundStaysStoppedAndDoesNotResume() {
        startRunning()
        // La conexión se cayó, pero su aviso llega después del de segundo plano.
        session.enterBackground()
        deliver(.waitingRetry(seconds: 1, reason: "El servidor cerró la conexión"))
        deliver(.paused)
        XCTAssertEqual(session.mode, .stopped)
        XCTAssertEqual(session.message, ScreenSession.lostText)
        h.conn.enterBackground()
        h.drain()
        let fresh = comeBack()
        XCTAssertEqual(actions(fresh), [])
        XCTAssertEqual(session.mode, .stopped)
    }

    // MARK: - 10. paused o stopped + segundo plano

    func testBackgroundWhilePausedDoesNotResume() {
        startRunning()
        session.pause()
        XCTAssertEqual(session.mode, .paused, "de partida está en pausa")
        goBackground()
        XCTAssertNotEqual(session.mode, .suspended)
        let fresh = comeBack()
        XCTAssertEqual(actions(fresh), [])
        XCTAssertNotEqual(session.mode, .running)
    }

    func testBackgroundWhileStoppedDoesNotResume() {
        connect()
        XCTAssertEqual(session.mode, .stopped, "de partida está detenida")
        goBackground()
        XCTAssertEqual(session.mode, .stopped)
        let fresh = comeBack()
        XCTAssertEqual(actions(fresh), [])
        XCTAssertEqual(session.mode, .stopped)
    }

    // MARK: - 11. Cancelar la reanudación

    private func assertNoResume(file: StaticString = #file, line: UInt = #line) {
        XCTAssertEqual(session.mode, .stopped, file: file, line: line)
        let fresh = comeBack()
        XCTAssertEqual(actions(fresh), [], "un .connected posterior no arranca el video", file: file, line: line)
        XCTAssertEqual(session.mode, .stopped, file: file, line: line)
    }

    func testStopWhileSuspendedCancelsTheResume() {
        startRunning()
        goBackground()
        XCTAssertEqual(session.mode, .suspended, "de partida hay una reanudación pendiente")
        session.stop()
        assertNoResume()
    }

    func testDeviceChangeWhileSuspendedCancelsTheResume() {
        startRunning()
        goBackground()
        XCTAssertEqual(session.mode, .suspended, "de partida hay una reanudación pendiente")
        session.connection(h.conn, didChangeTarget: Harness.deviceB)
        assertNoResume()
    }

    func testAuthRejectedWhileSuspendedCancelsTheResume() {
        startRunning()
        goBackground()
        session.enterForeground()
        deliver(.connecting)
        deliver(.authRejected)
        XCTAssertEqual(session.mode, .stopped)
        deliver(.connected(host: "equipo-prueba"))
        XCTAssertEqual(actions(), ["start"])
        XCTAssertEqual(session.mode, .stopped)
    }

    func testMissingTokenWhileSuspendedCancelsTheResume() {
        startRunning()
        goBackground()
        XCTAssertEqual(session.mode, .suspended, "de partida hay una reanudación pendiente")
        session.enterForeground()
        deliver(.missingToken)
        XCTAssertEqual(session.mode, .stopped)
        deliver(.connected(host: "equipo-prueba"))
        XCTAssertEqual(session.mode, .stopped)
    }

    func testSixtySecondsWithoutConnectionCancelsTheResume() {
        startRunning()
        goBackground()
        session.enterForeground()
        deliver(.connecting)
        clock.advance(by: ScreenSession.resumeTimeout - 0.1)
        XCTAssertEqual(session.mode, .suspended, "antes de los 60 s sigue esperando")
        clock.advance(by: 0.2)
        XCTAssertEqual(session.mode, .stopped)
        XCTAssertEqual(clock.pendingCount, 0)
        h.conn.enterBackground()
        h.drain()
        let fresh = comeBack()
        XCTAssertEqual(actions(fresh), [])
    }

    func testTimeInBackgroundDoesNotCountTowardsTheSixtySeconds() {
        startRunning()
        goBackground()
        clock.advance(by: 600)
        XCTAssertEqual(session.mode, .suspended, "el plazo corre desde que la app volvió")
        let fresh = comeBack()
        XCTAssertEqual(actions(fresh), ["start"])
    }

    func testResumeCancelsTheSixtySecondTimer() {
        startRunning()
        goBackground()
        comeBack()
        XCTAssertEqual(session.mode, .running)
        clock.advance(by: ScreenSession.resumeTimeout + 1)
        XCTAssertEqual(session.mode, .running, "el plazo vencido no apaga un video ya reanudado")
    }

    func testBackgroundAgainDuringTheResumeWindowRestartsTheWindow() {
        startRunning()
        goBackground()
        session.enterForeground()
        clock.advance(by: 50)
        session.enterBackground()
        clock.advance(by: 30)
        XCTAssertEqual(session.mode, .suspended, "en segundo plano no corre el plazo")
        h.conn.enterBackground()
        h.drain()
        deliver(.paused)
        let fresh = comeBack()
        XCTAssertEqual(actions(fresh), ["start"])
        XCTAssertEqual(session.mode, .running)
    }

    // MARK: - 12. Desconexión con la app al frente

    func testDisconnectInForegroundStopsWithMessageAndReconnectDoesNotResume() {
        startRunning()
        deliver(.waitingRetry(seconds: 1, reason: "El servidor cerró la conexión"))
        XCTAssertEqual(session.mode, .stopped)
        XCTAssertEqual(session.message, ScreenSession.lostText)
        connect()
        XCTAssertEqual(actions(), ["start"])
        XCTAssertEqual(session.mode, .stopped)
    }

    // MARK: - 13. Avisos repetidos

    func testRepeatedBackgroundNoticeHasNoExtraEffect() {
        startRunning()
        session.enterBackground()
        session.enterBackground()
        h.conn.enterBackground()
        h.drain()
        deliver(.paused)
        XCTAssertEqual(session.mode, .suspended)
        let fresh = comeBack()
        XCTAssertEqual(actions(fresh), ["start"])
    }

    func testForegroundWithoutHavingLeftDoesNothing() {
        startRunning()
        let timers = clock.pendingCount
        session.enterForeground()
        XCTAssertEqual(session.mode, .running)
        XCTAssertEqual(clock.pendingCount, timers, "no arma el plazo de reanudación")
        XCTAssertEqual(actions(), ["start"])
    }

    // MARK: - 14. Fallo del decodificador sin vista

    func testDecoderFailureWithoutAViewStillClimbsTheLadderAndKeepsTheNotice() {
        fake.decodeFailures = [2: .decodeFailed(-12909), 3: .decodeFailed(-12909)]
        startRunning()
        feedVideo(H264Fixture.keyframe(time: 1))
        feedVideo(H264Fixture.pFrame(time: 2))
        XCTAssertEqual(actions(), ["start", "resync"])
        feedVideo(H264Fixture.keyframe(time: 3))
        XCTAssertEqual(actions(), ["start", "resync", "start"])
        XCTAssertEqual(lastScreen(transport)?["width"] as? Int, 1280)
        XCTAssertTrue(session.notice?.contains("1280×960") ?? false)

        let vc = makeView()
        XCTAssertFalse(vc.noticeLabel.isHidden, "el aviso guardado se ve al volver")
        XCTAssertTrue(vc.noticeLabel.text?.contains("1280×960") ?? false)
    }

    // MARK: - 15. Aviso de memoria

    func testMemoryWarningDropsTheStoredFrameAndVideoGoesOn() {
        startRunning()
        feedVideo(H264Fixture.keyframe(time: 1))
        XCTAssertTrue(hasFrame())
        session.didReceiveMemoryWarning()
        XCTAssertFalse(hasFrame())
        XCTAssertEqual(session.mode, .running)
        XCTAssertEqual(fake.invalidateCount, 0, "el video sigue: no se resetea")
        feedVideo(H264Fixture.pFrame(time: 2))
        XCTAssertTrue(hasFrame())
        XCTAssertEqual(actions(), ["start"])
    }

    // MARK: - 16. Respuestas de stop pendientes

    func testOldStopReplyDoesNotStopAResumedVideo() {
        startRunning()
        session.pause()
        session.start()                         // queda una respuesta de stop pendiente
        goBackground()
        session.connection(h.conn, didReceive: ScreenState.inactive())   // la de la conexión vieja
        let fresh = comeBack()
        XCTAssertEqual(actions(fresh), ["start"])
        XCTAssertEqual(session.mode, .running)
        // En la conexión nueva no hay stops propios: un corte del servidor sí detiene.
        session.connection(h.conn, didReceive: ScreenState.inactive())
        XCTAssertEqual(session.mode, .stopped)
    }

    // MARK: - Monitor elegido

    func testChosenMonitorSurvivesRefreshAndBackground() {
        connect()
        twoMonitors()
        session.selectMonitor(position: 1)
        XCTAssertEqual(session.selectedMonitor, 3)
        twoMonitors()                            // la lista refrescada
        XCTAssertEqual(session.selectedMonitor, 3, "refrescar no pierde el monitor elegido")
        session.start()
        XCTAssertEqual(lastScreen(transport)?["monitor"] as? Int, 3)
        goBackground()
        let fresh = comeBack()
        XCTAssertEqual(lastScreen(fresh)?["monitor"] as? Int, 3, "al volver se pide el mismo monitor")
        XCTAssertEqual(session.selectedMonitor, 3)
    }

    // MARK: - Vista y suspensión

    func testSuspendLeavesFullScreenInTheAttachedView() {
        let vc = makeView()
        connect()
        vc.startTapped()
        XCTAssertTrue(vc.isFullScreen)
        session.enterBackground()
        XCTAssertFalse(vc.isFullScreen)
        XCTAssertEqual(session.mode, .suspended)
        XCTAssertFalse(vc.startButton.isEnabled, "mientras espera reanudar no se puede Iniciar")
        XCTAssertTrue(vc.stopButton.isEnabled, "Detener cancela la reanudación")
    }
}

/// El aviso de cambio de equipo que usa la sesión para cancelar la reanudación.
final class ScreenTargetChangeTests: XCTestCase {

    private final class Spy: DeckScreenDelegate {
        var targets: [ConnectionTarget?] = []
        func connection(_ connection: DeckConnection, screenDidChange state: ConnectionState) {}
        func connection(_ connection: DeckConnection, didReceive monitors: [ScreenMonitor], error: String?) {}
        func connection(_ connection: DeckConnection, didReceive screen: ScreenState) {}
        func connection(_ connection: DeckConnection, didChangeTarget target: ConnectionTarget?) {
            targets.append(target)
        }
    }

    func testChangingDeviceTellsTheScreenAndTheSameDeviceDoesNot() {
        let h = Harness()
        let spy = Spy()
        h.conn.screenDelegate = spy
        h.connectToWelcome(Harness.deviceA)
        h.drain()
        XCTAssertEqual(spy.targets.count, 1)
        h.conn.setTarget(Harness.deviceA, forceRestart: true)     // mismo equipo (token editado)
        h.drain()
        XCTAssertEqual(spy.targets.count, 1)
        h.conn.setTarget(Harness.deviceB)
        h.drain()
        XCTAssertEqual(spy.targets.count, 2)
        XCTAssertEqual(spy.targets.last??.deviceID, Harness.deviceB.deviceID)
    }
}

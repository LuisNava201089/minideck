import XCTest
import UIKit
@testable import MiniDeck

/// La pestaña Pantalla contra una DeckConnection con transporte falso.
/// Los avisos de la conexión se le entregan a mano desde el hilo principal
/// (en la app llegan por `DispatchQueue.main`); el Harness solo sirve para ver
/// qué mandó al servidor.
final class ScreenViewControllerTests: XCTestCase {

    private var h: Harness!
    private var transport: FakeTransport!
    private var clock: FakeClock!
    private var decodeQueue: DispatchQueue!
    private var deliveries: [() -> Void] = []
    private let deliveriesLock = NSLock()
    private var decoder: ScreenDecoder!
    private var vc: ScreenViewController!

    override func setUp() {
        super.setUp()
        h = Harness()
        clock = FakeClock()
        decodeQueue = DispatchQueue(label: "test.screen-decode")
        deliveries = []
        decoder = ScreenDecoder(queue: decodeQueue, deliver: { [weak self] block in
            guard let self = self else { return }
            self.deliveriesLock.lock()
            self.deliveries.append(block)
            self.deliveriesLock.unlock()
        })
        vc = ScreenViewController(connection: h.conn,
                                  diagnostics: { "diagnóstico de prueba" },
                                  clock: clock,
                                  decoder: decoder)
        // Los avisos se entregan a mano: el Harness los daría en su cola, no en el hilo principal.
        h.conn.screenDelegate = nil
        transport = h.connectToWelcome()
        h.drain()
        vc.loadViewIfNeeded()
        vc.viewWillAppear(false)
    }

    override func tearDown() {
        vc = nil
        decoder = nil
        transport = nil
        h = nil
        super.tearDown()
    }

    // MARK: - Ayudas

    private func connect() {
        vc.connection(h.conn, screenDidChange: .connected(host: "equipo-prueba"))
        h.drain()
    }

    private func screenMessages() -> [[String: Any]] {
        h.drain()
        return h.sent(transport).filter { ($0["type"] as? String) == "screen" }
    }

    private func actions() -> [String] {
        return screenMessages().compactMap { $0["action"] as? String }
    }

    private func twoMonitors() {
        vc.connection(h.conn, didReceive: [
            ScreenMonitor(index: 0, name: "Pantalla 1", width: 2560, height: 1440),
            ScreenMonitor(index: 3, name: "Pantalla 2", width: 1920, height: 1080)
        ], error: nil)
    }

    private func jpeg() -> Data {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 16, height: 8))
        let image = renderer.image { context in
            UIColor.red.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 16, height: 8))
        }
        return image.jpegData(compressionQuality: 0.8)!
    }

    /// Espera a que termine de decodificar y entrega en este hilo lo que quedó listo.
    private func flushDecoder() {
        decodeQueue.sync {}
        deliveriesLock.lock()
        let blocks = deliveries
        deliveries = []
        deliveriesLock.unlock()
        blocks.forEach { $0() }
    }

    private func showOneFrame() {
        decoder.submit(jpeg())
        flushDecoder()
    }

    // MARK: - Estado inicial y conexión

    func testStartsStoppedWithEverythingDisabledWhileOffline() {
        XCTAssertEqual(vc.mode, .stopped)
        XCTAssertFalse(vc.startButton.isEnabled)
        XCTAssertFalse(vc.pauseButton.isEnabled)
        XCTAssertFalse(vc.stopButton.isEnabled)
        XCTAssertFalse(vc.refreshButton.isEnabled)
        XCTAssertTrue(vc.fpsLabel.isHidden)
        XCTAssertTrue(vc.monitorControl.isHidden)
        XCTAssertEqual(vc.messageLabel.text, ScreenViewController.idleText)
        XCTAssertTrue(actions().isEmpty)
    }

    func testDiagnosticsLineShowsTheInjectedText() {
        XCTAssertTrue(vc.diagnosticsLabel.text?.contains("diagnóstico de prueba") ?? false)
        XCTAssertTrue(vc.diagnosticsLabel.text?.contains("MiniDeck v") ?? false)
    }

    func testConnectingAsksForMonitorsWithoutRefresh() {
        connect()
        let messages = screenMessages()
        XCTAssertEqual(messages.count, 1)
        XCTAssertEqual(messages.first?["action"] as? String, "list")
        XCTAssertNotEqual(messages.first?["refresh"] as? Bool, true)
        XCTAssertTrue(vc.startButton.isEnabled)
        XCTAssertTrue(vc.refreshButton.isEnabled)
    }

    // MARK: - Iniciar, pausar, detener

    func testStartSendsStartAndEnablesPauseAndStop() {
        connect()
        vc.startTapped()
        XCTAssertEqual(actions(), ["list", "start"])
        XCTAssertEqual(screenMessages().last?["monitor"] as? Int, 0)
        XCTAssertEqual(vc.mode, .running)
        XCTAssertFalse(vc.startButton.isEnabled)
        XCTAssertTrue(vc.pauseButton.isEnabled)
        XCTAssertTrue(vc.stopButton.isEnabled)
        XCTAssertFalse(vc.fpsLabel.isHidden)
    }

    func testStartTwiceSendsOneStart() {
        connect()
        vc.startTapped()
        vc.startTapped()
        XCTAssertEqual(actions(), ["list", "start"])
    }

    func testStartWhileOfflineSendsNothing() {
        vc.startTapped()
        XCTAssertEqual(vc.mode, .stopped)
        XCTAssertTrue(actions().isEmpty)
    }

    func testDecodedFrameIsShownAndHidesTheMessage() {
        connect()
        vc.startTapped()
        XCTAssertNil(vc.imageView.image)
        showOneFrame()
        XCTAssertNotNil(vc.imageView.image)
        XCTAssertTrue(vc.messageLabel.isHidden)
    }

    func testPauseSendsStopAndKeepsTheLastImage() {
        connect()
        vc.startTapped()
        showOneFrame()
        vc.pauseTapped()
        XCTAssertEqual(actions(), ["list", "start", "stop"])
        XCTAssertEqual(vc.mode, .paused)
        XCTAssertNotNil(vc.imageView.image)
        XCTAssertTrue(vc.startButton.isEnabled)
        XCTAssertFalse(vc.pauseButton.isEnabled)
        XCTAssertTrue(vc.stopButton.isEnabled)
        XCTAssertTrue(vc.fpsLabel.isHidden)
    }

    func testFrameDecodedAfterPauseIsNotShown() {
        connect()
        vc.startTapped()
        decoder.submit(jpeg())
        decodeQueue.sync {}
        vc.stopTapped()
        flushDecoder()
        XCTAssertNil(vc.imageView.image)
    }

    func testStopClearsTheImageAndSendsStop() {
        connect()
        vc.startTapped()
        showOneFrame()
        vc.stopTapped()
        XCTAssertEqual(actions(), ["list", "start", "stop"])
        XCTAssertEqual(vc.mode, .stopped)
        XCTAssertNil(vc.imageView.image)
        XCTAssertEqual(vc.messageLabel.text, ScreenViewController.idleText)
        XCTAssertFalse(vc.stopButton.isEnabled)
    }

    func testStopAfterPauseDoesNotSendASecondStop() {
        connect()
        vc.startTapped()
        vc.pauseTapped()
        vc.stopTapped()
        XCTAssertEqual(actions(), ["list", "start", "stop"])
        XCTAssertEqual(vc.mode, .stopped)
    }

    // MARK: - Salir de la pestaña y background

    func testLeavingTheTabStopsTheMirror() {
        connect()
        vc.startTapped()
        vc.viewDidDisappear(false)
        XCTAssertEqual(actions(), ["list", "start", "stop"])
        XCTAssertEqual(vc.mode, .stopped)
        XCTAssertEqual(clock.pendingCount, 0, "no quedan timers vivos fuera de la pestaña")
    }

    func testEnteringBackgroundStopsTheMirror() {
        connect()
        vc.startTapped()
        NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        XCTAssertEqual(actions(), ["list", "start", "stop"])
        XCTAssertEqual(vc.mode, .stopped)
    }

    // MARK: - Respuestas del servidor

    func testOwnStopReplyAfterRestartDoesNotStopTheMirror() {
        connect()
        vc.startTapped()
        vc.pauseTapped()
        vc.startTapped()
        // La respuesta al stop de la pausa llega después del start nuevo.
        vc.connection(h.conn, didReceive: ScreenState.inactive())
        XCTAssertEqual(vc.mode, .running)
        XCTAssertEqual(actions(), ["list", "start", "stop", "start"])
    }

    func testServerErrorStopsWithoutSendingStop() {
        connect()
        vc.startTapped()
        showOneFrame()
        vc.connection(h.conn, didReceive: ScreenState.inactive(error: "ffmpeg_missing"))
        XCTAssertEqual(vc.mode, .stopped)
        XCTAssertNil(vc.imageView.image)
        XCTAssertEqual(vc.messageLabel.text, Messages.screenErrorText("ffmpeg_missing"))
        XCTAssertFalse(vc.messageLabel.isHidden)
        XCTAssertEqual(actions(), ["list", "start"])
        XCTAssertTrue(vc.startButton.isEnabled)
    }

    func testLosingTheConnectionStopsAndSaysSo() {
        connect()
        vc.startTapped()
        vc.connection(h.conn, screenDidChange: .connecting)
        XCTAssertEqual(vc.mode, .stopped)
        XCTAssertEqual(vc.messageLabel.text, "Se perdió la conexión con el equipo")
        XCTAssertFalse(vc.startButton.isEnabled)
        XCTAssertEqual(actions(), ["list", "start"], "sin conexión no hay a quién mandarle stop")
    }

    // MARK: - Monitores

    func testOneMonitorHidesTheSelector() {
        connect()
        vc.connection(h.conn, didReceive: [ScreenMonitor(index: 0, name: "Pantalla 1", width: 2560, height: 1440)],
                      error: nil)
        XCTAssertTrue(vc.monitorControl.isHidden)
        XCTAssertEqual(vc.selectedMonitor, 0)
    }

    func testTwoMonitorsShowTheSelectorAndStartUsesTheChosenIndex() {
        connect()
        twoMonitors()
        XCTAssertFalse(vc.monitorControl.isHidden)
        XCTAssertEqual(vc.monitorControl.numberOfSegments, 2)
        XCTAssertEqual(vc.monitorControl.selectedSegmentIndex, 0)
        vc.monitorControl.selectedSegmentIndex = 1
        vc.startTapped()
        XCTAssertEqual(screenMessages().last?["monitor"] as? Int, 3)
    }

    func testChangingMonitorWhileRunningSwitchesWithoutStop() {
        connect()
        twoMonitors()
        vc.startTapped()
        vc.monitorControl.selectedSegmentIndex = 1
        vc.monitorChanged()
        XCTAssertEqual(actions(), ["list", "start", "start"])
        XCTAssertEqual(screenMessages().last?["monitor"] as? Int, 3)
        XCTAssertEqual(vc.mode, .running)
    }

    func testChangingMonitorWhilePausedClearsTheOldImage() {
        connect()
        twoMonitors()
        vc.startTapped()
        showOneFrame()
        vc.pauseTapped()
        vc.monitorControl.selectedSegmentIndex = 1
        vc.monitorChanged()
        XCTAssertEqual(vc.mode, .stopped)
        XCTAssertNil(vc.imageView.image)
        XCTAssertEqual(actions(), ["list", "start", "stop"])
    }

    func testRefreshAsksAgainOnceAndReenablesWithTheAnswer() {
        connect()
        vc.refreshTapped()
        vc.refreshTapped()
        let messages = screenMessages()
        XCTAssertEqual(messages.count, 2)
        XCTAssertEqual(messages.last?["action"] as? String, "list")
        XCTAssertEqual(messages.last?["refresh"] as? Bool, true)
        XCTAssertFalse(vc.refreshButton.isEnabled)
        XCTAssertEqual(vc.refreshButton.title(for: .normal), "Buscando…")

        twoMonitors()
        XCTAssertTrue(vc.refreshButton.isEnabled)
        XCTAssertEqual(vc.refreshButton.title(for: .normal), "Actualizar monitores")
        XCTAssertEqual(vc.monitors.count, 2)
    }

    func testRefreshKeepsTheSelectedMonitor() {
        connect()
        twoMonitors()
        vc.monitorControl.selectedSegmentIndex = 1
        twoMonitors()
        XCTAssertEqual(vc.monitorControl.selectedSegmentIndex, 1)
        XCTAssertEqual(vc.selectedMonitor, 3)
    }

    func testListErrorIsShownWhenStoppedAndKeepsTheOldList() {
        connect()
        twoMonitors()
        vc.refreshTapped()
        vc.connection(h.conn, didReceive: [], error: "ffmpeg_missing")
        XCTAssertEqual(vc.messageLabel.text, Messages.screenErrorText("ffmpeg_missing"))
        XCTAssertEqual(vc.monitors.count, 2)
        XCTAssertTrue(vc.refreshButton.isEnabled)
    }
}

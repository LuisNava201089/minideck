import XCTest
import UIKit
@testable import MiniDeck

/// Toque único en Pantalla y cápsula de controles (plan 1 y 4.1). Un toque con un
/// dedo muestra u oculta los controles en pantalla completa. Una prueba por cada
/// conflicto: tres dedos, deslizar entre vistas y los botones de la cápsula.
final class ScreenTapTests: XCTestCase {

    private var h: Harness!
    private var transport: FakeTransport!
    private var clock: FakeClock!
    private var session: ScreenSession!
    private var vc: ScreenViewController!

    override func setUp() {
        super.setUp()
        h = Harness()
        clock = FakeClock()
        session = ScreenSession(connection: h.conn, clock: clock,
                                decoder: ScreenDecoder(queue: DispatchQueue(label: "test.tap.decode"), deliver: { _ in }),
                                pipeline: ScreenVideoPipeline(decoder: FakeH264Decoder(),
                                                              queue: DispatchQueue(label: "test.tap.video"),
                                                              deliver: { _ in }))
        vc = ScreenViewController(session: session, diagnostics: { "diagnóstico de prueba" }, clock: clock)
        h.conn.screenDelegate = nil
        transport = h.connectToWelcome()
        h.drain()
        vc.loadViewIfNeeded()
        vc.viewWillAppear(false)
    }

    override func tearDown() {
        vc = nil
        session = nil
        transport = nil
        h = nil
        super.tearDown()
    }

    private func startRunning() {
        session.connection(h.conn, screenDidChange: .connected(host: "equipo-prueba"))
        h.drain()
        vc.startTapped()
    }

    // MARK: - El reconocedor

    func testSingleTapIsOneFingerOneTapOnTheScreenView() {
        guard let tap = vc.singleTap else { return XCTFail("falta el toque simple") }
        XCTAssertEqual(tap.numberOfTouchesRequired, 1)
        XCTAssertEqual(tap.numberOfTapsRequired, 1)
        XCTAssertTrue(tap.view === vc.view)
        XCTAssertTrue((tap.delegate as AnyObject?) === vc)
    }

    // MARK: - Conflictos

    /// Tres dedos: el toque simple espera a que falle el de tres dedos.
    func testSingleTapWaitsForTheThreeFingerTapToFail() {
        guard let tap = vc.singleTap, let three = vc.threeFingerTap else { return XCTFail("faltan reconocedores") }
        XCTAssertTrue(vc.gestureRecognizer(tap, shouldRequireFailureOf: three))
        XCTAssertEqual(three.numberOfTouchesRequired, 3, "los 3 dedos siguen igual")
        XCTAssertTrue(three.view === vc.view)
    }

    /// Deslizar entre vistas: el toque no frena ni demora al paginado.
    func testSingleTapNeverBlocksPaging() {
        guard let tap = vc.singleTap else { return XCTFail("falta el toque simple") }
        let pager = UIScrollView()
        XCTAssertTrue(vc.gestureRecognizer(tap, shouldRecognizeSimultaneouslyWith: pager.panGestureRecognizer))
        XCTAssertFalse(vc.gestureRecognizer(tap, shouldRequireFailureOf: pager.panGestureRecognizer))
        XCTAssertFalse(tap.cancelsTouchesInView, "no le quita el toque a nadie")
        XCTAssertFalse(tap.delaysTouchesBegan)
    }

    /// Botones de la cápsula: un toque sobre ellos es del botón, no del gesto.
    func testSingleTapIgnoresTouchesOnTheCapsule() {
        XCTAssertFalse(vc.shouldHandleSingleTap(touchIn: vc.startButton))
        XCTAssertFalse(vc.shouldHandleSingleTap(touchIn: vc.stopButton))
        XCTAssertFalse(vc.shouldHandleSingleTap(touchIn: vc.monitorControl))
        XCTAssertFalse(vc.shouldHandleSingleTap(touchIn: vc.controlsView))
        XCTAssertTrue(vc.shouldHandleSingleTap(touchIn: vc.videoView))
        XCTAssertTrue(vc.shouldHandleSingleTap(touchIn: vc.imageView))
        XCTAssertTrue(vc.shouldHandleSingleTap(touchIn: vc.view))
    }

    // MARK: - Comportamiento

    func testSingleTapTogglesTheControlsInFullScreenAndTheyHideAfterThreeSeconds() {
        startRunning()
        XCTAssertTrue(vc.isFullScreen)
        XCTAssertTrue(vc.controlsVisible)
        vc.singleTapped()
        XCTAssertFalse(vc.controlsVisible)
        XCTAssertTrue(vc.controlsView.isHidden)
        vc.singleTapped()
        XCTAssertTrue(vc.controlsVisible)
        XCTAssertFalse(vc.controlsView.isHidden)
        clock.advance(by: 2.9)
        XCTAssertTrue(vc.controlsVisible)
        clock.advance(by: 0.2)
        XCTAssertFalse(vc.controlsVisible, "se ocultan solos a los 3 s")
        XCTAssertTrue(vc.isFullScreen, "ocultar no sale de pantalla completa")
    }

    func testSingleTapOutsideFullScreenKeepsTheControls() {
        vc.singleTapped()
        XCTAssertTrue(vc.controlsVisible)
        XCTAssertFalse(vc.controlsView.isHidden)
    }

    // MARK: - Cápsula y píldora técnica

    func testControlsFloatInACapsuleOverTheVideo() {
        vc.view.frame = CGRect(x: 0, y: 0, width: 1024, height: 712)
        vc.view.layoutIfNeeded()
        let capsule = vc.controlsView.frame
        XCTAssertLessThan(capsule.width, 1024, "no ocupa todo el ancho: flota")
        XCTAssertEqual(vc.controlsView.layer.cornerRadius, capsule.height / 2, accuracy: 0.5)
        XCTAssertGreaterThanOrEqual(vc.imageView.frame.maxY, capsule.maxY, "el vídeo sigue debajo de la cápsula")
        XCTAssertGreaterThanOrEqual(vc.startButton.frame.height, Theme.minTouch)
    }

    func testTechnicalDataIsAPillAtTheTopRight() {
        startRunning()
        vc.view.frame = CGRect(x: 0, y: 0, width: 1024, height: 768)
        vc.view.layoutIfNeeded()
        XCTAssertFalse(vc.fpsLabel.isHidden)
        XCTAssertGreaterThan(vc.fpsLabel.layer.cornerRadius, 0)
        XCTAssertGreaterThan(vc.fpsLabel.frame.midX, 512)
        XCTAssertLessThan(vc.fpsLabel.frame.midY, 384)
    }
}

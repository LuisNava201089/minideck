import XCTest
import UIKit
@testable import MiniDeck

/// Lo que la sesión 3 le AGREGA a ScreenSession: un aviso de cambio de modo
/// (para el punto verde de la barra) y contadores que solo suman (para el
/// Diagnóstico). Nada de esto cambia estados, transiciones ni temporizadores.
final class ScreenSessionAdditionsTests: XCTestCase {

    /// Sesión con conexión real (transporte falso), reloj manual y decodificador
    /// de video falso. Los avisos de la conexión se entregan a mano.
    private final class Rig {
        let h = Harness()
        let clock = FakeClock()
        let fake = FakeH264Decoder()
        let videoQueue = DispatchQueue(label: "test.additions.video")
        private let lock = NSLock()
        private var videoDeliveries: [() -> Void] = []
        var pipeline: ScreenVideoPipeline!
        var session: ScreenSession!
        var transport: FakeTransport!

        init() {
            pipeline = ScreenVideoPipeline(decoder: fake, queue: videoQueue, deliver: { [weak self] block in
                guard let self = self else { return }
                self.lock.lock()
                self.videoDeliveries.append(block)
                self.lock.unlock()
            })
            session = ScreenSession(connection: h.conn, clock: clock,
                                    decoder: ScreenDecoder(queue: DispatchQueue(label: "test.additions.decode"), deliver: { _ in }),
                                    pipeline: pipeline)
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

        func feedVideo(_ payload: Data) {
            pipeline.submit(payload)
            videoQueue.sync {}
            lock.lock()
            let blocks = videoDeliveries
            videoDeliveries = []
            lock.unlock()
            blocks.forEach { $0() }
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
    }

    private final class ModeSpy: ScreenSessionModeObserver {
        private(set) var modes: [ScreenSession.Mode] = []
        private(set) var allOnMain = true

        func screenSession(_ session: ScreenSession, didChangeMode mode: ScreenSession.Mode) {
            if !Thread.isMainThread { allOnMain = false }
            modes.append(mode)
        }
    }

    private final class ViewSpy: ScreenSessionObserver {
        func screenSessionDidChange(_ session: ScreenSession) {}
        func screenSession(_ session: ScreenSession, show frame: ScreenFrame) {}
        func screenSessionDidHalt(_ session: ScreenSession) {}
        func screenSessionWantsControls(_ session: ScreenSession) {}
    }

    /// start → pause → segundo plano → frente → reanudar (desde pausa), y además
    /// running → segundo plano → frente (reanudación sola). El modo tras cada paso.
    private func runCycle(_ rig: Rig) -> [ScreenSession.Mode] {
        var samples: [ScreenSession.Mode] = [rig.session.mode]
        rig.connect()
        samples.append(rig.session.mode)
        rig.session.start()
        rig.h.drain()
        samples.append(rig.session.mode)
        rig.session.pause()
        rig.h.drain()
        samples.append(rig.session.mode)
        rig.goBackground()
        samples.append(rig.session.mode)
        rig.comeBack()
        samples.append(rig.session.mode)
        rig.session.start()
        rig.h.drain()
        samples.append(rig.session.mode)
        rig.goBackground()
        samples.append(rig.session.mode)
        rig.comeBack()
        samples.append(rig.session.mode)
        return samples
    }

    // MARK: - Aviso de modo

    func testModeCallbackDoesNotChangeTheModeSequence() {
        let plainRig = Rig()
        let plain = runCycle(plainRig)

        let rig = Rig()
        let spy = ModeSpy()
        rig.session.modeObserver = spy
        let observed = runCycle(rig)

        XCTAssertEqual(observed, plain, "registrar el aviso no cambia la secuencia de modos")
        XCTAssertTrue(plain.contains(.paused))
        XCTAssertTrue(plain.contains(.suspended))
        XCTAssertEqual(plain.last, .running)

        var changes: [ScreenSession.Mode] = []
        var previous = plain[0]
        for mode in plain.dropFirst() where mode != previous {
            changes.append(mode)
            previous = mode
        }
        XCTAssertEqual(spy.modes, changes, "un aviso por cambio, en orden")
        XCTAssertTrue(spy.allOnMain, "el aviso llega en el hilo principal")
        XCTAssertEqual(rig.h.sentTypes(rig.transport).filter { $0 == "screen" }.count,
                       plainRig.h.sentTypes(plainRig.transport).filter { $0 == "screen" }.count,
                       "lo mismo hacia el servidor")
    }

    func testModeObserverIsWeak() {
        let rig = Rig()
        var spy: ModeSpy? = ModeSpy()
        rig.session.modeObserver = spy
        spy = nil
        XCTAssertNil(rig.session.modeObserver)
        rig.connect()
        XCTAssertTrue(rig.session.start())
        XCTAssertEqual(rig.session.mode, .running)
    }

    // MARK: - Contadores

    func testStatsCountFramesShownAndOffscreen() {
        let rig = Rig()
        rig.connect()
        rig.session.start()
        rig.h.drain()
        rig.feedVideo(H264Fixture.keyframe(time: 1))
        XCTAssertEqual(rig.session.stats.framesDecoded, 1)
        XCTAssertEqual(rig.session.stats.framesOffscreen, 1)
        XCTAssertEqual(rig.session.stats.framesShown, 0)

        let view = ViewSpy()
        rig.session.attach(view)
        rig.feedVideo(H264Fixture.pFrame(time: 2))
        XCTAssertEqual(rig.session.stats.framesDecoded, 2)
        XCTAssertEqual(rig.session.stats.framesShown, 1)
        XCTAssertEqual(rig.session.stats.framesOffscreen, 1)
        rig.session.detach(view)
    }

    func testStatsCountDecoderFailuresResyncsAndLadderDrops() {
        let rig = Rig()
        rig.fake.decodeFailures = [2: .decodeFailed(-12909), 3: .decodeFailed(-12909)]
        rig.connect()
        rig.session.start()
        rig.h.drain()
        rig.feedVideo(H264Fixture.keyframe(time: 1))
        rig.feedVideo(H264Fixture.pFrame(time: 2))       // falla: resync
        rig.feedVideo(H264Fixture.keyframe(time: 3))     // falla otra vez: baja un escalón
        XCTAssertEqual(rig.session.stats.decoderFailures, 2)
        XCTAssertEqual(rig.session.stats.resyncs, 1)
        XCTAssertEqual(rig.session.stats.ladderDrops, 1)
    }

    func testStatsCountBackgroundResumesCancellationsAndMemoryWarnings() {
        let rig = Rig()
        rig.connect()
        rig.session.start()
        rig.h.drain()
        rig.goBackground()
        XCTAssertEqual(rig.session.stats.backgroundCycles, 1)
        rig.comeBack()
        XCTAssertEqual(rig.session.mode, .running)
        XCTAssertEqual(rig.session.stats.resumes, 1)

        rig.goBackground()
        XCTAssertEqual(rig.session.stats.backgroundCycles, 2)
        rig.session.enterForeground()
        rig.clock.advance(by: ScreenSession.resumeTimeout)
        XCTAssertEqual(rig.session.mode, .stopped)
        XCTAssertEqual(rig.session.stats.resumesCancelled, 1)
        XCTAssertEqual(rig.session.stats.resumes, 1)

        rig.session.didReceiveMemoryWarning()
        XCTAssertEqual(rig.session.stats.memoryWarnings, 1)
    }
}

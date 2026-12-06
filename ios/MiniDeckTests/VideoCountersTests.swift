import XCTest
import UIKit
@testable import MiniDeck

private final class TimeBox {
    var now: TimeInterval = 0
}

private final class QuietIdleProvider: IdleTimerProvider {
    var isIdleTimerDisabled = false
}

/// Diagnóstico (plan, sección 7): cola máxima, desbordes del pipeline y
/// milisegundos de la última reanudación. Solo contadores: nada decide con ellos.
final class VideoCountersTests: XCTestCase {

    private var box: TimeBox!

    override func setUp() {
        super.setUp()
        box = TimeBox()
    }

    private func makeCounters() -> VideoCounters {
        let box = self.box!
        return VideoCounters(now: { box.now })
    }

    // MARK: - Cola y desbordes

    func testQueueMaximumKeepsTheHighestDepth() {
        let counters = makeCounters()
        counters.noteQueued(3)
        counters.noteQueued(7)
        counters.noteQueued(2)
        XCTAssertEqual(counters.maxQueued, 7)
    }

    func testOverflowsAddUp() {
        let counters = makeCounters()
        counters.noteOverflow()
        counters.noteOverflow()
        XCTAssertEqual(counters.overflows, 2)
    }

    /// Se escriben desde la cola de la conexión y se leen en el hilo principal.
    func testConcurrentWritesAreNotLost() {
        let counters = makeCounters()
        DispatchQueue.concurrentPerform(iterations: 4000) { index in
            counters.noteQueued(index % 40)
            counters.noteOverflow()
            counters.noteFrameDelivered()
            _ = counters.maxQueued
        }
        XCTAssertEqual(counters.overflows, 4000)
        XCTAssertEqual(counters.maxQueued, 39)
    }

    func testPipelineReportsItsQueueDepthAndOverflows() {
        let queue = DispatchQueue(label: "test.counters.video")
        let counters = makeCounters()
        let pipeline = ScreenVideoPipeline(decoder: FakeH264Decoder(), queue: queue, deliver: { _ in }, counters: counters)
        queue.suspend()
        for index in 0...ScreenVideoPipeline.maxQueued {
            pipeline.submit(H264Fixture.pFrame(time: UInt32(index)))
        }
        queue.resume()
        queue.sync {}
        XCTAssertEqual(counters.maxQueued, ScreenVideoPipeline.maxQueued)
        XCTAssertEqual(counters.overflows, 1)
    }

    // MARK: - Reanudación

    func testResumeIsMeasuredFromForegroundToTheFirstFrame() {
        let counters = makeCounters()
        box.now = 100
        counters.noteForeground()
        box.now = 100.4
        counters.modeChanged(from: .suspended, to: .running)
        XCTAssertNil(counters.lastResume, "todavía sin cuadro")
        box.now = 101.25
        counters.noteFrameDelivered()
        XCTAssertEqual(counters.lastResume, .firstFrame(ms: 1250))
        box.now = 105
        counters.noteFrameDelivered()
        XCTAssertEqual(counters.lastResume, .firstFrame(ms: 1250), "solo cuenta el primero")
    }

    func testFramesWithoutAResumeMeasureNothing() {
        let counters = makeCounters()
        counters.modeChanged(from: .stopped, to: .running)
        box.now = 3
        counters.noteFrameDelivered()
        XCTAssertNil(counters.lastResume)
    }

    func testGoingBackgroundBeforeTheFirstFrameDropsTheMeasure() {
        let counters = makeCounters()
        counters.modeChanged(from: .suspended, to: .running)
        counters.modeChanged(from: .running, to: .suspended)
        box.now = 9
        counters.noteFrameDelivered()
        XCTAssertNil(counters.lastResume)
    }

    func testCancelledResumeKeepsItsReason() {
        let counters = makeCounters()
        counters.modeChanged(from: .suspended, to: .stopped)
        XCTAssertEqual(counters.lastResume, .cancelled(reason: nil))
        counters.noteCancelReason("No se pudo retomar")
        XCTAssertEqual(counters.lastResume, .cancelled(reason: "No se pudo retomar"))
        counters.noteCancelReason("otro")
        XCTAssertEqual(counters.lastResume, .cancelled(reason: "No se pudo retomar"), "el motivo no se pisa")
    }

    func testVideoAndJpegDeliveriesEndAPendingResume() {
        let counters = makeCounters()
        let queue = DispatchQueue(label: "test.counters.deliver")
        let lock = NSLock()
        var blocks: [() -> Void] = []
        let collect: (@escaping () -> Void) -> Void = { block in
            lock.lock()
            blocks.append(block)
            lock.unlock()
        }
        let flush = {
            queue.sync {}
            lock.lock()
            let pending = blocks
            blocks = []
            lock.unlock()
            pending.forEach { $0() }
        }

        let pipeline = ScreenVideoPipeline(decoder: FakeH264Decoder(), queue: queue, deliver: collect, counters: counters)
        counters.modeChanged(from: .suspended, to: .running)
        pipeline.submit(H264Fixture.keyframe(time: 1))
        box.now = 0.5
        flush()
        XCTAssertEqual(counters.lastResume, .firstFrame(ms: 500))

        let jpeg = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).jpegData(withCompressionQuality: 0.8) { context in
            UIColor.red.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
        }
        let decoder = ScreenDecoder(queue: queue, deliver: collect, counters: counters)
        box.now = 10
        counters.modeChanged(from: .suspended, to: .running)
        decoder.submit(jpeg)
        box.now = 10.2
        flush()
        XCTAssertEqual(counters.lastResume, .firstFrame(ms: 200))
    }

    /// El contenedor es el observador de modo: le pasa cada cambio a los contadores.
    func testRootContainerForwardsModeChangesToTheCounters() {
        let suite = "test.counters.root"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        let h = Harness()
        let session = ScreenSession(connection: h.conn, clock: FakeClock(),
                                    decoder: ScreenDecoder(queue: DispatchQueue(label: "test.counters.root.decode"), deliver: { _ in }),
                                    pipeline: ScreenVideoPipeline(decoder: FakeH264Decoder(),
                                                                  queue: DispatchQueue(label: "test.counters.root.video"),
                                                                  deliver: { _ in }))
        let counters = makeCounters()
        let root = RootContainerViewController(store: DeviceStore(defaults: defaults), tokens: FakeTokenStore(),
                                               idleTimer: IdleTimerController(provider: QuietIdleProvider(), clock: FakeClock()),
                                               launchedAt: Date(), connection: h.conn, screenSession: session,
                                               settings: AppSettings(defaults: defaults),
                                               brightness: BrightnessController(screen: FakeScreen(0.8)),
                                               stats: AppStats(), counters: counters, clock: FakeClock())
        root.loadViewIfNeeded()
        h.conn.delegate = h.recorder

        root.screenSession(session, didChangeMode: .running)
        root.screenSession(session, didChangeMode: .suspended)
        box.now = 10
        counters.noteForeground()
        box.now = 10.2
        root.screenSession(session, didChangeMode: .running)
        box.now = 10.9
        counters.noteFrameDelivered()
        XCTAssertEqual(counters.lastResume, .firstFrame(ms: 900))

        root.screenSession(session, didChangeMode: .suspended)
        root.screenSession(session, didChangeMode: .stopped)
        XCTAssertEqual(counters.lastResume, .cancelled(reason: nil))
        // El motivo se lee en la vuelta siguiente del hilo principal, ya escrito por la sesión.
        let turn = expectation(description: "vuelta del hilo principal")
        DispatchQueue.main.async { turn.fulfill() }
        wait(for: [turn], timeout: 2)
        XCTAssertEqual(counters.lastResume, .cancelled(reason: session.message))
        defaults.removePersistentDomain(forName: suite)
    }

    // MARK: - Texto del Diagnóstico

    func testReportShowsQueueOverflowsAndResume() {
        let suite = "test.counters.report"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        let counters = makeCounters()
        counters.noteQueued(7)
        counters.noteOverflow()
        counters.noteOverflow()
        box.now = 1
        counters.modeChanged(from: .suspended, to: .running)
        box.now = 1.84
        counters.noteFrameDelivered()
        let system = SystemSnapshot(appVersion: "0.6.0", build: "1", iosVersion: "12.5.7", model: "iPad4,4",
                                    uptime: 10, memoryMB: nil, maxMemoryMB: nil, cpuPercent: nil, thermal: "normal")
        let text = DiagnosticsReport.text(system: system, session: ScreenSession(connection: Harness().conn, clock: FakeClock()),
                                          stats: AppStats(), store: DeviceStore(defaults: defaults), tokens: FakeTokenStore(),
                                          idle: IdleTimerController(provider: QuietIdleProvider(), clock: FakeClock()),
                                          launchedAt: Date(), counters: counters)
        XCTAssertTrue(text.contains("cola máxima: 7 · desbordes: 2"), text)
        XCTAssertTrue(text.contains("última reanudación: 840 ms hasta el primer cuadro"), text)
        XCTAssertFalse(text.contains("pendiente"), text)
        defaults.removePersistentDomain(forName: suite)
    }
}

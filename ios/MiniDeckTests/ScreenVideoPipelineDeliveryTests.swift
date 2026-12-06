import XCTest
import CoreVideo
@testable import MiniDeck

/// Entrega en orden (B3b, punto 1), cuadros pisados (agregado A), cola de
/// espera (punto 3) y variación de llegada (punto 2) del pipeline.
final class ScreenVideoPipelineDeliveryTests: XCTestCase {

    private var queue: DispatchQueue!
    private var fake: FakeH264Decoder!
    private var counters: VideoCounters!
    private var clock: PlayoutClockBox!
    private var deliveries: [() -> Void] = []
    private let deliveriesLock = NSLock()
    private var frames: [ScreenVideoFrame] = []

    override func setUp() {
        super.setUp()
        queue = DispatchQueue(label: "test.screen-video.delivery")
        fake = FakeH264Decoder()
        clock = PlayoutClockBox()
        let box = clock!
        counters = VideoCounters(now: { box.now })
        deliveries = []
        frames = []
    }

    override func tearDown() {
        fake = nil
        queue = nil
        counters = nil
        super.tearDown()
    }

    private func makePipeline(_ delivery: ScreenVideoPipeline.Delivery) -> ScreenVideoPipeline {
        let box = clock!
        let pipeline = ScreenVideoPipeline(decoder: fake, queue: queue, deliver: { [weak self] block in
            guard let self = self else { return }
            self.deliveriesLock.lock()
            self.deliveries.append(block)
            self.deliveriesLock.unlock()
        }, counters: counters, delivery: delivery, now: { box.now })
        pipeline.onFrame = { [weak self] frame in self?.frames.append(frame) }
        return pipeline
    }

    private func flush() {
        queue.sync {}
        deliveriesLock.lock()
        let blocks = deliveries
        deliveries = []
        deliveriesLock.unlock()
        blocks.forEach { $0() }
    }

    private var pendingDeliveries: Int {
        deliveriesLock.lock()
        defer { deliveriesLock.unlock() }
        return deliveries.count
    }

    // MARK: - En orden

    func testInOrderDeliversEveryDecodedFrameInOrderInOneTurn() {
        let pipeline = makePipeline(.inOrder)
        pipeline.submit(H264Fixture.keyframe(time: 1))
        pipeline.submit(H264Fixture.pFrame(time: 2))
        pipeline.submit(H264Fixture.pFrame(time: 3))
        queue.sync {}
        XCTAssertEqual(pendingDeliveries, 1, "una sola vuelta al hilo principal")
        flush()
        XCTAssertEqual(frames.map { $0.serverTime }, [1, 2, 3], "ninguno pisado")
        XCTAssertEqual(counters.overwritten, 0)
    }

    func testInOrderKeepsTheNewestEightAndCountsTheRestAsOverwritten() {
        let pipeline = makePipeline(.inOrder)
        pipeline.submit(H264Fixture.keyframe(time: 1))
        for time in 2...11 {
            pipeline.submit(H264Fixture.pFrame(time: UInt32(time)))
        }
        flush()
        XCTAssertEqual(ScreenVideoPipeline.maxPending, 8)
        XCTAssertEqual(frames.map { $0.serverTime }, Array(4...11).map { UInt32($0) })
        XCTAssertEqual(counters.overwritten, 3)
        XCTAssertEqual(fake.decodeCalls.count, 11, "el decodificador recibió todos")
    }

    func testLatestCountsTheFramesItOverwrites() {
        let pipeline = makePipeline(.latest)
        pipeline.submit(H264Fixture.keyframe(time: 1))
        pipeline.submit(H264Fixture.pFrame(time: 2))
        pipeline.submit(H264Fixture.pFrame(time: 3))
        flush()
        XCTAssertEqual(frames.map { $0.serverTime }, [3])
        XCTAssertEqual(counters.overwritten, 2, "medir el problema de la casilla única")
    }

    func testAResetInTheMiddleOfABatchDropsTheRestOfIt() {
        // Cambio de escalón o de monitor desde el primer cuadro de una vuelta.
        let pipeline = makePipeline(.inOrder)
        pipeline.onFrame = { [weak self, weak pipeline] frame in
            self?.frames.append(frame)
            pipeline?.reset()
        }
        pipeline.submit(H264Fixture.keyframe(time: 1))
        pipeline.submit(H264Fixture.pFrame(time: 2))
        pipeline.submit(H264Fixture.pFrame(time: 3))
        flush()
        XCTAssertEqual(frames.map { $0.serverTime }, [1], "lo de la generación vieja no llega")
    }

    func testResetDropsAPendingBatch() {
        let pipeline = makePipeline(.inOrder)
        pipeline.submit(H264Fixture.keyframe(time: 1))
        pipeline.submit(H264Fixture.pFrame(time: 2))
        queue.sync {}
        pipeline.reset()
        flush()
        XCTAssertTrue(frames.isEmpty)
    }

    func testDeliveryModeIsReadable() {
        XCTAssertEqual(makePipeline(.inOrder).delivery, .inOrder)
        XCTAssertEqual(makePipeline(.latest).delivery, .latest)
    }

    // MARK: - Cola de espera

    func testDepthCountsPayloadsWaitingToBeDecoded() {
        let pipeline = makePipeline(.inOrder)
        queue.suspend()
        for time in 1...5 {
            pipeline.submit(H264Fixture.pFrame(time: UInt32(time)))
        }
        XCTAssertEqual(pipeline.depth, 5)
        queue.resume()
        queue.sync {}
        XCTAssertEqual(pipeline.depth, 0)
    }

    // MARK: - Variación de llegada

    func testArrivalJitterUsesSubmitTimesAgainstServerTimes() {
        let pipeline = makePipeline(.inOrder)
        // Servidor cada 33 ms; llegan a 0, 33, 133 y 166 ms: desvíos 0, 66 y 0.
        let plan: [(at: TimeInterval, ms: UInt32)] = [(0, 0), (0.033, 33), (0.133, 67), (0.166, 100)]
        for (index, step) in plan.enumerated() {
            clock.now = 100 + step.at
            pipeline.submit(index == 0 ? H264Fixture.keyframe(time: step.ms) : H264Fixture.pFrame(time: step.ms))
        }
        flush()
        clock.now = 100.2
        let jitter = counters.arrivalJitter
        XCTAssertEqual(jitter?.p50 ?? -1, 0, accuracy: 1.5)
        XCTAssertEqual(jitter?.p95 ?? -1, 66, accuracy: 1.5)
        clock.now = 131
        XCTAssertNil(counters.arrivalJitter, "ventana de 30 s")
    }
}

import XCTest
import CoreVideo
@testable import MiniDeck

/// ScreenVideoPipeline con un decodificador falso, una cola serie propia y
/// la entrega hacia el hilo principal hecha a mano (`flush`).
///
/// No es `final`: ScreenVideoPipelineInOrderTests hereda todas estas pruebas y
/// cambia solo la configuración (la entrega).
class ScreenVideoPipelineTests: XCTestCase {

    /// Configuración de la entrega. Las subclases la cambian; nada más.
    var delivery: ScreenVideoPipeline.Delivery {
        return .latest
    }

    private var queue: DispatchQueue!
    private var fake: FakeH264Decoder!
    private var pipeline: ScreenVideoPipeline!
    private var deliveries: [() -> Void] = []
    private let deliveriesLock = NSLock()
    private var frames: [ScreenVideoFrame] = []
    private var failures: [ScreenVideoFailure] = []

    override func setUp() {
        super.setUp()
        queue = DispatchQueue(label: "test.screen-video")
        fake = FakeH264Decoder()
        deliveries = []
        frames = []
        failures = []
        pipeline = ScreenVideoPipeline(decoder: fake, queue: queue, deliver: { [weak self] block in
            guard let self = self else { return }
            self.deliveriesLock.lock()
            self.deliveries.append(block)
            self.deliveriesLock.unlock()
        }, delivery: delivery)
        pipeline.onFrame = { [weak self] frame in self?.frames.append(frame) }
        pipeline.onFailure = { [weak self] failure in self?.failures.append(failure) }
    }

    override func tearDown() {
        pipeline = nil
        fake = nil
        queue = nil
        super.tearDown()
    }

    // MARK: - Ayudas

    /// Espera a que la cola termine y entrega, en este hilo, lo que quedó pendiente.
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

    /// Manda un payload y deja que se procese y se entregue.
    private func feed(_ payload: Data) {
        pipeline.submit(payload)
        flush()
    }

    private var idrAvcc: Data {
        return H264Fixture.avcc(H264Fixture.idr())
    }

    // MARK: - Hasta el primer keyframe

    func testNothingIsDecodedBeforeTheFirstKeyframe() {
        feed(H264Fixture.pFrame(time: 1))
        feed(H264Fixture.pFrame(time: 2))
        feed(H264Fixture.pFrame(time: 3))
        XCTAssertTrue(fake.configureCalls.isEmpty)
        XCTAssertTrue(fake.decodeCalls.isEmpty)
        XCTAssertTrue(frames.isEmpty)
        XCTAssertTrue(failures.isEmpty)
    }

    func testKeyframeConfiguresOnceAndDeliversTheFrameWithTheConfiguredSize() {
        feed(H264Fixture.keyframe(time: 1234))
        XCTAssertEqual(fake.configureCalls.count, 1)
        XCTAssertEqual(fake.configureCalls.first?.sps, Data(H264Fixture.sps()))
        XCTAssertEqual(fake.configureCalls.first?.pps, Data(H264Fixture.pps()))
        XCTAssertEqual(fake.decodeCalls, [idrAvcc])
        XCTAssertEqual(frames.count, 1)
        XCTAssertEqual(frames.first?.serverTime, 1234)
        XCTAssertEqual(frames.first?.width, 64)
        XCTAssertEqual(frames.first?.height, 48)
        XCTAssertTrue(failures.isEmpty)
    }

    func testConfiguredSizeComesFromTheDecoder() {
        fake.size = (width: 1440, height: 1080)
        feed(H264Fixture.keyframe())
        XCTAssertEqual(frames.first?.width, 1440)
        XCTAssertEqual(frames.first?.height, 1080)
    }

    func testLaterKeyframesWithTheSameParametersDoNotReconfigure() {
        feed(H264Fixture.keyframe(time: 1))
        feed(H264Fixture.pFrame(time: 2))
        feed(H264Fixture.keyframe(time: 3))
        XCTAssertEqual(fake.configureCalls.count, 1)
        XCTAssertEqual(fake.decodeCalls.count, 3)
        XCTAssertEqual(frames.count, 3)
        XCTAssertTrue(failures.isEmpty)
    }

    func testChangedSpsInTheMiddleReconfiguresAndKeepsGoing() {
        feed(H264Fixture.keyframe(time: 1, spsTag: 0x11))
        feed(H264Fixture.pFrame(time: 2))
        feed(H264Fixture.keyframe(time: 3, spsTag: 0x12))
        feed(H264Fixture.pFrame(time: 4))
        XCTAssertEqual(fake.configureCalls.count, 2)
        XCTAssertEqual(fake.configureCalls.last?.sps, Data(H264Fixture.sps(0x12)))
        XCTAssertEqual(fake.decodeCalls.count, 4)
        XCTAssertEqual(frames.count, 4)
        XCTAssertEqual(frames.last?.serverTime, 4)
        XCTAssertTrue(failures.isEmpty)
    }

    func testChangedPpsAloneReconfigures() {
        feed(H264Fixture.keyframe(time: 1, ppsTag: 0x22))
        feed(H264Fixture.keyframe(time: 2, ppsTag: 0x23))
        XCTAssertEqual(fake.configureCalls.count, 2)
        XCTAssertEqual(fake.configureCalls.last?.pps, Data(H264Fixture.pps(0x23)))
    }

    func testJoiningMidGopStartsWithASingleConfigureAndNoFailures() {
        feed(H264Fixture.pFrame(time: 1))
        feed(H264Fixture.pFrame(time: 2))
        feed(H264Fixture.pFrame(time: 3))
        feed(H264Fixture.keyframe(time: 4))
        feed(H264Fixture.pFrame(time: 5))
        XCTAssertEqual(fake.configureCalls.count, 1)
        XCTAssertEqual(fake.decodeCalls.count, 2)
        XCTAssertEqual(frames.count, 2)
        XCTAssertTrue(failures.isEmpty)
    }

    // MARK: - Fallos

    func testDecodeFailureOnAPFrameReportsOnceIgnoresTheRestAndResumesOnKeyframe() {
        fake.decodeFailures = [3: .decodeFailed(-12909)]
        feed(H264Fixture.keyframe(time: 1))               // decode 1
        feed(H264Fixture.pFrame(time: 2))                 // decode 2
        feed(H264Fixture.pFrame(time: 3))                 // decode 3: falla
        XCTAssertEqual(failures, [ScreenVideoFailure.decoder(-12909)])
        feed(H264Fixture.pFrame(time: 4))
        feed(H264Fixture.pFrame(time: 5))
        XCTAssertEqual(failures, [ScreenVideoFailure.decoder(-12909)], "sin más avisos")
        XCTAssertEqual(fake.decodeCalls.count, 3, "los P siguientes ni se intentan")

        feed(H264Fixture.keyframe(time: 6))
        XCTAssertEqual(fake.decodeCalls.count, 4)
        XCTAssertEqual(frames.last?.serverTime, 6)
        XCTAssertEqual(fake.configureCalls.count, 1, "el mismo SPS no reconfigura")
        XCTAssertEqual(failures.count, 1)

        feed(H264Fixture.pFrame(time: 7))
        XCTAssertEqual(frames.last?.serverTime, 7, "tras el keyframe los P vuelven a decodificarse")
    }

    func testConfigureFailureReportsDecoderStatusAndDecodesNothing() {
        fake.configureError = VideoDecodeError.sessionFailed(-12910)
        feed(H264Fixture.keyframe(time: 1))
        XCTAssertEqual(failures, [ScreenVideoFailure.decoder(-12910)])
        XCTAssertTrue(fake.decodeCalls.isEmpty)
        XCTAssertTrue(frames.isEmpty)
        XCTAssertEqual(fake.configureCalls.count, 1)

        feed(H264Fixture.pFrame(time: 2))
        XCTAssertTrue(fake.decodeCalls.isEmpty)
        XCTAssertEqual(failures.count, 1)
    }

    func testAnotherKeyframeRetriesConfigureAfterAFailure() {
        fake.configureError = VideoDecodeError.sessionFailed(-12910)
        feed(H264Fixture.keyframe(time: 1))
        fake.configureError = nil
        feed(H264Fixture.keyframe(time: 2))
        XCTAssertEqual(fake.configureCalls.count, 2)
        XCTAssertEqual(fake.decodeCalls.count, 1)
        XCTAssertEqual(frames.count, 1)
        XCTAssertEqual(frames.first?.serverTime, 2)
        XCTAssertEqual(failures.count, 1)
    }

    func testConfigureFailureOfANewSpsMidStreamReportsOnceAndWaitsForKeyframe() {
        feed(H264Fixture.keyframe(time: 1, spsTag: 0x11))
        fake.configureError = VideoDecodeError.badParameters(-12712)
        feed(H264Fixture.keyframe(time: 2, spsTag: 0x12))
        XCTAssertEqual(failures, [ScreenVideoFailure.decoder(-12712)])
        feed(H264Fixture.pFrame(time: 3))
        XCTAssertEqual(fake.decodeCalls.count, 1)
        XCTAssertEqual(failures.count, 1)
    }

    func testNonVideoDecodeErrorsReportMinusOne() {
        struct Other: Error {}
        fake.configureError = Other()
        feed(H264Fixture.keyframe(time: 1))
        XCTAssertEqual(failures, [ScreenVideoFailure.decoder(-1)])
    }

    func testKeyframeThatFailsToDecodeWhileWaitingAlsoReports() {
        fake.decodeFailures = [1: .decodeFailed(-12909)]
        feed(H264Fixture.keyframe(time: 1))               // en espera, y falla al decodificar
        XCTAssertEqual(failures, [ScreenVideoFailure.decoder(-12909)])
        XCTAssertTrue(frames.isEmpty)
        feed(H264Fixture.pFrame(time: 2))
        XCTAssertEqual(failures.count, 1, "el P en espera no avisa")
        feed(H264Fixture.keyframe(time: 3))
        XCTAssertEqual(frames.count, 1)
        XCTAssertEqual(frames.first?.serverTime, 3)
    }

    func testTwoConsecutiveFailingKeyframesReportTwice() {
        fake.decodeFailures = [1: .decodeFailed(-1), 2: .decodeFailed(-2)]
        feed(H264Fixture.keyframe(time: 1))
        feed(H264Fixture.keyframe(time: 2))
        XCTAssertEqual(failures, [ScreenVideoFailure.decoder(-1), ScreenVideoFailure.decoder(-2)])
    }

    func testInvalidPayloadWhileRunningReportsBadDataOnce() {
        feed(H264Fixture.keyframe(time: 1))
        feed(H264Fixture.noPicture(time: 2))
        XCTAssertEqual(failures, [ScreenVideoFailure.badData])
        feed(H264Fixture.noPicture(time: 3))
        feed(Data([1, 2, 3]))
        XCTAssertEqual(failures, [ScreenVideoFailure.badData], "ya está en espera de keyframe")
        feed(H264Fixture.pFrame(time: 4))
        XCTAssertEqual(fake.decodeCalls.count, 1)
        feed(H264Fixture.keyframe(time: 5))
        XCTAssertEqual(frames.last?.serverTime, 5)
    }

    func testInvalidPayloadWhileWaitingForKeyframeIsSilent() {
        feed(H264Fixture.noPicture(time: 1))
        feed(Data())
        feed(Data([1, 0, 0, 0, 1]))
        XCTAssertTrue(failures.isEmpty)
        XCTAssertTrue(fake.configureCalls.isEmpty)
    }

    // MARK: - Desborde

    func testOverflowReportsTooSlowOnceDecodesNothingQueuedAndThenWaitsForKeyframe() {
        feed(H264Fixture.keyframe(time: 1))
        XCTAssertEqual(fake.decodeCalls.count, 1)

        queue.suspend()
        for i in 0..<(ScreenVideoPipeline.maxQueued + 5) {
            pipeline.submit(H264Fixture.pFrame(time: UInt32(100 + i)))
        }
        queue.resume()
        flush()

        XCTAssertEqual(failures, [ScreenVideoFailure.tooSlow], "exactamente un aviso")
        XCTAssertEqual(fake.decodeCalls.count, 1, "lo encolado no se decodifica")

        feed(H264Fixture.pFrame(time: 200))
        XCTAssertEqual(fake.decodeCalls.count, 1, "después del desborde se exige keyframe")
        XCTAssertEqual(failures.count, 1)

        feed(H264Fixture.keyframe(time: 201))
        XCTAssertEqual(fake.decodeCalls.count, 2)
        XCTAssertEqual(frames.last?.serverTime, 201)
        XCTAssertEqual(fake.configureCalls.count, 1)
    }

    func testExactlyMaxQueuedDoesNotOverflow() {
        feed(H264Fixture.keyframe(time: 1))
        queue.suspend()
        for i in 0..<ScreenVideoPipeline.maxQueued {
            pipeline.submit(H264Fixture.pFrame(time: UInt32(100 + i)))
        }
        queue.resume()
        flush()
        XCTAssertTrue(failures.isEmpty)
        XCTAssertEqual(fake.decodeCalls.count, 1 + ScreenVideoPipeline.maxQueued)
    }

    func testOverflowIsNotReportedAgainByTheLeftoversAfterReset() {
        // Un desborde pendiente cuyo reset llega antes de entregarse no avisa nada.
        feed(H264Fixture.keyframe(time: 1))
        queue.suspend()
        for i in 0..<(ScreenVideoPipeline.maxQueued + 2) {
            pipeline.submit(H264Fixture.pFrame(time: UInt32(100 + i)))
        }
        pipeline.reset()
        queue.resume()
        flush()
        XCTAssertTrue(failures.isEmpty)
        XCTAssertEqual(fake.decodeCalls.count, 1)
    }

    // MARK: - reset()

    func testResetInvalidatesTheDecoder() {
        feed(H264Fixture.keyframe(time: 1))
        XCTAssertEqual(fake.invalidateCount, 0)
        pipeline.reset()
        queue.sync {}
        XCTAssertEqual(fake.invalidateCount, 1)
    }

    func testResetDropsAFrameAlreadyDecodedButNotYetDelivered() {
        pipeline.submit(H264Fixture.keyframe(time: 1))
        queue.sync {}
        XCTAssertEqual(pendingDeliveries, 1)
        pipeline.reset()
        flush()
        XCTAssertTrue(frames.isEmpty)
        XCTAssertTrue(failures.isEmpty)
    }

    func testResetDropsAFailureAlreadyDetectedButNotYetDelivered() {
        fake.configureError = VideoDecodeError.sessionFailed(-12910)
        pipeline.submit(H264Fixture.keyframe(time: 1))
        queue.sync {}
        pipeline.reset()
        flush()
        XCTAssertTrue(failures.isEmpty)
        XCTAssertTrue(frames.isEmpty)
    }

    func testResetDropsPayloadsQueuedBeforeIt() {
        queue.suspend()
        pipeline.submit(H264Fixture.keyframe(time: 1))
        pipeline.submit(H264Fixture.pFrame(time: 2))
        pipeline.reset()
        queue.resume()
        flush()
        XCTAssertTrue(fake.configureCalls.isEmpty, "lo encolado antes del reset no se decodifica")
        XCTAssertTrue(fake.decodeCalls.isEmpty)
        XCTAssertTrue(frames.isEmpty)
        XCTAssertTrue(failures.isEmpty)
        XCTAssertEqual(fake.invalidateCount, 1)
    }

    func testPayloadsSubmittedAfterResetAreProcessed() {
        queue.suspend()
        pipeline.submit(H264Fixture.pFrame(time: 1))
        pipeline.reset()
        pipeline.submit(H264Fixture.keyframe(time: 2))
        queue.resume()
        flush()
        XCTAssertEqual(frames.count, 1)
        XCTAssertEqual(frames.first?.serverTime, 2)
        XCTAssertEqual(fake.configureCalls.count, 1)
    }

    func testResetThenKeyframeReconfiguresEvenWithTheSameSps() {
        feed(H264Fixture.keyframe(time: 1))
        XCTAssertEqual(fake.configureCalls.count, 1)
        pipeline.reset()
        queue.sync {}

        feed(H264Fixture.pFrame(time: 2))
        XCTAssertEqual(fake.decodeCalls.count, 1, "tras el reset un P no se decodifica")
        XCTAssertTrue(failures.isEmpty)

        feed(H264Fixture.keyframe(time: 3))
        XCTAssertEqual(fake.configureCalls.count, 2)
        XCTAssertEqual(fake.decodeCalls.count, 2)
        XCTAssertEqual(frames.last?.serverTime, 3)
    }

    func testPayloadsAfterAResetWithAFullQueueOnceDrainedDoNotOverflow() {
        // Si el contador de encolados no bajara al descartar lo obsoleto, el
        // primer payload siguiente dispararía un desborde falso.
        queue.suspend()
        for i in 0..<ScreenVideoPipeline.maxQueued {
            pipeline.submit(H264Fixture.pFrame(time: UInt32(i)))
        }
        pipeline.reset()
        queue.resume()
        flush()
        feed(H264Fixture.keyframe(time: 500))
        XCTAssertTrue(failures.isEmpty)
        XCTAssertEqual(frames.last?.serverTime, 500)
    }

    func testResetOnAFreshPipelineIsHarmless() {
        pipeline.reset()
        pipeline.reset()
        flush()
        feed(H264Fixture.keyframe(time: 1))
        XCTAssertEqual(frames.count, 1)
        XCTAssertTrue(failures.isEmpty)
    }

    // MARK: - Una sola casilla hacia la pantalla
    // (testTwoDecodedFramesBeforeDeliveryShowOnlyTheLast vive en
    // ScreenVideoPipelineLatestTests: describe solo `.latest` y no se hereda.)

    func testANewDeliveryIsScheduledAfterTheSlotWasTaken() {
        pipeline.submit(H264Fixture.keyframe(time: 1))
        queue.sync {}
        flush()
        pipeline.submit(H264Fixture.pFrame(time: 2))
        queue.sync {}
        XCTAssertEqual(pendingDeliveries, 1)
        flush()
        XCTAssertEqual(frames.map { $0.serverTime }, [1, 2])
    }
}

/// Lo que es propio de la entrega `.latest` (una sola casilla). Clase `final`
/// aparte para que ScreenVideoPipelineInOrderTests no la herede: en `.inOrder`
/// se entregan todos los cuadros a propósito (B3b).
final class ScreenVideoPipelineLatestTests: XCTestCase {

    private var queue: DispatchQueue!
    private var fake: FakeH264Decoder!
    private var pipeline: ScreenVideoPipeline!
    private var deliveries: [() -> Void] = []
    private let deliveriesLock = NSLock()
    private var frames: [ScreenVideoFrame] = []

    override func setUp() {
        super.setUp()
        queue = DispatchQueue(label: "test.screen-video.latest")
        fake = FakeH264Decoder()
        deliveries = []
        frames = []
        pipeline = ScreenVideoPipeline(decoder: fake, queue: queue, deliver: { [weak self] block in
            guard let self = self else { return }
            self.deliveriesLock.lock()
            self.deliveries.append(block)
            self.deliveriesLock.unlock()
        }, delivery: .latest)
        pipeline.onFrame = { [weak self] frame in self?.frames.append(frame) }
    }

    override func tearDown() {
        pipeline = nil
        fake = nil
        queue = nil
        super.tearDown()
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

    func testTwoDecodedFramesBeforeDeliveryShowOnlyTheLast() {
        pipeline.submit(H264Fixture.keyframe(time: 1))
        pipeline.submit(H264Fixture.pFrame(time: 2))
        queue.sync {}
        XCTAssertEqual(fake.decodeCalls.count, 2)
        XCTAssertEqual(pendingDeliveries, 1, "una sola entrega programada")
        XCTAssertTrue(frames.isEmpty)
        flush()
        XCTAssertEqual(frames.count, 1)
        XCTAssertEqual(frames.first?.serverTime, 2)
    }
}

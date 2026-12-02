import XCTest
import UIKit
@testable import MiniDeck

/// Un JPEG real de color liso, a escala 1 (un punto = un píxel).
func screenTestJPEG(width: Int, height: Int) -> Data {
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format)
    let image = renderer.image { context in
        context.cgContext.setFillColor(UIColor.orange.cgColor)
        context.cgContext.fill(CGRect(x: 0, y: 0, width: width, height: height))
    }
    return image.jpegData(compressionQuality: 0.8)!
}

/// Caja con lo que llega a `onImage` / `deliver` desde otra cola.
final class ScreenDecoderBox {
    private let lock = NSLock()
    private var widths: [Int] = []
    private var mainFlags: [Bool] = []
    private var blocks: [() -> Void] = []

    func recordImage(_ image: UIImage) {
        lock.lock()
        widths.append(image.cgImage?.width ?? -1)
        mainFlags.append(Thread.isMainThread)
        lock.unlock()
    }

    func recordBlock(_ block: @escaping () -> Void) {
        lock.lock()
        blocks.append(block)
        lock.unlock()
    }

    var receivedWidths: [Int] {
        lock.lock()
        defer { lock.unlock() }
        return widths
    }

    var receivedOnMain: [Bool] {
        lock.lock()
        defer { lock.unlock() }
        return mainFlags
    }

    var storedBlocks: [() -> Void] {
        lock.lock()
        defer { lock.unlock() }
        return blocks
    }
}

final class ScreenDecoderTests: XCTestCase {

    private func makeDecoder(queue: DispatchQueue, box: ScreenDecoderBox) -> ScreenDecoder {
        let decoder = ScreenDecoder(queue: queue, deliver: { block in block() })
        decoder.onImage = { image in box.recordImage(image) }
        return decoder
    }

    // MARK: - decode

    func testDecodeRealJpegKeepsSize() {
        let jpeg = screenTestJPEG(width: 320, height: 180)
        let image = ScreenDecoder.decode(jpeg)
        XCTAssertNotNil(image)
        XCTAssertEqual(image?.cgImage?.width, 320)
        XCTAssertEqual(image?.cgImage?.height, 180)
    }

    func testDecodeGarbageAndEmptyReturnNil() {
        XCTAssertNil(ScreenDecoder.decode(Data([1, 2, 3])))
        XCTAssertNil(ScreenDecoder.decode(Data()))
    }

    func testDecodeTruncatedJpegDoesNotCrash() {
        let jpeg = screenTestJPEG(width: 320, height: 180)
        let half = jpeg.subdata(in: 0..<(jpeg.count / 2))
        // Puede dar nil o una imagen parcial; solo no debe caerse.
        let result = ScreenDecoder.decode(half)
        _ = result
    }

    func testDecodeRejectsAbsurdWidth() {
        let jpeg = screenTestJPEG(width: 2100, height: 8)
        XCTAssertGreaterThan(2100, ScreenDecoder.maxSide)
        XCTAssertNil(ScreenDecoder.decode(jpeg))
    }

    // MARK: - submit / reset

    func testSubmitAlwaysDeliversTheLatest() {
        let queue = DispatchQueue(label: "test.screen.decode.latest")
        let box = ScreenDecoderBox()
        let decoder = makeDecoder(queue: queue, box: box)
        queue.suspend()
        for width in [10, 20, 30, 40, 50] {
            decoder.submit(screenTestJPEG(width: width, height: 10))
        }
        queue.resume()
        queue.sync {}
        XCTAssertEqual(box.receivedWidths, [50])
    }

    func testDecodingHappensOffTheMainThread() {
        let queue = DispatchQueue(label: "test.screen.decode.thread")
        let box = ScreenDecoderBox()
        let decoder = makeDecoder(queue: queue, box: box)
        decoder.submit(screenTestJPEG(width: 16, height: 16))
        queue.sync {}
        XCTAssertEqual(box.receivedOnMain, [false])
    }

    func testResetDiscardsPending() {
        let queue = DispatchQueue(label: "test.screen.decode.reset")
        let box = ScreenDecoderBox()
        let decoder = makeDecoder(queue: queue, box: box)
        queue.suspend()
        decoder.submit(screenTestJPEG(width: 16, height: 16))
        decoder.reset()
        queue.resume()
        queue.sync {}
        XCTAssertTrue(box.receivedWidths.isEmpty)
    }

    func testMainDeliveryDoesNotAccumulate() {
        let queue = DispatchQueue(label: "test.screen.decode.deliver")
        let box = ScreenDecoderBox()
        let decoder = ScreenDecoder(queue: queue, deliver: { block in box.recordBlock(block) })
        decoder.onImage = { image in box.recordImage(image) }

        decoder.submit(screenTestJPEG(width: 24, height: 10))
        queue.sync {}
        decoder.submit(screenTestJPEG(width: 36, height: 10))
        queue.sync {}

        let blocks = box.storedBlocks
        XCTAssertEqual(blocks.count, 1)
        XCTAssertTrue(box.receivedWidths.isEmpty, "nada se entrega hasta que corre el bloque")
        for block in blocks {
            block()
        }
        XCTAssertEqual(box.receivedWidths, [36])
    }

    // MARK: - FpsMeter

    func testFpsThirtyTicksInTwoSeconds() {
        var meter = FpsMeter()
        for i in 0..<30 {
            meter.tick(at: 0.05 + Double(i) * 0.06)
        }
        let value: Double = meter.value(at: 2.0)
        XCTAssertEqual(value, 15.0, accuracy: 0.0001)
    }

    func testFpsWithoutTicksIsZero() {
        var meter = FpsMeter()
        let value: Double = meter.value(at: 5.0)
        XCTAssertEqual(value, 0.0, accuracy: 0.0001)
    }

    func testFpsIgnoresTicksOlderThanWindow() {
        var meter = FpsMeter(window: 2)
        meter.tick(at: 1.0)
        meter.tick(at: 1.5)
        let old: Double = meter.value(at: 10.0)
        XCTAssertEqual(old, 0.0, accuracy: 0.0001)
        meter.tick(at: 9.5)
        let fresh: Double = meter.value(at: 10.0)
        XCTAssertEqual(fresh, 0.5, accuracy: 0.0001)
    }

    func testFpsResetClears() {
        var meter = FpsMeter()
        meter.tick(at: 1.0)
        meter.tick(at: 1.1)
        meter.reset()
        let value: Double = meter.value(at: 1.2)
        XCTAssertEqual(value, 0.0, accuracy: 0.0001)
    }
}

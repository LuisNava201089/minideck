import XCTest
@testable import MiniDeck

/// Escalera de respaldo del video: resync, bajar de tamaño, JPEG.
final class ScreenVideoLadderTests: XCTestCase {

    private let top = ScreenVideoLadder.Step.h264(width: 1440, height: 1080)
    private let middle = ScreenVideoLadder.Step.h264(width: 1280, height: 960)

    func testStartsAtTheTopStep() {
        let ladder = ScreenVideoLadder()
        XCTAssertEqual(ladder.current, top)
        XCTAssertEqual(ladder.index, 0)
        XCTAssertFalse(ladder.isAtBottom)
        XCTAssertEqual(ScreenVideoLadder.steps, [top, middle, ScreenVideoLadder.Step.jpeg])
    }

    func testFirstFailureIsAResyncAndStaysInTheSameStep() {
        var ladder = ScreenVideoLadder()
        XCTAssertEqual(ladder.failed(), ScreenVideoLadder.Action.resync)
        XCTAssertEqual(ladder.current, top)
    }

    func testSecondFailureDropsToTheSmallerH264() {
        var ladder = ScreenVideoLadder()
        _ = ladder.failed()
        XCTAssertEqual(ladder.failed(), ScreenVideoLadder.Action.restart(middle))
        XCTAssertEqual(ladder.current, middle)
        XCTAssertFalse(ladder.isAtBottom)
    }

    func testThenResyncAndThenJpeg() {
        var ladder = ScreenVideoLadder()
        _ = ladder.failed()
        _ = ladder.failed()
        XCTAssertEqual(ladder.failed(), ScreenVideoLadder.Action.resync)
        XCTAssertEqual(ladder.failed(), ScreenVideoLadder.Action.restart(ScreenVideoLadder.Step.jpeg))
        XCTAssertEqual(ladder.current, ScreenVideoLadder.Step.jpeg)
        XCTAssertTrue(ladder.isAtBottom)
    }

    func testStaysAtJpegAfterFurtherFailures() {
        var ladder = ScreenVideoLadder()
        for _ in 0..<4 { _ = ladder.failed() }
        XCTAssertTrue(ladder.isAtBottom)
        for _ in 0..<6 {
            _ = ladder.failed()
            XCTAssertEqual(ladder.current, ScreenVideoLadder.Step.jpeg)
            XCTAssertTrue(ladder.isAtBottom)
            XCTAssertEqual(ladder.index, ScreenVideoLadder.steps.count - 1)
        }
        // En el fondo sigue alternando resync y restart(jpeg).
        var actions: [ScreenVideoLadder.Action] = []
        for _ in 0..<4 { actions.append(ladder.failed()) }
        let jpeg = ScreenVideoLadder.Step.jpeg
        XCTAssertEqual(actions, [ScreenVideoLadder.Action.resync, .restart(jpeg), .resync, .restart(jpeg)])
    }

    func testSixtyHealthyFramesForgiveTheResync() {
        var ladder = ScreenVideoLadder()
        XCTAssertEqual(ladder.failed(), ScreenVideoLadder.Action.resync)
        for _ in 0..<ScreenVideoLadder.healthyFrames { ladder.frameDecoded() }
        XCTAssertEqual(ScreenVideoLadder.healthyFrames, 60)
        XCTAssertEqual(ladder.failed(), ScreenVideoLadder.Action.resync)
        XCTAssertEqual(ladder.current, top)
    }

    func testFiftyNineHealthyFramesDoNotForgiveTheResync() {
        var ladder = ScreenVideoLadder()
        _ = ladder.failed()
        for _ in 0..<(ScreenVideoLadder.healthyFrames - 1) { ladder.frameDecoded() }
        XCTAssertEqual(ladder.failed(), ScreenVideoLadder.Action.restart(middle))
    }

    func testAFailureRestartsTheHealthyCount() {
        var ladder = ScreenVideoLadder()
        _ = ladder.failed()
        for _ in 0..<30 { ladder.frameDecoded() }
        _ = ladder.failed()                       // restart: el conteo se anula
        _ = ladder.failed()                       // resync del escalón nuevo
        for _ in 0..<30 { ladder.frameDecoded() } // solo 30 desde el último fallo
        XCTAssertEqual(ladder.failed(), ScreenVideoLadder.Action.restart(ScreenVideoLadder.Step.jpeg))
    }

    func testFrameDecodedWithoutAResyncChangesNothing() {
        var ladder = ScreenVideoLadder()
        let fresh = ladder
        for _ in 0..<200 { ladder.frameDecoded() }
        XCTAssertEqual(ladder, fresh)
        XCTAssertEqual(ladder.failed(), ScreenVideoLadder.Action.resync)
    }

    func testFramesBeforeAFailureDoNotCountTowardsForgiveness() {
        var ladder = ScreenVideoLadder()
        for _ in 0..<100 { ladder.frameDecoded() }
        _ = ladder.failed()
        for _ in 0..<10 { ladder.frameDecoded() }
        XCTAssertEqual(ladder.failed(), ScreenVideoLadder.Action.restart(middle))
    }

    func testForgivenessCanHappenMoreThanOnce() {
        var ladder = ScreenVideoLadder()
        for _ in 0..<3 {
            XCTAssertEqual(ladder.failed(), ScreenVideoLadder.Action.resync)
            for _ in 0..<ScreenVideoLadder.healthyFrames { ladder.frameDecoded() }
        }
        XCTAssertEqual(ladder.current, top)
    }
}

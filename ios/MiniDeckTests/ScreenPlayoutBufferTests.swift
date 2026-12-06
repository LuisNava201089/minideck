import XCTest
@testable import MiniDeck

/// El colchón de reproducción (B3b, punto 1), sin sesión: entra un cuadro con
/// la hora del servidor y la de llegada, sale a lo más uno por tick.
final class ScreenPlayoutBufferTests: XCTestCase {

    private let tick = 1.0 / 60
    private let eps = 1e-6

    private func makeBuffer(target: TimeInterval = 0.060) -> ScreenPlayoutBuffer<Int> {
        return ScreenPlayoutBuffer<Int>(config: ScreenPlayoutConfig(targetDelay: target))
    }

    private struct Arrival {
        let tick: Int
        let frame: Int
        let ms: UInt32
    }

    /// Recorre la grilla de ticks (60 Hz): en cada tick entra lo que llega y
    /// sale a lo más un cuadro. Devuelve (cuadro, tick en que salió).
    private func run(_ buffer: inout ScreenPlayoutBuffer<Int>, _ arrivals: [Arrival], ticks: Int) -> [(frame: Int, tick: Int)] {
        var out: [(frame: Int, tick: Int)] = []
        for index in 0...ticks {
            let now = Double(index) * tick
            for arrival in arrivals where arrival.tick == index {
                buffer.push(arrival.frame, serverTime: arrival.ms, at: now)
            }
            if let released = buffer.pop(at: now) {
                out.append((released.item, index))
            }
        }
        return out
    }

    // MARK: - Retraso objetivo

    func testFirstFrameWaitsTheTargetDelay() {
        var buffer = makeBuffer()
        buffer.push(1, serverTime: 1000, at: 5)
        XCTAssertNil(buffer.pop(at: 5.059), "antes de los 60 ms no sale")
        let released = buffer.pop(at: 5.060 + eps)
        XCTAssertEqual(released?.item, 1)
        XCTAssertEqual(released?.waited ?? -1, 0.060, accuracy: 0.001, "retraso real: llegada → salida")
        XCTAssertEqual(buffer.count, 0)
    }

    func testZeroTargetReleasesOnTheSameInstant() {
        var buffer = makeBuffer(target: 0)
        buffer.push(1, serverTime: 1, at: 3)
        XCTAssertEqual(buffer.pop(at: 3)?.item, 1)
        buffer.push(2, serverTime: 2, at: 3)
        XCTAssertEqual(buffer.pop(at: 3)?.item, 2, "con la hora del servidor avanzando y el reloj quieto, sale igual")
    }

    // MARK: - Ritmo parejo

    func testBurstyArrivalsLeaveEvenly() {
        // A 30 fps, pero llegan de a dos: el par (2j, 2j+1) llega junto, cuando debía llegar 2j+1.
        var arrivals: [Arrival] = []
        for k in 0..<30 {
            let pairLast = k % 2 == 0 ? k + 1 : k
            arrivals.append(Arrival(tick: 2 * pairLast, frame: k, ms: playoutMs(k)))
        }
        var buffer = makeBuffer()
        let out = run(&buffer, arrivals, ticks: 80)
        XCTAssertEqual(out.map { $0.frame }, Array(0..<30), "salen todos, en orden y una vez")
        for i in stride(from: 1, to: out.count, by: 1) {
            let gap = out[i].tick - out[i - 1].tick
            XCTAssertTrue((1...3).contains(gap), "salida pareja (2 ticks ± 1); cuadro \(out[i].frame): \(gap)")
        }
        let twoTickGaps = stride(from: 1, to: out.count, by: 1).filter { out[$0].tick - out[$0 - 1].tick == 2 }.count
        XCTAssertGreaterThanOrEqual(twoTickGaps, 25, "casi todos a 33 ms, no 0 y 66 como al llegar")
    }

    func testLateFramesLeaveOnePerTickInOrder() {
        var buffer = makeBuffer()
        buffer.push(0, serverTime: playoutMs(0), at: 0)
        XCTAssertEqual(buffer.pop(at: 0.060 + eps)?.item, 0)
        for k in 1...5 {
            buffer.push(k, serverTime: playoutMs(k), at: 0.4)
        }
        var out: [Int] = []
        for i in 0..<8 {
            if let released = buffer.pop(at: 0.4 + Double(i) * tick) {
                out.append(released.item)
            }
        }
        XCTAssertEqual(out, [1, 2, 3, 4, 5], "atrasados: uno por tick, sin saltarse ninguno")
    }

    // MARK: - Vacío y recorte

    func testAnEmptyBufferGivesNothingAndCountsOneUnderrunPerGap() {
        var buffer = makeBuffer()
        var arrivals: [Arrival] = []
        for k in 0..<6 { arrivals.append(Arrival(tick: 2 * k, frame: k, ms: playoutMs(k))) }
        // 300 ms sin nada (18 ticks), y siguen.
        for k in 6..<12 { arrivals.append(Arrival(tick: 2 * k + 18, frame: k, ms: playoutMs(k))) }
        // Otro corte igual.
        for k in 12..<16 { arrivals.append(Arrival(tick: 2 * k + 36, frame: k, ms: playoutMs(k))) }
        // Hasta el último cuadro: después vendría otro vacío.
        let out = run(&buffer, arrivals, ticks: 66)
        XCTAssertEqual(out.map { $0.frame }, Array(0..<16))
        XCTAssertEqual(buffer.underruns, 2, "un vacío por cada corte, no uno por tick")
    }

    func testTooMuchBufferedTrimsTheOldestBackToTheTarget() {
        var buffer = makeBuffer()
        // A 15 fps (67 ms entre cuadros), todos juntos.
        buffer.push(0, serverTime: playoutMs(0), at: 0)
        for k in 1...5 {
            buffer.push(k, serverTime: playoutMs(2 * k), at: 0)
        }
        // Con el 4 ya son 267 ms (> 250): se recorta hasta quedar dentro de 60 ms
        // (queda solo el 4); el 5 entra después sin recortar.
        XCTAssertEqual(buffer.count, 2, "quedan los dos más nuevos")
        XCTAssertEqual(buffer.trimmed, 4)
        XCTAssertEqual(buffer.pop(at: 10)?.item, 4)
        XCTAssertEqual(buffer.pop(at: 10)?.item, 5)
        XCTAssertNil(buffer.pop(at: 10))
    }

    func testMoreThanEightFramesAreTrimmedEvenIfTheySpanLittleTime() {
        var buffer = makeBuffer()
        for k in 0..<9 {
            buffer.push(k, serverTime: 1000, at: 0)
        }
        XCTAssertLessThanOrEqual(buffer.count, 8)
        XCTAssertGreaterThanOrEqual(buffer.trimmed, 1)
        XCTAssertEqual(buffer.newest, 8)
    }

    func testTrimKeepingTheLastLeavesOnlyTheNewest() {
        var buffer = makeBuffer()
        for k in 0..<4 { buffer.push(k, serverTime: playoutMs(k), at: 0) }
        XCTAssertEqual(buffer.trim(keepingLast: 1), 3)
        XCTAssertEqual(buffer.count, 1)
        XCTAssertEqual(buffer.newest, 3)
    }

    // MARK: - Reloj del servidor

    func testServerClockWrapAroundKeepsTheSpacing() {
        var buffer = makeBuffer()
        let before: UInt32 = 4_294_967_290
        buffer.push(1, serverTime: before, at: 0)
        buffer.push(2, serverTime: before &+ 33, at: 0)
        XCTAssertEqual(buffer.pop(at: 0.027 + eps)?.item, 1)
        XCTAssertNil(buffer.pop(at: 0.050), "el segundo va 33 ms después, no 49 días")
        XCTAssertEqual(buffer.pop(at: 0.060 + eps)?.item, 2)
    }

    func testAServerClockJumpStartsANewTimeline() {
        var buffer = makeBuffer()
        buffer.push(1, serverTime: 5000, at: 0)
        XCTAssertEqual(buffer.pop(at: 0.060 + eps)?.item, 1)
        buffer.push(2, serverTime: 500, at: 0.1)
        XCTAssertNil(buffer.pop(at: 0.15))
        XCTAssertEqual(buffer.pop(at: 0.17)?.item, 2, "un salto atrás no deja el cuadro esperando para siempre")
    }

    func testTheAnchorForgetsAnOldFastPathAfterItsWindow() {
        // 2 s a 0 ms de retraso de red, y después la ruta queda 200 ms más lenta.
        var buffer = makeBuffer()
        var arrivals: [Arrival] = []
        for k in 0..<60 { arrivals.append(Arrival(tick: 2 * k, frame: k, ms: playoutMs(k))) }
        for k in 60..<540 { arrivals.append(Arrival(tick: 2 * k + 12, frame: k, ms: playoutMs(k))) }
        var waited: [TimeInterval] = []
        for index in 0...1100 {
            let now = Double(index) * tick
            for arrival in arrivals where arrival.tick == index {
                buffer.push(arrival.frame, serverTime: arrival.ms, at: now)
            }
            if let released = buffer.pop(at: now) { waited.append(released.waited) }
        }
        XCTAssertEqual(waited.count, 540)
        let tail = waited.suffix(30)
        XCTAssertTrue(tail.allSatisfy { abs($0 - 0.060) <= tick + 0.002 },
                      "pasada la ventana de 10 s vuelve al retraso objetivo: \(Array(tail))")
    }

    func testResetForgetsFramesAndTheAnchor() {
        var buffer = makeBuffer()
        buffer.push(1, serverTime: 100, at: 0)
        buffer.reset()
        XCTAssertEqual(buffer.count, 0)
        XCTAssertNil(buffer.pop(at: 1))
        buffer.push(2, serverTime: 100_000, at: 5)
        XCTAssertNil(buffer.pop(at: 5.05))
        XCTAssertEqual(buffer.pop(at: 5.06 + eps)?.item, 2, "sin el ancla vieja")
    }
}

/// Percentiles sobre una ventana de tiempo (variación de llegada y retraso real).
final class WindowedSamplesTests: XCTestCase {

    func testPercentilesByNearestRank() {
        var samples = WindowedSamples(window: 30)
        for value in (1...100).reversed() {
            samples.add(Double(value), at: 10)
        }
        let result = samples.percentiles(at: 10)
        XCTAssertEqual(result?.p50, 50)
        XCTAssertEqual(result?.p95, 95)
    }

    func testOldSamplesLeaveTheWindow() {
        var samples = WindowedSamples(window: 30)
        samples.add(500, at: 0)
        samples.add(10, at: 20)
        XCTAssertEqual(samples.percentiles(at: 29)?.p95, 500)
        XCTAssertEqual(samples.percentiles(at: 31)?.p95, 10, "lo de hace más de 30 s ya no cuenta")
        XCTAssertNil(samples.percentiles(at: 60))
    }
}

/// Bajar de escalón por carga (B3b, punto 3): cola alta sostenida → bajar;
/// período tranquilo → subir; histéresis para no oscilar.
final class ScreenLoadGovernorTests: XCTestCase {

    private func sample(_ governor: inout ScreenLoadGovernor, _ depth: Int, at time: TimeInterval,
                        down: Bool = true, up: Bool = true) -> ScreenLoadGovernor.Decision {
        return governor.sample(depth: depth, at: time, canGoDown: down, canGoUp: up)
    }

    func testThresholdsAreTheApprovedOnes() {
        XCTAssertEqual(ScreenLoadGovernor.highDepth, 12)
        XCTAssertEqual(ScreenLoadGovernor.sustain, 1.5)
        XCTAssertEqual(ScreenLoadGovernor.stablePeriod, 60)
        XCTAssertEqual(ScreenLoadGovernor.relapseWindow, 600)
        XCTAssertEqual(ScreenLoadGovernor.maxStablePeriod, 600)
        XCTAssertLessThan(ScreenLoadGovernor.highDepth, ScreenVideoPipeline.maxQueued, "baja antes del desborde")
        XCTAssertLessThan(ScreenLoadGovernor.lowDepth, ScreenLoadGovernor.highDepth)
    }

    func testSustainedHighQueueStepsDownAfterOneAndAHalfSeconds() {
        var governor = ScreenLoadGovernor()
        XCTAssertEqual(sample(&governor, 12, at: 0), .stay)
        XCTAssertEqual(sample(&governor, 15, at: 1.4), .stay)
        XCTAssertEqual(sample(&governor, 13, at: 1.5), .down)
        XCTAssertEqual(sample(&governor, 13, at: 1.6), .stay, "vuelve a contar desde cero")
    }

    func testAShortSpikeDoesNotStepDown() {
        var governor = ScreenLoadGovernor()
        XCTAssertEqual(sample(&governor, 20, at: 0), .stay)
        XCTAssertEqual(sample(&governor, 3, at: 1.0), .stay)
        XCTAssertEqual(sample(&governor, 12, at: 1.2), .stay)
        XCTAssertEqual(sample(&governor, 12, at: 2.6), .stay)
        XCTAssertEqual(sample(&governor, 12, at: 2.7), .down)
    }

    func testElevenIsNotHigh() {
        var governor = ScreenLoadGovernor()
        for i in 0...20 {
            XCTAssertEqual(sample(&governor, 11, at: Double(i)), .stay)
        }
    }

    func testWithoutAStepBelowItStays() {
        var governor = ScreenLoadGovernor()
        XCTAssertEqual(sample(&governor, 25, at: 0, down: false), .stay)
        XCTAssertEqual(sample(&governor, 25, at: 5, down: false), .stay)
    }

    func testSixtyCalmSecondsStepBackUp() {
        var governor = ScreenLoadGovernor()
        _ = sample(&governor, 12, at: 0)
        XCTAssertEqual(sample(&governor, 12, at: 1.5), .down)
        XCTAssertEqual(sample(&governor, 2, at: 2), .stay)
        XCTAssertEqual(sample(&governor, 2, at: 61.9), .stay)
        XCTAssertEqual(sample(&governor, 2, at: 62), .up)
        XCTAssertEqual(sample(&governor, 2, at: 200, up: false), .stay)
    }

    func testAMiddleQueueOrADisturbanceRestartsTheCalm() {
        var governor = ScreenLoadGovernor()
        XCTAssertEqual(sample(&governor, 2, at: 0), .stay)
        XCTAssertEqual(sample(&governor, 6, at: 30), .stay)
        XCTAssertEqual(sample(&governor, 2, at: 31), .stay)
        XCTAssertEqual(sample(&governor, 2, at: 90.9), .stay, "la calma volvió a empezar a los 31 s")
        governor.disturbed()
        XCTAssertEqual(sample(&governor, 2, at: 91), .stay, "un fallo o desborde también la reinicia")
        XCTAssertEqual(sample(&governor, 2, at: 150.9), .stay)
        XCTAssertEqual(sample(&governor, 2, at: 151), .up)
    }

    func testAQuickRelapseDoublesTheWaitUpToTenMinutes() {
        var governor = ScreenLoadGovernor()
        var now: TimeInterval = 0
        var waits: [TimeInterval] = []
        for _ in 0..<6 {
            _ = sample(&governor, 12, at: now)
            XCTAssertEqual(sample(&governor, 12, at: now + 1.5), .down)
            waits.append(governor.stableNeeded)
            now += 2
            _ = sample(&governor, 1, at: now)
            now += governor.stableNeeded
            XCTAssertEqual(sample(&governor, 1, at: now), .up)
            now += 10   // vuelve a cargarse antes de 2 min
        }
        XCTAssertEqual(waits, [60, 120, 240, 480, 600, 600])
    }

    func testARelapseAfterTenMinutesKeepsTheWait() {
        var governor = ScreenLoadGovernor()
        _ = sample(&governor, 12, at: 0)
        _ = sample(&governor, 12, at: 1.5)
        _ = sample(&governor, 1, at: 2)
        XCTAssertEqual(sample(&governor, 1, at: 62), .up)
        _ = sample(&governor, 12, at: 662)
        XCTAssertEqual(sample(&governor, 12, at: 663.5), .down)
        XCTAssertEqual(governor.stableNeeded, 60)
    }

    // MARK: - Verificador 4: recaídas dentro de 10 min

    func testARelapseWithinTenMinutesOfTheRaiseDoublesTheWait() {
        var governor = ScreenLoadGovernor()
        _ = sample(&governor, 12, at: 0)
        XCTAssertEqual(sample(&governor, 12, at: 1.5), .down)
        _ = sample(&governor, 1, at: 2)
        XCTAssertEqual(sample(&governor, 1, at: 62), .up)
        // Vuelve a atascarse 9 min 57 s después de subir: es una recaída.
        _ = sample(&governor, 12, at: 659)
        XCTAssertEqual(sample(&governor, 12, at: 660.5), .down)
        XCTAssertEqual(governor.stableNeeded, 120, "una recaída dentro de 10 min duplica la espera")
    }

    func testTheWaitGoesBackToSixtyOnlyAfterTenStableMinutes() {
        var governor = ScreenLoadGovernor()
        var now: TimeInterval = 0
        var upAt: TimeInterval = 0
        for _ in 0..<3 {
            _ = sample(&governor, 12, at: now)
            XCTAssertEqual(sample(&governor, 12, at: now + 1.5), .down)
            now += 2
            _ = sample(&governor, 1, at: now)
            now += governor.stableNeeded
            XCTAssertEqual(sample(&governor, 1, at: now), .up)
            upAt = now
            now += 10
        }
        XCTAssertEqual(governor.stableNeeded, 240, "de partida, dos recaídas: 60 → 120 → 240")
        _ = sample(&governor, 1, at: upAt + 599, up: false)
        XCTAssertEqual(governor.stableNeeded, 240, "antes de 10 min estables la espera sigue")
        _ = sample(&governor, 1, at: upAt + 600, up: false)
        XCTAssertEqual(governor.stableNeeded, 60, "tras 10 min estables vuelve a 60 s")
        _ = sample(&governor, 12, at: upAt + 700)
        XCTAssertEqual(sample(&governor, 12, at: upAt + 701.5), .down)
        XCTAssertEqual(governor.stableNeeded, 60, "una bajada después de eso no es recaída")
    }

    /// Una carga justo al límite: arriba aguanta 150 s y se vuelve a atascar;
    /// abajo va holgada. Pasada la rampa (60, 120, 240, 480, 600) no alterna
    /// más de una vez cada 10 min.
    func testALoadAtTheLimitAlternatesAtMostOncePerTenMinutes() {
        var governor = ScreenLoadGovernor()
        var atTop = true
        var topSince: TimeInterval = 0
        var ups: [TimeInterval] = []
        var waits: [TimeInterval] = []
        var now: TimeInterval = 0
        while now < 3 * 3600 {
            let depth = atTop ? (now - topSince >= 150 ? 20 : 2) : 1
            switch sample(&governor, depth, at: now, down: atTop, up: !atTop) {
            case .down:
                atTop = false
                waits.append(governor.stableNeeded)
            case .up:
                atTop = true
                topSince = now
                ups.append(now)
            case .stay:
                break
            }
            now += 0.5
        }
        XCTAssertEqual(Array(waits.prefix(6)), [60, 120, 240, 480, 600, 600])
        XCTAssertGreaterThan(ups.count, 5)
        let gaps = zip(ups.dropFirst(), ups).map { $0 - $1 }
        for (index, gap) in gaps.enumerated().dropFirst(2) {
            XCTAssertGreaterThanOrEqual(gap, 600, "subida \(index + 1): \(gap) s desde la anterior")
        }
        XCTAssertEqual(gaps, gaps.sorted(), "la espera nunca se acorta mientras recae")
    }

    func testInterruptionClearsThePartialWindows() {
        var governor = ScreenLoadGovernor()
        _ = sample(&governor, 12, at: 0)
        governor.interrupted()
        XCTAssertEqual(sample(&governor, 12, at: 1.5), .stay)
        XCTAssertEqual(sample(&governor, 12, at: 3), .down)
    }

    // MARK: - Escalera

    private let top = ScreenVideoLadder.Step.h264(width: 1440, height: 1080)
    private let middle = ScreenVideoLadder.Step.h264(width: 1280, height: 960)

    func testLoadDownGoesOneStepAndNeverToJpeg() {
        var ladder = ScreenVideoLadder()
        XCTAssertTrue(ladder.canLoadDown)
        XCTAssertEqual(ladder.loadDown(), middle)
        XCTAssertEqual(ladder.current, middle)
        XCTAssertFalse(ladder.canLoadDown, "por carga nunca se baja a JPEG")
        XCTAssertNil(ladder.loadDown())
        XCTAssertEqual(ladder.current, middle)
    }

    func testLoadUpOnlyUndoesLoadDrops() {
        var ladder = ScreenVideoLadder()
        XCTAssertFalse(ladder.canLoadUp)
        XCTAssertNil(ladder.loadUp())
        _ = ladder.loadDown()
        XCTAssertTrue(ladder.canLoadUp)
        XCTAssertEqual(ladder.loadUp(), top)
        XCTAssertFalse(ladder.canLoadUp)
        XCTAssertNil(ladder.loadUp())
    }

    func testAFailureDropIsAFloorForLoadClimbing() {
        var ladder = ScreenVideoLadder()
        _ = ladder.loadDown()
        XCTAssertEqual(ladder.failed(), .resync, "un escalón por carga no gasta el resync")
        XCTAssertEqual(ladder.failed(), .restart(.jpeg))
        XCTAssertFalse(ladder.canLoadUp, "por carga no se sube por encima de un escalón bajado por fallo")
        XCTAssertNil(ladder.loadUp())
        XCTAssertEqual(ladder.current, .jpeg)
    }
}

import Foundation
import QuartzCore

// B3b: STUB para ver las pruebas en rojo. Se reemplaza en el commit siguiente.

protocol FrameTicker: AnyObject {
    var onTick: (() -> Void)? { get set }
    var isRunning: Bool { get }
    func start()
    func stop()
    func frameArrived()
}

final class DisplayLinkTicker: FrameTicker {
    var onTick: (() -> Void)?
    var isRunning: Bool { return false }
    func start() {}
    func stop() {}
    func frameArrived() {}
}

struct ScreenPlayoutConfig: Equatable {
    static let appTargetDelay: TimeInterval = 0
    var targetDelay: TimeInterval
    var maxBuffered: TimeInterval
    var maxFrames: Int
    var anchorWindow: TimeInterval

    init(targetDelay: TimeInterval, maxBuffered: TimeInterval = 0.250, maxFrames: Int = 8, anchorWindow: TimeInterval = 10) {
        self.targetDelay = targetDelay
        self.maxBuffered = maxBuffered
        self.maxFrames = maxFrames
        self.anchorWindow = anchorWindow
    }
}

struct WindowedSamples {
    let window: TimeInterval
    init(window: TimeInterval) { self.window = window }
    mutating func add(_ value: Double, at time: TimeInterval) {}
    mutating func percentiles(at now: TimeInterval) -> (p50: Double, p95: Double)? { return nil }
}

struct ScreenPlayoutBuffer<Item> {
    struct Released {
        let item: Item
        let waited: TimeInterval
    }

    let config: ScreenPlayoutConfig
    private(set) var underruns = 0
    private(set) var trimmed = 0
    var count: Int { return 0 }
    var newest: Item? { return nil }

    init(config: ScreenPlayoutConfig) { self.config = config }

    @discardableResult
    mutating func push(_ item: Item, serverTime: UInt32, at now: TimeInterval) -> Int { return 0 }
    mutating func pop(at now: TimeInterval) -> Released? { return nil }
    mutating func reset() {}
    @discardableResult
    mutating func trim(keepingLast keep: Int) -> Int { return 0 }
}

struct ScreenLoadGovernor: Equatable {
    static let highDepth = 0
    static let lowDepth = 0
    static let sustain: TimeInterval = 0
    static let stablePeriod: TimeInterval = 0
    static let relapseWindow: TimeInterval = 0
    static let maxStablePeriod: TimeInterval = 0

    enum Decision: Equatable {
        case stay
        case down
        case up
    }

    private(set) var stableNeeded: TimeInterval = 0

    mutating func sample(depth: Int, at now: TimeInterval, canGoDown: Bool, canGoUp: Bool) -> Decision { return .stay }
    mutating func disturbed() {}
    mutating func interrupted() {}
}

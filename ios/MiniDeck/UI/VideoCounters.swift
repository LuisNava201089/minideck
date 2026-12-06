import Foundation

/// ESQUELETO (sesión 4): contadores del Diagnóstico para cola, desbordes y reanudación.
final class VideoCounters {
    enum ResumeResult: Equatable {
        case firstFrame(ms: Int)
        case cancelled(reason: String?)
    }

    init(now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {}

    var maxQueued: Int { return 0 }
    var overflows: Int { return 0 }
    var lastResume: ResumeResult? { return nil }

    func noteQueued(_ depth: Int) {}
    func noteOverflow() {}
    func noteFrameDelivered() {}
    func noteForeground() {}
    func modeChanged(from old: ScreenSession.Mode, to new: ScreenSession.Mode) {}
    func noteCancelReason(_ reason: String?) {}
}

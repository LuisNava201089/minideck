import Foundation

protocol Cancellable: AnyObject {
    func cancel()
}

/// Reloj inyectable: en la app usa DispatchSourceTimer; en las pruebas, uno manual.
protocol Clock: AnyObject {
    /// Segundos de un reloj monótono (solo sirve para medir intervalos).
    var now: TimeInterval { get }

    /// Ejecuta `block` una vez tras `seconds`, en la cola de la conexión.
    func schedule(after seconds: TimeInterval, _ block: @escaping () -> Void) -> Cancellable
}

final class DispatchClock: Clock {
    private let queue: DispatchQueue

    init(queue: DispatchQueue) {
        self.queue = queue
    }

    var now: TimeInterval {
        return TimeInterval(DispatchTime.now().uptimeNanoseconds) / 1_000_000_000
    }

    func schedule(after seconds: TimeInterval, _ block: @escaping () -> Void) -> Cancellable {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + seconds)
        timer.setEventHandler(handler: block)
        timer.resume()
        return DispatchTimerToken(timer: timer)
    }
}

/// Dueño del timer: al cancelarlo o soltarlo, el timer muere (no quedan timers vivos).
final class DispatchTimerToken: Cancellable {
    private var timer: DispatchSourceTimer?

    init(timer: DispatchSourceTimer) {
        self.timer = timer
    }

    func cancel() {
        timer?.setEventHandler(handler: nil)
        timer?.cancel()
        timer = nil
    }

    deinit {
        cancel()
    }
}

import Foundation

/// Contadores del Diagnóstico para el video (plan, sección 7): cola máxima y
/// desbordes del pipeline, y cuánto tardó la última reanudación en mostrar su
/// primer cuadro. Solo suman o guardan el último valor: nada decide con ellos.
///
/// El pipeline escribe desde la cola de la conexión y la de decodificación, y el
/// Diagnóstico lee desde el hilo principal: todo pasa por `lock`.
final class VideoCounters {
    enum ResumeResult: Equatable {
        /// Milisegundos desde que la app volvió al frente (o, si no se supo,
        /// desde la reanudación) hasta el primer cuadro entregado.
        case firstFrame(ms: Int)
        /// La reanudación se canceló; el motivo es el mensaje de la sesión.
        case cancelled(reason: String?)
    }

    private let now: () -> TimeInterval
    private let lock = NSLock()

    // Con `lock` tomado:
    private var queuedMax = 0
    private var overflowCount = 0
    private var foregroundAt: TimeInterval?
    private var resumeStartedAt: TimeInterval?
    private var lastResumeResult: ResumeResult?

    init(now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        self.now = now
    }

    var maxQueued: Int {
        lock.lock()
        defer { lock.unlock() }
        return queuedMax
    }

    var overflows: Int {
        lock.lock()
        defer { lock.unlock() }
        return overflowCount
    }

    var lastResume: ResumeResult? {
        lock.lock()
        defer { lock.unlock() }
        return lastResumeResult
    }

    // MARK: - Pipeline (cualquier hilo)

    /// Frames esperando decodificación justo después de encolar uno.
    func noteQueued(_ depth: Int) {
        lock.lock()
        queuedMax = max(queuedMax, depth)
        lock.unlock()
    }

    func noteOverflow() {
        lock.lock()
        overflowCount += 1
        lock.unlock()
    }

    /// Un cuadro (video o JPEG) se entregó hacia la sesión.
    func noteFrameDelivered() {
        let time = now()
        lock.lock()
        if let start = resumeStartedAt {
            resumeStartedAt = nil
            lastResumeResult = .firstFrame(ms: Int(((time - start) * 1000).rounded()))
        }
        lock.unlock()
    }

    // B3b: STUB para ver las pruebas en rojo.
    var overwritten: Int { return 0 }
    func noteOverwritten() {}
    func noteArrival(at time: TimeInterval, serverTime: UInt32) {}
    var arrivalJitter: (p50: Double, p95: Double)? { return nil }

    // MARK: - Ciclo de vida (hilo principal)

    /// La app volvió al frente: desde aquí se mide la próxima reanudación.
    func noteForeground() {
        let time = now()
        lock.lock()
        foregroundAt = time
        lock.unlock()
    }

    /// Cambio de modo de la sesión (lo reenvía el contenedor).
    func modeChanged(from old: ScreenSession.Mode, to new: ScreenSession.Mode) {
        let time = now()
        lock.lock()
        defer { lock.unlock() }
        guard old != new else { return }
        if old == .suspended && new == .running {
            resumeStartedAt = foregroundAt ?? time
            foregroundAt = nil
        } else if old == .suspended && new == .stopped {
            resumeStartedAt = nil
            foregroundAt = nil
            lastResumeResult = .cancelled(reason: nil)
        } else if old == .running {
            // Se fue (pausa, detener, segundo plano) antes del primer cuadro: no hay medida.
            resumeStartedAt = nil
        }
    }

    /// El motivo de la última cancelación, si todavía no tiene uno.
    func noteCancelReason(_ reason: String?) {
        lock.lock()
        if case .cancelled(let current)? = lastResumeResult, current == nil {
            lastResumeResult = .cancelled(reason: reason)
        }
        lock.unlock()
    }
}

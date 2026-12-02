import UIKit

protocol IdleTimerProvider: AnyObject {
    var isIdleTimerDisabled: Bool { get set }
}

extension UIApplication: IdleTimerProvider {}

/// Mantiene la pantalla encendida mientras la app no esté en background.
/// Una sola escritura al activarse no bastó en iOS 12.5.8: se repite en el
/// siguiente ciclo y luego cada `reassertInterval`.
/// Usar solo desde el hilo principal.
final class IdleTimerController {
    /// Bastante menor que el bloqueo automático más corto del iPad (2 min).
    static let reassertInterval: TimeInterval = 20

    private let provider: IdleTimerProvider
    private let clock: Clock
    private let date: () -> Date
    private var timer: Cancellable?
    private var keepingAwake = false

    /// Veces que la propiedad apareció en false sin que la app la pusiera así.
    private(set) var revertCount = 0
    private(set) var lastRevert: Date?

    init(provider: IdleTimerProvider, clock: Clock, date: @escaping () -> Date = { Date() }) {
        self.provider = provider
        self.clock = clock
        self.date = date
    }

    /// Valor real de la propiedad en este momento.
    var currentValue: Bool { return provider.isIdleTimerDisabled }

    /// Idempotente: deja siempre un único timer vivo.
    func activate() {
        reassert()
        schedule(after: 0)
    }

    func deactivate() {
        timer?.cancel()
        timer = nil
        keepingAwake = false
        provider.isIdleTimerDisabled = false
    }

    private func schedule(after seconds: TimeInterval) {
        timer?.cancel()
        timer = clock.schedule(after: seconds) { [weak self] in
            guard let self = self else { return }
            self.reassert()
            self.schedule(after: IdleTimerController.reassertInterval)
        }
    }

    private func reassert() {
        // Se mira antes de escribir: si no, la evidencia de una reversión se pierde.
        if keepingAwake && !provider.isIdleTimerDisabled {
            revertCount += 1
            lastRevert = date()
        }
        keepingAwake = true
        // false y luego true: escribir true sobre true podría no tener efecto.
        provider.isIdleTimerDisabled = false
        provider.isIdleTimerDisabled = true
    }
}

/// Línea de diagnóstico en pantalla. "abierta desde" cambia si el proceso se
/// reinició (p. ej. por un crash); "revertida" aparece si algo puso la propiedad
/// en false con la app activa.
enum IdleDiagnostics {
    static let refreshInterval: TimeInterval = 5

    static func text(isDisabled: Bool, launchedAt: Date, revertCount: Int, lastRevert: Date?,
                     timeZone: TimeZone = .current) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "HH:mm"
        var line = "pantalla siempre activa: \(isDisabled ? "sí" : "no") · abierta desde \(formatter.string(from: launchedAt))"
        if revertCount > 0, let last = lastRevert {
            line += " · revertida \(revertCount) (última \(formatter.string(from: last)))"
        }
        return line
    }
}

import Foundation

enum PageChangeSource {
    case swipe
    case bar
}

/// Contadores para el Diagnóstico: toques, cambios de vista, conexión y memoria
/// máxima. Solo suman o guardan el último valor; nada decide con ellos.
/// Usar desde el hilo principal.
final class AppStats {
    private(set) var tapsDelivered = 0
    private(set) var tapsCancelled = 0
    private(set) var swipeChanges = 0
    private(set) var barChanges = 0
    private(set) var connectionState: ConnectionState = .idle
    /// Conexiones logradas después de la primera.
    private(set) var reconnects = 0
    /// Último motivo de corte (sin IPs: los textos de la conexión no las llevan).
    private(set) var lastReason: String?
    private(set) var maxMemoryBytes: UInt64 = 0
    private var everConnected = false

    func tapDelivered() {
        tapsDelivered += 1
    }

    func tapCancelled() {
        tapsCancelled += 1
    }

    func pageChanged(by source: PageChangeSource) {
        switch source {
        case .swipe: swipeChanges += 1
        case .bar: barChanges += 1
        }
    }

    func record(_ state: ConnectionState) {
        connectionState = state
        switch state {
        case .connected:
            if everConnected { reconnects += 1 }
            everConnected = true
        case .waitingRetry(_, let reason), .disconnected(let reason):
            lastReason = reason
        case .authRejected:
            lastReason = "emparejamiento rechazado"
        default:
            break
        }
    }

    func noteMemory(_ bytes: UInt64) {
        maxMemoryBytes = max(maxMemoryBytes, bytes)
    }
}

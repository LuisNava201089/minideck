import Foundation

/// Suscripción a las métricas del equipo.
final class MetricsSubscription: DeckMetricsDelegate {
    enum Display: Equatable {
        case waiting
        case data(HostMetrics)
        case noData
    }

    static let noDataAfter: TimeInterval = 6

    var onDisplay: ((Display) -> Void)?
    private(set) var display: Display = .waiting
    private(set) var isSubscribed = false

    init(sender: MetricsSending, clock: Clock) {
    }

    func setVisible(_ visible: Bool) {
    }

    func setForeground(_ foreground: Bool) {
    }

    func connectionChanged(_ state: ConnectionState) {
    }

    func received(_ metrics: HostMetrics) {
    }

    func unavailable() {
    }

    // MARK: - DeckMetricsDelegate

    func connection(_ connection: DeckConnection, metricsDidChange state: ConnectionState) {
    }

    func connection(_ connection: DeckConnection, didReceive metrics: HostMetrics) {
    }

    func connectionMetricsUnavailable(_ connection: DeckConnection) {
    }
}

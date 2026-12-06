import Foundation

/// Suscripción a las métricas del equipo (B3a). Está suscrita solo si se cumplen
/// las tres cosas a la vez: la página Métricas a la vista, la app al frente y la
/// conexión en `.connected`. "A la vista" lo decide el contenedor: asentada y
/// a la vista 1 s o más; asomarla al deslizar no cuenta. Manda `metrics_subscribe` o `metrics_unsubscribe`
/// solo cuando eso cambia; nunca dos seguidos iguales.
///
/// - Al salir de la página o pasar a segundo plano manda `metrics_unsubscribe`
///   (AppDelegate lo llama antes de cerrar el socket).
/// - Al desconectarse no manda nada (el servidor ya la soltó) y al reconectar,
///   si todavía corresponde, manda un solo subscribe.
/// - Sin un `metrics` en 6 s (o con `metrics_disabled`): "Sin datos del equipo".
///
/// Todo en el hilo principal.
final class MetricsSubscription: DeckMetricsDelegate {
    enum Display: Equatable {
        /// Recién suscrita, esperando el primer mensaje (llega a los 2 s).
        case waiting
        case data(HostMetrics)
        case noData
    }

    static let noDataAfter: TimeInterval = 6

    var onDisplay: ((Display) -> Void)?
    private(set) var display: Display = .waiting
    private(set) var isSubscribed = false

    private let sender: MetricsSending
    private let clock: Clock
    private var visible = false
    private var foreground = true
    private var connected = false
    private var watchdog: Cancellable?

    init(sender: MetricsSending, clock: Clock) {
        self.sender = sender
        self.clock = clock
    }

    deinit {
        watchdog?.cancel()
    }

    func setVisible(_ visible: Bool) {
        self.visible = visible
        update()
    }

    func setForeground(_ foreground: Bool) {
        self.foreground = foreground
        update()
    }

    func connectionChanged(_ state: ConnectionState) {
        let isConnected: Bool
        if case .connected = state { isConnected = true } else { isConnected = false }
        guard isConnected != connected else { return }
        connected = isConnected
        if !isConnected {
            // El socket ya no está: el servidor soltó la suscripción al cortarse.
            isSubscribed = false
            stopWatchdog()
            show(.noData)
        }
        update()
    }

    func received(_ metrics: HostMetrics) {
        guard isSubscribed else { return }
        show(.data(metrics))
        startWatchdog()
    }

    /// El servidor no tiene métricas (`metrics_disabled`).
    func unavailable() {
        guard isSubscribed else { return }
        stopWatchdog()
        show(.noData)
    }

    // MARK: - Privado

    private func update() {
        let wanted = visible && foreground && connected
        if wanted && !isSubscribed {
            isSubscribed = true
            sender.subscribeMetrics()
            show(.waiting)
            startWatchdog()
        } else if !wanted && isSubscribed {
            isSubscribed = false
            stopWatchdog()
            sender.unsubscribeMetrics()
        }
    }

    private func startWatchdog() {
        watchdog?.cancel()
        watchdog = clock.schedule(after: MetricsSubscription.noDataAfter) { [weak self] in
            guard let self = self, self.isSubscribed else { return }
            self.watchdog = nil
            self.show(.noData)
        }
    }

    private func stopWatchdog() {
        watchdog?.cancel()
        watchdog = nil
    }

    private func show(_ display: Display) {
        self.display = display
        onDisplay?(display)
    }

    // MARK: - DeckMetricsDelegate

    func connection(_ connection: DeckConnection, metricsDidChange state: ConnectionState) {
        connectionChanged(state)
    }

    func connection(_ connection: DeckConnection, didReceive metrics: HostMetrics) {
        received(metrics)
    }

    func connectionMetricsUnavailable(_ connection: DeckConnection) {
        unavailable()
    }
}

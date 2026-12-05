import Foundation

enum PageChangeSource {
    case swipe
    case bar
}

/// Contadores para el Diagnóstico. ESQUELETO: se completa en el commit siguiente.
final class AppStats {
    private(set) var tapsDelivered = 0
    private(set) var tapsCancelled = 0
    private(set) var swipeChanges = 0
    private(set) var barChanges = 0
    private(set) var reconnects = 0
    private(set) var lastReason: String?

    func tapDelivered() {}
    func tapCancelled() {}
    func pageChanged(by source: PageChangeSource) {}
    func record(_ state: ConnectionState) {}
}

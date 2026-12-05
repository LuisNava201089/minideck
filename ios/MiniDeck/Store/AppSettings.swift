import Foundation

/// Ajustes de la app. ESQUELETO: se completa en el commit siguiente.
final class AppSettings {
    enum SwipeMode: String {
        case everywhere
        case barOnly
    }

    static let swipeKey = "swipeMode.v1"

    init(defaults: UserDefaults = .standard) {}

    var swipeMode: SwipeMode {
        get { return .everywhere }
        set {}
    }
}

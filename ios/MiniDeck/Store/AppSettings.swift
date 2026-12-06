import Foundation

/// Ajustes de la app en UserDefaults (claves nuevas; las del emparejamiento no se tocan).
/// Usar desde el hilo principal.
final class AppSettings {
    /// "Deslizar en toda la pantalla" o "Solo en la barra".
    enum SwipeMode: String {
        case everywhere
        case barOnly
    }

    static let swipeKey = "swipeMode.v1"

    private let defaults: UserDefaults
    /// Aviso de cambio (lo usa el contenedor).
    var onChange: (() -> Void)?

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    /// Por defecto, toda la pantalla.
    var swipeMode: SwipeMode {
        get {
            return defaults.string(forKey: AppSettings.swipeKey).flatMap(SwipeMode.init(rawValue:)) ?? .everywhere
        }
        set {
            defaults.set(newValue.rawValue, forKey: AppSettings.swipeKey)
            onChange?()
        }
    }
}

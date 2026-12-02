import UIKit

protocol BrightnessProvider: AnyObject {
    var brightness: CGFloat { get set }
}

extension UIScreen: BrightnessProvider {}

/// Atenúa la pantalla en niveles y la devuelve como estaba.
/// Al restaurar solo pisa el brillo si sigue siendo el que fijó la app
/// (tolerancia 0.01): si el usuario lo cambió a mano, se respeta.
/// Usar solo desde el hilo principal.
final class BrightnessController {
    enum Level: Int {
        case normal, low, minimum

        var value: CGFloat? {
            switch self {
            case .normal: return nil
            case .low: return 0.3
            case .minimum: return 0.1
            }
        }

        var title: String {
            switch self {
            case .normal: return "Brillo: normal"
            case .low: return "Brillo: bajo"
            case .minimum: return "Brillo: mínimo"
            }
        }
    }

    static let tolerance: CGFloat = 0.01

    private let screen: BrightnessProvider
    private var original: CGFloat?
    private var applied: CGFloat?
    private(set) var level: Level = .normal

    init(screen: BrightnessProvider) {
        self.screen = screen
    }

    /// normal → bajo → mínimo → normal.
    @discardableResult
    func cycle() -> Level {
        switch level {
        case .normal: apply(.low)
        case .low: apply(.minimum)
        case .minimum: restore()
        }
        return level
    }

    func apply(_ newLevel: Level) {
        guard let value = newLevel.value else {
            restore()
            return
        }
        if original == nil || !stillApplied {
            // Primera atenuación, o el usuario lo cambió a mano: ese es el nuevo original.
            original = screen.brightness
        }
        screen.brightness = value
        applied = value
        level = newLevel
    }

    func restore() {
        defer {
            original = nil
            applied = nil
            level = .normal
        }
        guard let original = original, stillApplied else { return }
        screen.brightness = original
    }

    private var stillApplied: Bool {
        guard let applied = applied else { return false }
        return abs(screen.brightness - applied) <= BrightnessController.tolerance
    }
}

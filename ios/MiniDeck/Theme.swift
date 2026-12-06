import UIKit

/// Colores RGB fijos: nada de colores semánticos de iOS 13+ (systemBackground, systemGreen, label, etc.).
enum Theme {
    static let background = UIColor(red: 0.07, green: 0.07, blue: 0.09, alpha: 1.0)
    static let bar = UIColor(red: 0.11, green: 0.11, blue: 0.14, alpha: 1.0)
    static let text = UIColor(white: 0.92, alpha: 1.0)
    static let secondaryText = UIColor(white: 0.55, alpha: 1.0)
    static let accent = UIColor(red: 0.25, green: 0.62, blue: 1.0, alpha: 1.0)
    static let ok = UIColor(red: 0.20, green: 0.78, blue: 0.35, alpha: 1.0)
    static let error = UIColor(red: 0.92, green: 0.26, blue: 0.24, alpha: 1.0)
    static let warning = UIColor(red: 0.98, green: 0.75, blue: 0.18, alpha: 1.0)
    /// Fondo de un botón de OBS "al aire" (transmitiendo o grabando).
    static let live = UIColor(red: 0.86, green: 0.11, blue: 0.11, alpha: 1.0)

    // ESQUELETO (sesión 4): valores provisionales para que las pruebas compilen.
    static let surface = UIColor.clear
    static let border = UIColor.clear
    static let auxText = UIColor.clear

    enum FontSize {
        static let title: CGFloat = 0
        static let body: CGFloat = 0
        static let callout: CGFloat = 0
        static let caption: CGFloat = 0
        static let figureLarge: CGFloat = 0
        static let figureMedium: CGFloat = 0
    }

    static let minTouch: CGFloat = 0
    static let radius: CGFloat = 0
    static let buttonIconSide: CGFloat = 0
    static let buttonFillAmount: CGFloat = 0
    static let buttonBorderAmount: CGFloat = 0

    static func font(_ size: CGFloat, weight: UIFont.Weight = .regular) -> UIFont {
        return UIFont.systemFont(ofSize: 1)
    }

    static func blend(_ color: UIColor, over base: UIColor, amount: CGFloat) -> UIColor {
        return color
    }
}

import UIKit

/// Colores RGB fijos: nada de colores semánticos de iOS 13+ (systemBackground, label, etc.).
enum Theme {
    static let background = UIColor(red: 0.07, green: 0.07, blue: 0.09, alpha: 1.0)
    static let bar = UIColor(red: 0.11, green: 0.11, blue: 0.14, alpha: 1.0)
    static let text = UIColor(white: 0.92, alpha: 1.0)
    static let secondaryText = UIColor(white: 0.55, alpha: 1.0)
    static let accent = UIColor(red: 0.25, green: 0.62, blue: 1.0, alpha: 1.0)
}

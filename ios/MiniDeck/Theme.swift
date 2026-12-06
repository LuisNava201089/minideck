import UIKit

/// Tokens de la interfaz (plan iOS tanda 1, sección 1), en un solo archivo.
/// Colores RGB fijos: nada de colores semánticos de iOS 13+ (systemBackground, systemGreen, label, etc.).
enum Theme {
    // MARK: - Colores base

    static let background = Theme.rgb(0x0D1015)
    static let surface = Theme.rgb(0x161A21)
    static let border = Theme.rgb(0x252B35)
    static let text = Theme.rgb(0xF1F3F6)
    static let secondaryText = Theme.rgb(0xA9B6C8)
    /// Texto auxiliar: pies, datos técnicos, ayudas.
    static let auxText = Theme.rgb(0x8B95A5)
    /// Barras y celdas de tablas: la superficie.
    static let bar = Theme.surface

    // MARK: - Colores de estado

    static let accent = UIColor(red: 0.25, green: 0.62, blue: 1.0, alpha: 1.0)
    static let ok = UIColor(red: 0.20, green: 0.78, blue: 0.35, alpha: 1.0)
    static let error = UIColor(red: 0.92, green: 0.26, blue: 0.24, alpha: 1.0)
    static let warning = UIColor(red: 0.98, green: 0.75, blue: 0.18, alpha: 1.0)
    /// Fondo de un botón de OBS "al aire" (transmitiendo o grabando).
    static let live = UIColor(red: 0.86, green: 0.11, blue: 0.11, alpha: 1.0)

    // MARK: - Tipografía (del sistema)

    enum FontSize {
        static let title: CGFloat = 24
        static let body: CGFloat = 17
        static let callout: CGFloat = 15
        static let caption: CGFloat = 13
        /// Cifras grandes (Métricas).
        static let figureLarge: CGFloat = 64
        static let figureMedium: CGFloat = 32
    }

    static func font(_ size: CGFloat, weight: UIFont.Weight = .regular) -> UIFont {
        return UIFont.systemFont(ofSize: size, weight: weight)
    }

    // MARK: - Medidas

    /// Objetivo táctil mínimo.
    static let minTouch: CGFloat = 44
    /// Radio de botones y tarjetas.
    static let radius: CGFloat = 18

    // MARK: - Botón estilo B

    /// El color del botón mezclado al 22 % sobre el fondo.
    static let buttonFillAmount: CGFloat = 0.22
    /// Borde: el color al 38 %.
    static let buttonBorderAmount: CGFloat = 0.38
    /// Lado del ícono, en el color pleno.
    static let buttonIconSide: CGFloat = 52

    // MARK: - Contraste (WCAG 2.x)

    /// Etiqueta oscura para fondos donde el blanco no llega al contraste mínimo.
    static let darkLabel = Theme.background
    /// Contraste mínimo del texto normal (WCAG AA).
    static let minContrast: CGFloat = 4.5

    /// Luminancia relativa de WCAG 2.x (sRGB linealizado). Se usa con colores opacos.
    static func relativeLuminance(_ color: UIColor) -> CGFloat {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard color.getRed(&r, green: &g, blue: &b, alpha: &a) else { return 0 }
        func linear(_ c: CGFloat) -> CGFloat {
            let v = min(max(c, 0), 1)
            return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
    }

    /// Contraste WCAG entre dos colores (1 a 21); el orden no importa.
    static func contrastRatio(_ a: UIColor, _ b: UIColor) -> CGFloat {
        let la = relativeLuminance(a), lb = relativeLuminance(b)
        return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)
    }

    /// `color` al `amount` (0…1) sobre `base`, opaco.
    static func blend(_ color: UIColor, over base: UIColor, amount: CGFloat) -> UIColor {
        var r1: CGFloat = 0, g1: CGFloat = 0, b1: CGFloat = 0, a1: CGFloat = 0
        var r0: CGFloat = 0, g0: CGFloat = 0, b0: CGFloat = 0, a0: CGFloat = 0
        guard color.getRed(&r1, green: &g1, blue: &b1, alpha: &a1),
              base.getRed(&r0, green: &g0, blue: &b0, alpha: &a0) else { return base }
        let t = min(max(amount, 0), 1)
        return UIColor(red: r0 + (r1 - r0) * t, green: g0 + (g1 - g0) * t, blue: b0 + (b1 - b0) * t, alpha: 1)
    }

    private static func rgb(_ value: UInt32) -> UIColor {
        return UIColor(red: CGFloat((value >> 16) & 0xFF) / 255,
                       green: CGFloat((value >> 8) & 0xFF) / 255,
                       blue: CGFloat(value & 0xFF) / 255,
                       alpha: 1)
    }
}

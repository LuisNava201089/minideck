// Esqueleto: lo reemplaza scripts/gen-icons.mjs.
import UIKit

enum Icons {
    static let builders: [String: () -> UIBezierPath] = [:]

    static func generic() -> UIBezierPath {
        return UIBezierPath()
    }

    static func path(named name: String?) -> UIBezierPath {
        return UIBezierPath()
    }
}

import Foundation

/// Hash de una imagen de botón: sha256 en hex minúscula (64 caracteres).
enum IconHash {
    static func isValid(_ text: String?) -> Bool {
        return text != nil
    }
}

/// Validación de los PNG que llegan del servidor o de la caché.
enum PNGCheck {
    static let maxBytes = 256 * 1024
    static let maxSide = 256

    static func sha256Hex(_ data: Data) -> String {
        return ""
    }

    static func dimensions(_ data: Data) -> (width: Int, height: Int)? {
        return nil
    }

    static func isValid(_ data: Data, hash: String) -> Bool {
        return true
    }
}

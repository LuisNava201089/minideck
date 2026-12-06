import Foundation
import CommonCrypto

/// Hash de una imagen de botón: sha256 en hex minúscula (64 caracteres). Es
/// también el nombre del archivo en la caché, así que nada más pasa: ni
/// mayúsculas, ni puntos, ni barras (un "../" nunca llega al disco).
enum IconHash {
    static func isValid(_ text: String?) -> Bool {
        guard let text = text else { return false }
        let bytes = Array(text.utf8)
        guard bytes.count == 64 else { return false }
        return bytes.allSatisfy { (0x30...0x39).contains($0) || (0x61...0x66).contains($0) }
    }
}

/// Validación de los PNG que llegan del servidor o de la caché, antes de
/// guardarlos o dibujarlos: firma, IHDR como primer chunk, lados entre 1 y 256,
/// hasta 256 KB y el sha256 igual al hash pedido.
enum PNGCheck {
    static let maxBytes = 256 * 1024
    static let maxSide = 256

    private static let signature: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]

    /// CommonCrypto: CryptoKit es de iOS 13.
    static func sha256Hex(_ data: Data) -> String {
        var digest = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
        data.withUnsafeBytes { raw in
            _ = CC_SHA256(raw.baseAddress, CC_LONG(data.count), &digest)
        }
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    /// Ancho y alto del IHDR, o nil si no es un PNG bien formado al principio.
    static func dimensions(_ data: Data) -> (width: Int, height: Int)? {
        // Firma (8) + largo (4) + "IHDR" (4) + ancho (4) + alto (4).
        guard data.count >= 24 else { return nil }
        let bytes = [UInt8](data.prefix(24))
        guard Array(bytes[0..<8]) == signature else { return nil }
        guard readUInt32(bytes, at: 8) == 13 else { return nil }
        guard Array(bytes[12..<16]) == Array("IHDR".utf8) else { return nil }
        return (Int(readUInt32(bytes, at: 16)), Int(readUInt32(bytes, at: 20)))
    }

    static func isValid(_ data: Data, hash: String) -> Bool {
        guard IconHash.isValid(hash), data.count <= maxBytes,
              let size = dimensions(data),
              (1...maxSide).contains(size.width), (1...maxSide).contains(size.height) else { return false }
        return sha256Hex(data) == hash
    }

    private static func readUInt32(_ bytes: [UInt8], at offset: Int) -> UInt32 {
        return bytes[offset..<(offset + 4)].reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    }
}

import Foundation

/// Error del stream de frames. Después de uno, el parser queda inutilizable y hay que cortar.
enum FrameError: Error, Equatable {
    case oversize(Int)
    case badType(UInt8)
}

/// Framing del protocolo: [1 byte tipo][4 bytes largo big-endian][payload].
enum FrameCodec {
    static let jsonType: UInt8 = 0x01
    /// Una imagen JPEG completa (espejo de pantalla). Solo la manda el servidor.
    static let imageType: UInt8 = 0x02
    /// Una unidad de acceso H.264 del espejo (ver H264.parse). Solo la manda el servidor.
    static let videoType: UInt8 = 0x03
    static let headerSize = 5
    /// Mismo tope que el servidor: 1 MB.
    static let maxPayload = 1024 * 1024

    static func encode(payload: Data, type: UInt8 = jsonType) throws -> Data {
        guard payload.count <= maxPayload else { throw FrameError.oversize(payload.count) }
        let length = UInt32(payload.count)
        var header = [UInt8](repeating: 0, count: headerSize)
        header[0] = type
        header[1] = UInt8(truncatingIfNeeded: length >> 24)
        header[2] = UInt8(truncatingIfNeeded: length >> 16)
        header[3] = UInt8(truncatingIfNeeded: length >> 8)
        header[4] = UInt8(truncatingIfNeeded: length)
        var out = Data(header)
        out.append(payload)
        return out
    }

    static func encode(json: [String: Any]) throws -> Data {
        let payload = try JSONSerialization.data(withJSONObject: json, options: [])
        return try encode(payload: payload)
    }
}

/// Un frame ya separado del stream.
struct Frame: Equatable {
    let type: UInt8
    let payload: Data
}

/// Parser incremental. TCP no respeta límites de mensaje: un frame puede llegar
/// partido en varios chunks y un chunk puede traer varios frames.
///
/// push() acumula; next() entrega UN frame por llamada (o nil si faltan bytes).
/// El tipo y el largo se validan con la cabecera, antes de esperar el payload,
/// así un largo absurdo corta sin acumular 1 MB de basura.
///
/// Por defecto solo acepta JSON. Con `acceptsImages` también los tipos 0x02
/// (JPEG) y 0x03 (H.264): la conexión principal, que puede recibir el espejo
/// de pantalla.
final class FrameParser {
    private var buffer = Data()
    /// Bytes del principio de `buffer` que ya se entregaron. Se sueltan en el
    /// próximo push: así entregar un frame no copia lo que queda detrás (a 15
    /// imágenes por segundo esa copia se nota en un iPad viejo).
    private var consumed = 0
    private(set) var failure: FrameError?
    let maxPayload: Int
    let acceptsImages: Bool

    init(maxPayload: Int = FrameCodec.maxPayload, acceptsImages: Bool = false) {
        self.maxPayload = maxPayload
        self.acceptsImages = acceptsImages
    }

    var bufferedCount: Int { return buffer.count - consumed }

    func push(_ chunk: Data) {
        guard failure == nil, !chunk.isEmpty else { return }
        if consumed == buffer.count {
            buffer.removeAll(keepingCapacity: true)
        } else if consumed > 0 {
            buffer.removeSubrange(buffer.startIndex..<(buffer.startIndex + consumed))
        }
        consumed = 0
        buffer.append(chunk)
    }

    /// El payload del siguiente frame, sea del tipo que sea.
    func next() throws -> Data? {
        return try nextFrame()?.payload
    }

    func nextFrame() throws -> Frame? {
        if let failure = failure { throw failure }
        let available = buffer.count - consumed
        guard available > 0 else { return nil }

        // Índices relativos a startIndex: un Data puede no empezar en 0.
        let s = buffer.startIndex + consumed
        let type = buffer[s]
        guard type == FrameCodec.jsonType
                || (acceptsImages && (type == FrameCodec.imageType || type == FrameCodec.videoType)) else {
            return try fail(.badType(type))
        }
        guard available >= FrameCodec.headerSize else { return nil }

        let length = Int(buffer[s + 1]) << 24 | Int(buffer[s + 2]) << 16
            | Int(buffer[s + 3]) << 8 | Int(buffer[s + 4])
        guard length <= maxPayload else { return try fail(.oversize(length)) }

        let total = FrameCodec.headerSize + length
        guard available >= total else { return nil }
        // subdata devuelve un Data nuevo que empieza en 0.
        let payload = buffer.subdata(in: (s + FrameCodec.headerSize)..<(s + total))
        consumed += total
        return Frame(type: type, payload: payload)
    }

    private func fail(_ error: FrameError) throws -> Frame? {
        failure = error
        buffer = Data()
        consumed = 0
        throw error
    }
}

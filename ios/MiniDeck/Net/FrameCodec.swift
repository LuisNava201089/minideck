import Foundation

/// Error del stream de frames. Después de uno, el parser queda inutilizable y hay que cortar.
enum FrameError: Error, Equatable {
    case oversize(Int)
    case badType(UInt8)
}

/// Framing del protocolo: [1 byte tipo][4 bytes largo big-endian][payload].
enum FrameCodec {
    static let jsonType: UInt8 = 0x01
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

/// Parser incremental. TCP no respeta límites de mensaje: un frame puede llegar
/// partido en varios chunks y un chunk puede traer varios frames.
///
/// push() acumula; next() entrega UN frame por llamada (o nil si faltan bytes).
/// El tipo y el largo se validan con la cabecera, antes de esperar el payload,
/// así un largo absurdo corta sin acumular 1 MB de basura.
final class FrameParser {
    private var buffer = Data()
    private(set) var failure: FrameError?
    let maxPayload: Int

    init(maxPayload: Int = FrameCodec.maxPayload) {
        self.maxPayload = maxPayload
    }

    var bufferedCount: Int { return buffer.count }

    func push(_ chunk: Data) {
        guard failure == nil, !chunk.isEmpty else { return }
        buffer.append(chunk)
    }

    func next() throws -> Data? {
        if let failure = failure { throw failure }
        guard let type = buffer.first else { return nil }
        guard type == FrameCodec.jsonType else { return try fail(.badType(type)) }
        guard buffer.count >= FrameCodec.headerSize else { return nil }

        // Índices relativos a startIndex: un Data puede no empezar en 0.
        let s = buffer.startIndex
        let length = Int(buffer[s + 1]) << 24 | Int(buffer[s + 2]) << 16
            | Int(buffer[s + 3]) << 8 | Int(buffer[s + 4])
        guard length <= maxPayload else { return try fail(.oversize(length)) }

        let total = FrameCodec.headerSize + length
        guard buffer.count >= total else { return nil }
        let payload = buffer.subdata(in: (s + FrameCodec.headerSize)..<(s + total))
        // subdata devuelve un Data nuevo que empieza en 0.
        buffer = buffer.subdata(in: (s + total)..<buffer.endIndex)
        return payload
    }

    private func fail(_ error: FrameError) throws -> Data? {
        failure = error
        buffer = Data()
        throw error
    }
}

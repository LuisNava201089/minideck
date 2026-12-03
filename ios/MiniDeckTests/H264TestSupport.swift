import CoreVideo
import Foundation
@testable import MiniDeck

/// Bytes H.264 armados en el propio código de prueba. Los NAL son inventados:
/// solo importan el tipo (5 bits bajos del primer byte) y que no lleven ceros
/// (así no se confunden con un código de inicio ni con relleno).
enum H264Fixture {
    /// Tipo 9: delimitador de unidad.
    static let aud: [UInt8] = [0x09, 0xF0]
    /// Tipo 6: SEI.
    static let sei: [UInt8] = [0x06, 0x05, 0x11, 0x22]
    /// Tipo 12: relleno.
    static let filler: [UInt8] = [0x0C, 0xFF, 0xFF]

    /// Tipo 7: SPS.
    static func sps(_ tag: UInt8 = 0x11) -> [UInt8] { return [0x67, 0x42, 0xC0, tag] }
    /// Tipo 8: PPS.
    static func pps(_ tag: UInt8 = 0x22) -> [UInt8] { return [0x68, 0xCE, 0x3C, tag] }
    /// Tipo 5: IDR.
    static func idr(_ tag: UInt8 = 0x33) -> [UInt8] { return [0x65, 0x88, 0x84, tag] }
    /// Tipo 1: slice de un cuadro P.
    static func slice(_ tag: UInt8 = 0x44) -> [UInt8] { return [0x41, 0x9A, 0x24, tag] }

    /// Cada NAL precedido por su código de inicio (de 4 bytes o de 3).
    static func annexB(_ nals: [[UInt8]], longCodes: Bool = true) -> Data {
        let code: [UInt8] = longCodes ? [0x00, 0x00, 0x00, 0x01] : [0x00, 0x00, 0x01]
        var out = Data()
        for nal in nals {
            out.append(contentsOf: code)
            out.append(contentsOf: nal)
        }
        return out
    }

    /// El payload de un frame 0x03: [flags][reloj big-endian][Annex-B].
    static func payload(time: UInt32, flags: UInt8 = 0, nals: [[UInt8]], longCodes: Bool = true) -> Data {
        var out = Data()
        out.append(flags)
        out.append(UInt8(truncatingIfNeeded: time >> 24))
        out.append(UInt8(truncatingIfNeeded: time >> 16))
        out.append(UInt8(truncatingIfNeeded: time >> 8))
        out.append(UInt8(truncatingIfNeeded: time))
        out.append(annexB(nals, longCodes: longCodes))
        return out
    }

    /// AUD + SPS + PPS + SEI + IDR.
    static func keyframe(time: UInt32 = 1000, spsTag: UInt8 = 0x11, ppsTag: UInt8 = 0x22,
                         idrTag: UInt8 = 0x33) -> Data {
        return payload(time: time, flags: 0x01,
                       nals: [aud, sps(spsTag), pps(ppsTag), sei, idr(idrTag)])
    }

    /// AUD + un slice de tipo 1.
    static func pFrame(time: UInt32 = 1000, tag: UInt8 = 0x44) -> Data {
        return payload(time: time, nals: [aud, slice(tag)])
    }

    /// Solo AUD y SEI: ninguna imagen.
    static func noPicture(time: UInt32 = 1000) -> Data {
        return payload(time: time, nals: [aud, sei])
    }

    /// El frame completo del protocolo (tipo 0x03 + largo + payload).
    static func frame(_ payload: Data) -> Data {
        return try! FrameCodec.encode(payload: payload, type: FrameCodec.videoType)
    }

    /// Un NAL en AVCC: largo de 4 bytes big-endian y el NAL.
    static func avcc(_ nal: [UInt8]) -> Data {
        var out = Data()
        let length = UInt32(nal.count)
        out.append(UInt8(truncatingIfNeeded: length >> 24))
        out.append(UInt8(truncatingIfNeeded: length >> 16))
        out.append(UInt8(truncatingIfNeeded: length >> 8))
        out.append(UInt8(truncatingIfNeeded: length))
        out.append(contentsOf: nal)
        return out
    }
}

/// Decodificador falso: anota lo que le piden y falla cuando se le indica.
/// Se llama desde la cola del pipeline y se lee desde el hilo de la prueba
/// (después de `queue.sync {}`), por eso lo anotado va con candado.
final class FakeH264Decoder: H264Decoding {
    private let lock = NSLock()
    private var configures: [(sps: Data, pps: Data)] = []
    private var decodes: [Data] = []
    private var invalidates = 0

    /// Tamaño que devuelve configure.
    var size: (width: Int, height: Int) = (64, 48)
    /// Si no es nil, configure lanza esto.
    var configureError: Error?
    /// Número de llamada a decode (desde 1, cuenta todas) -> error que lanza.
    var decodeFailures: [Int: VideoDecodeError] = [:]

    var configureCalls: [(sps: Data, pps: Data)] {
        lock.lock()
        defer { lock.unlock() }
        return configures
    }

    var decodeCalls: [Data] {
        lock.lock()
        defer { lock.unlock() }
        return decodes
    }

    var invalidateCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return invalidates
    }

    static func makeBuffer() -> CVPixelBuffer {
        var buffer: CVPixelBuffer?
        CVPixelBufferCreate(kCFAllocatorDefault, 16, 16, kCVPixelFormatType_32BGRA, nil, &buffer)
        return buffer!
    }

    func configure(sps: Data, pps: Data) throws -> (width: Int, height: Int) {
        lock.lock()
        configures.append((sps: sps, pps: pps))
        lock.unlock()
        if let error = configureError { throw error }
        return size
    }

    func decode(avcc: Data) throws -> CVPixelBuffer {
        lock.lock()
        decodes.append(avcc)
        let number = decodes.count
        lock.unlock()
        if let error = decodeFailures[number] { throw error }
        return FakeH264Decoder.makeBuffer()
    }

    func invalidate() {
        lock.lock()
        invalidates += 1
        lock.unlock()
    }
}

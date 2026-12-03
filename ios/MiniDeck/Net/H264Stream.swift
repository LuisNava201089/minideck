import Foundation

/// Una unidad de acceso H.264 (un cuadro) tal como llega en un frame 0x03,
/// ya separada en lo que necesita VideoToolbox.
struct H264Unit: Equatable {
    /// Reloj del servidor (ms, 32 bits) cuando tuvo el cuadro completo.
    let serverTime: UInt32
    /// SPS y PPS sin código de inicio; vienen con cada keyframe.
    let sps: Data?
    let pps: Data?
    /// Los NALs de imagen en AVCC: cada uno precedido por su largo en 4 bytes big-endian.
    let avcc: Data
    /// Trae un cuadro IDR: se puede decodificar sin los anteriores.
    let hasIDR: Bool

    /// Sirve para empezar a decodificar: IDR con sus parámetros.
    var isKeyframe: Bool {
        return hasIDR && sps != nil && pps != nil
    }
}

/// H.264 en Annex-B (NALs separados por 00 00 01) y su paso a AVCC.
/// Aquí no se decodifica nada: solo se cortan los NALs y se mira su tipo.
enum H264 {
    /// Cabecera de un frame 0x03: [flags][reloj del servidor, 4 bytes big-endian].
    static let headerSize = 5
    static let keyframeFlag: UInt8 = 0x01

    static let nalSlice: UInt8 = 1
    static let nalIDR: UInt8 = 5
    static let nalSPS: UInt8 = 7
    static let nalPPS: UInt8 = 8

    /// Un SPS o PPS más grande que esto es basura.
    static let maxParameterSet = 512
    /// Un cuadro no trae más NALs de imagen que estos (uno por slice).
    static let maxSlices = 256

    /// Dónde está cada NAL (sin su código de inicio) dentro de `data`, contando
    /// desde 0. Acepta códigos de 3 y 4 bytes; los ceros de relleno que siguen
    /// a un NAL no se incluyen. Lo que haya antes del primer código se ignora.
    static func nalRanges(inAnnexB data: Data) -> [Range<Int>] {
        var ranges: [Range<Int>] = []
        let count = data.count
        guard count >= 4 else { return ranges }
        data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let bytes = raw.bindMemory(to: UInt8.self)
            var start = -1
            var i = 0

            func close(at limit: Int) {
                guard start >= 0 else { return }
                var end = limit
                // Un NAL nunca termina en 00: eso es relleno o parte del código siguiente.
                while end > start && bytes[end - 1] == 0 { end -= 1 }
                if end > start { ranges.append(start..<end) }
            }

            while i + 2 < count {
                let third = bytes[i + 2]
                if third > 1 {
                    // Ningún código de inicio puede empezar en i, i+1 ni i+2.
                    i += 3
                } else if third == 1 {
                    if bytes[i] == 0 && bytes[i + 1] == 0 {
                        close(at: i)
                        start = i + 3
                    }
                    i += 3
                } else {
                    i += 1
                }
            }
            close(at: count)
        }
        return ranges
    }

    /// Los NALs de un trozo Annex-B, cada uno como un Data propio.
    static func nalUnits(inAnnexB data: Data) -> [Data] {
        let base = data.startIndex
        return nalRanges(inAnnexB: data).map { data.subdata(in: (base + $0.lowerBound)..<(base + $0.upperBound)) }
    }

    /// AVCC: cada NAL con su largo en 4 bytes big-endian delante.
    static func avcc(from nals: [Data]) -> Data {
        var out = Data(capacity: nals.reduce(0) { $0 + $1.count + 4 })
        for nal in nals {
            let length = UInt32(nal.count)
            out.append(UInt8(truncatingIfNeeded: length >> 24))
            out.append(UInt8(truncatingIfNeeded: length >> 16))
            out.append(UInt8(truncatingIfNeeded: length >> 8))
            out.append(UInt8(truncatingIfNeeded: length))
            out.append(nal)
        }
        return out
    }

    /// El payload de un frame 0x03. nil si no trae ninguna imagen o tiene forma inválida.
    /// AUD, SEI y relleno se descartan: el decodificador solo necesita las imágenes.
    static func parse(_ payload: Data) -> H264Unit? {
        guard payload.count > headerSize else { return nil }
        let s = payload.startIndex
        let serverTime = UInt32(payload[s + 1]) << 24 | UInt32(payload[s + 2]) << 16
            | UInt32(payload[s + 3]) << 8 | UInt32(payload[s + 4])
        let body = payload.subdata(in: (s + headerSize)..<payload.endIndex)

        var sps: Data?
        var pps: Data?
        var slices: [Data] = []
        var hasIDR = false
        for nal in nalUnits(inAnnexB: body) {
            guard let header = nal.first else { continue }
            let type = header & 0x1F
            switch type {
            case nalSPS:
                guard nal.count <= maxParameterSet else { return nil }
                if sps == nil { sps = nal }
            case nalPPS:
                guard nal.count <= maxParameterSet else { return nil }
                if pps == nil { pps = nal }
            case nalSlice...nalIDR:
                guard slices.count < maxSlices else { return nil }
                if type == nalIDR { hasIDR = true }
                slices.append(nal)
            default:
                break
            }
        }
        guard !slices.isEmpty else { return nil }
        return H264Unit(serverTime: serverTime, sps: sps, pps: pps, avcc: avcc(from: slices), hasIDR: hasIDR)
    }
}

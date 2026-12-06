import AVFoundation
import CoreMedia
import CoreVideo
import UIKit
import VideoToolbox

/// Por qué no se pudo decodificar. Los números son códigos OSStatus de
/// VideoToolbox / CoreMedia (por ejemplo -12910: formato no soportado).
enum VideoDecodeError: Error, Equatable {
    /// El SPS/PPS no describe un video válido.
    case badParameters(Int32)
    /// No se pudo crear la sesión (resolución o perfil que el equipo no decodifica).
    case sessionFailed(Int32)
    case decodeFailed(Int32)

    var status: Int32 {
        switch self {
        case .badParameters(let status), .sessionFailed(let status), .decodeFailed(let status):
            return status
        }
    }
}

/// Decodificador de H.264. La app usa VideoToolbox; las pruebas, uno falso.
/// Se usa desde una sola cola.
protocol H264Decoding: AnyObject {
    /// Prepara (o recrea) la sesión para ese SPS y PPS. Devuelve el tamaño de la imagen.
    func configure(sps: Data, pps: Data) throws -> (width: Int, height: Int)
    /// Decodifica un cuadro (NALs en AVCC) y devuelve la imagen.
    func decode(avcc: Data) throws -> CVPixelBuffer
    /// Suelta la sesión. Después hay que volver a llamar a configure.
    func invalidate()
}

/// VTDecompressionSession síncrona: decode() vuelve con la imagen ya lista.
/// Sin B-frames no hay reordenamiento, así que cada cuadro sale al entrar.
final class VTH264Decoder: H264Decoding {
    private var format: CMVideoFormatDescription?
    private var session: VTDecompressionSession?

    deinit {
        invalidate()
    }

    func configure(sps: Data, pps: Data) throws -> (width: Int, height: Int) {
        invalidate()
        guard !sps.isEmpty, !pps.isEmpty else {
            throw VideoDecodeError.badParameters(kCMFormatDescriptionError_InvalidParameter)
        }

        var description: CMFormatDescription?
        let spsCount = sps.count
        let ppsCount = pps.count
        let made: OSStatus = sps.withUnsafeBytes { (spsRaw: UnsafeRawBufferPointer) -> OSStatus in
            return pps.withUnsafeBytes { (ppsRaw: UnsafeRawBufferPointer) -> OSStatus in
                guard let spsBase = spsRaw.bindMemory(to: UInt8.self).baseAddress,
                      let ppsBase = ppsRaw.bindMemory(to: UInt8.self).baseAddress else {
                    return kCMFormatDescriptionError_InvalidParameter
                }
                let pointers: [UnsafePointer<UInt8>] = [spsBase, ppsBase]
                let sizes: [Int] = [spsCount, ppsCount]
                return CMVideoFormatDescriptionCreateFromH264ParameterSets(
                    allocator: kCFAllocatorDefault,
                    parameterSetCount: 2,
                    parameterSetPointers: pointers,
                    parameterSetSizes: sizes,
                    nalUnitHeaderLength: 4,
                    formatDescriptionOut: &description)
            }
        }
        guard made == noErr, let ready = description else {
            throw VideoDecodeError.badParameters(made)
        }

        // NV12 de rango limitado, que es como codifica el servidor; con
        // IOSurface para que la capa lo muestre sin copiarlo.
        let attributes: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String:
                NSNumber(value: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange),
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()
        ]
        var created: VTDecompressionSession?
        let status = VTDecompressionSessionCreate(
            allocator: kCFAllocatorDefault,
            formatDescription: ready,
            decoderSpecification: nil,
            imageBufferAttributes: attributes as CFDictionary,
            outputCallback: nil,
            decompressionSessionOut: &created)
        guard status == noErr, let newSession = created else {
            throw VideoDecodeError.sessionFailed(status)
        }
        VTSessionSetProperty(newSession, key: kVTDecompressionPropertyKey_RealTime, value: kCFBooleanTrue)

        format = ready
        session = newSession
        let size = CMVideoFormatDescriptionGetDimensions(ready)
        return (Int(size.width), Int(size.height))
    }

    func decode(avcc: Data) throws -> CVPixelBuffer {
        guard let session = session, let format = format, !avcc.isEmpty else {
            throw VideoDecodeError.decodeFailed(kVTInvalidSessionErr)
        }
        let length = avcc.count

        var block: CMBlockBuffer?
        var status = CMBlockBufferCreateWithMemoryBlock(
            allocator: kCFAllocatorDefault,
            memoryBlock: nil,
            blockLength: length,
            blockAllocator: kCFAllocatorDefault,
            customBlockSource: nil,
            offsetToData: 0,
            dataLength: length,
            flags: kCMBlockBufferAssureMemoryNowFlag,
            blockBufferOut: &block)
        guard status == kCMBlockBufferNoErr, let buffer = block else {
            throw VideoDecodeError.decodeFailed(status)
        }
        status = avcc.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> OSStatus in
            guard let base = raw.baseAddress else { return kCMBlockBufferBadPointerParameterErr }
            return CMBlockBufferReplaceDataBytes(with: base, blockBuffer: buffer,
                                                 offsetIntoDestination: 0, dataLength: length)
        }
        guard status == kCMBlockBufferNoErr else {
            throw VideoDecodeError.decodeFailed(status)
        }

        var sample: CMSampleBuffer?
        var sampleSize = length
        status = CMSampleBufferCreateReady(
            allocator: kCFAllocatorDefault,
            dataBuffer: buffer,
            formatDescription: format,
            sampleCount: 1,
            sampleTimingEntryCount: 0,
            sampleTimingArray: nil,
            sampleSizeEntryCount: 1,
            sampleSizeArray: &sampleSize,
            sampleBufferOut: &sample)
        guard status == noErr, let ready = sample else {
            throw VideoDecodeError.decodeFailed(status)
        }

        // Sin la bandera de asíncrono, el handler corre antes de que la llamada vuelva.
        var image: CVImageBuffer?
        var decodeStatus: OSStatus = noErr
        var info = VTDecodeInfoFlags()
        status = VTDecompressionSessionDecodeFrame(
            session,
            sampleBuffer: ready,
            flags: [],
            infoFlagsOut: &info,
            outputHandler: { frameStatus, _, frameImage, _, _ in
                decodeStatus = frameStatus
                image = frameImage
            })
        guard status == noErr else { throw VideoDecodeError.decodeFailed(status) }
        guard decodeStatus == noErr else { throw VideoDecodeError.decodeFailed(decodeStatus) }
        guard let decoded = image else {
            throw VideoDecodeError.decodeFailed(kVTVideoDecoderBadDataErr)
        }
        return decoded
    }

    func invalidate() {
        if let session = session {
            VTDecompressionSessionInvalidate(session)
        }
        session = nil
        format = nil
    }
}

/// Muestra los cuadros decodificados con AVSampleBufferDisplayLayer, cada uno
/// en cuanto llega (sin reloj de presentación) y con su aspecto correcto.
final class ScreenVideoView: UIView {

    override class var layerClass: AnyClass {
        return AVSampleBufferDisplayLayer.self
    }

    private var displayLayer: AVSampleBufferDisplayLayer? {
        return layer as? AVSampleBufferDisplayLayer
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .black
        displayLayer?.videoGravity = .resizeAspect
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    /// Pone la imagen en pantalla. false si no se pudo armar el buffer.
    @discardableResult
    func show(_ pixelBuffer: CVPixelBuffer) -> Bool {
        guard let displayLayer = displayLayer else { return false }
        var description: CMVideoFormatDescription?
        guard CMVideoFormatDescriptionCreateForImageBuffer(
                allocator: kCFAllocatorDefault,
                imageBuffer: pixelBuffer,
                formatDescriptionOut: &description) == noErr,
              let format = description else { return false }

        var timing = CMSampleTimingInfo(duration: CMTime.invalid,
                                        presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
                                        decodeTimeStamp: CMTime.invalid)
        var sample: CMSampleBuffer?
        guard CMSampleBufferCreateReadyWithImageBuffer(
                allocator: kCFAllocatorDefault,
                imageBuffer: pixelBuffer,
                formatDescription: format,
                sampleTiming: &timing,
                sampleBufferOut: &sample) == noErr,
              let ready = sample else { return false }

        // Que se muestre ya, sin esperar a su marca de tiempo.
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(ready, createIfNecessary: true),
           CFArrayGetCount(attachments) > 0 {
            let first = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
            CFDictionarySetValue(first,
                                 Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
                                 Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
        }

        // Tras volver de background la capa queda en estado de fallo hasta vaciarla.
        if displayLayer.status == .failed {
            displayLayer.flush()
        }
        displayLayer.enqueue(ready)
        return true
    }

    /// Quita la imagen (al detener).
    func clear() {
        displayLayer?.flushAndRemoveImage()
    }
}

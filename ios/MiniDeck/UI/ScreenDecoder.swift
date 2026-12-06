import ImageIO
import UIKit

/// Decodifica los JPEG del espejo fuera del hilo principal y entrega siempre
/// el más nuevo.
///
/// Hay una sola casilla de espera en cada etapa: si llega un JPEG mientras se
/// decodifica otro, reemplaza al que esperaba; si el hilo principal todavía no
/// tomó la última imagen, la nueva la reemplaza. Un iPad lento muestra menos
/// cuadros por segundo, nunca cuadros viejos, y la memoria no crece.
final class ScreenDecoder {

    /// Lado máximo que se acepta decodificar. El servidor manda como mucho
    /// 1024x768; una cabecera que declare más es basura y reservaría memoria de más.
    static let maxSide = 2048

    /// Se llama a través de `deliver` (en la app: hilo principal).
    var onImage: ((UIImage) -> Void)?

    private let queue: DispatchQueue
    private let deliver: (@escaping () -> Void) -> Void
    private let lock = NSLock()
    /// Solo para el Diagnóstico (la medida de la reanudación).
    private let counters: VideoCounters?

    // Todo lo de abajo se toca solo con `lock` tomado.
    private var pending: Data?
    private var decoding = false
    private var latest: UIImage?
    private var deliveryScheduled = false
    /// Sube en cada reset: lo que se estaba decodificando antes no se entrega.
    private var epoch = 0

    init(queue: DispatchQueue = DispatchQueue(label: "cl.cognito.minideck.screen-decode", qos: .userInitiated),
         deliver: ((@escaping () -> Void) -> Void)? = nil,
         counters: VideoCounters? = nil) {
        self.queue = queue
        self.counters = counters
        self.deliver = deliver ?? { DispatchQueue.main.async(execute: $0) }
    }

    /// Un JPEG recién llegado. Se puede llamar desde cualquier hilo.
    func submit(_ jpeg: Data) {
        lock.lock()
        pending = jpeg
        let start = !decoding
        if start { decoding = true }
        lock.unlock()
        if start {
            queue.async { [weak self] in self?.drain() }
        }
    }

    /// Descarta lo que esté esperando o a medio decodificar (al detener o pausar).
    func reset() {
        lock.lock()
        epoch += 1
        pending = nil
        latest = nil
        lock.unlock()
    }

    private func drain() {
        while true {
            lock.lock()
            guard let jpeg = pending else {
                decoding = false
                lock.unlock()
                return
            }
            pending = nil
            let startedIn = epoch
            lock.unlock()

            guard let image = ScreenDecoder.decode(jpeg) else { continue }

            lock.lock()
            guard startedIn == epoch else {
                lock.unlock()
                continue
            }
            latest = image
            let schedule = !deliveryScheduled
            if schedule { deliveryScheduled = true }
            lock.unlock()
            if schedule {
                deliver { [weak self] in self?.deliverLatest() }
            }
        }
    }

    private func deliverLatest() {
        lock.lock()
        let image = latest
        latest = nil
        deliveryScheduled = false
        lock.unlock()
        if let image = image {
            counters?.noteFrameDelivered()
            onImage?(image)
        }
    }

    /// JPEG a imagen con los píxeles ya descomprimidos. `UIImage(data:)` deja
    /// la descompresión para el primer dibujo, que ocurre en el hilo principal.
    /// nil si los bytes no son un JPEG válido o declaran un tamaño absurdo.
    static func decode(_ jpeg: Data) -> UIImage? {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(jpeg as CFData, options),
              CGImageSourceGetCount(source) > 0,
              let compressed = CGImageSourceCreateImageAtIndex(source, 0, options) else { return nil }
        let width = compressed.width
        let height = compressed.height
        guard width > 0, height > 0, width <= maxSide, height <= maxSide else { return nil }

        let bitmapInfo = CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                      bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: bitmapInfo) else { return nil }
        context.draw(compressed, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let drawn = context.makeImage() else { return nil }
        return UIImage(cgImage: drawn)
    }
}

/// Cuadros por segundo medidos: los que llegaron en los últimos `window` segundos.
struct FpsMeter {
    let window: TimeInterval
    private var stamps: [TimeInterval] = []

    init(window: TimeInterval = 2) {
        self.window = window
    }

    mutating func tick(at now: TimeInterval) {
        stamps.append(now)
        prune(now)
    }

    mutating func reset() {
        stamps.removeAll()
    }

    mutating func value(at now: TimeInterval) -> Double {
        prune(now)
        return Double(stamps.count) / window
    }

    private mutating func prune(_ now: TimeInterval) {
        let limit = now - window
        if let keep = stamps.firstIndex(where: { $0 > limit }) {
            stamps.removeFirst(keep)
        } else {
            stamps.removeAll()
        }
    }
}

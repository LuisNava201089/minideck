import UIKit

/// Imágenes reales de los botones (`iconImage`, B3a). Prioridad al dibujar:
/// imagen > ícono del set (Lucide) > genérico; mientras la imagen no está, la
/// celda muestra el ícono del set.
///
/// - Pide **de a una** y solo las que faltan (ni en memoria ni en disco).
/// - Respuesta `not_found`, `rate_limited`, error, PNG inválido o sin respuesta
///   en 10 s: ese hash queda fallido hasta la conexión siguiente (sin reintento
///   en bucle) y se dibuja el ícono del set.
/// - El PNG se valida (`PNGCheck`) antes de guardarlo o dibujarlo.
///
/// Hilos: la API y todo el estado son del hilo principal (`main`). El disco y la
/// validación corren en `io`, una cola serial de fondo.
final class IconImageStore: DeckIconDelegate {
    struct Counters: Equatable {
        var requested = 0
        var received = 0
        var failed = 0
    }

    /// Foto de solo lectura de los contadores existentes del video.
    struct VideoSample: Equatable {
        var maxQueued: Int
        var overflows: Int
    }

    /// Cola del video mientras se bajaban íconos. `maxQueued` es un máximo
    /// histórico que nunca baja: si subió durante la descarga, el valor nuevo es
    /// el de ese rato; si no, solo se sabe que no pasó del máximo anterior.
    struct VideoDuringIcons: Equatable {
        let before: VideoSample
        let after: VideoSample

        var text: String {
            let queue = after.maxQueued > before.maxQueued
                ? "\(after.maxQueued)"
                : "≤ \(before.maxQueued) (no superó el máximo previo)"
            return queue + " · desbordes: \(max(0, after.overflows - before.overflows))"
        }
    }

    static let requestTimeout: TimeInterval = 10
    /// Imágenes decodificadas en memoria (unos 256 KB cada una a 256×256).
    static let memoryLimit = 60

    /// Una imagen nueva quedó lista (llegó o se leyó del disco).
    var onImageReady: ((String) -> Void)?
    private(set) var counters = Counters()
    private(set) var videoDuringIcons: VideoDuringIcons?
    /// El único pedido en vuelo.
    private(set) var inFlight: String?
    /// Lo que falta pedir, en orden.
    private(set) var queue: [String] = []

    private let requester: IconImageRequesting
    private let disk: IconDiskCache?
    private let clock: Clock
    private let io: (@escaping () -> Void) -> Void
    private let main: (@escaping () -> Void) -> Void
    private let videoSample: (() -> VideoSample)?
    private let memory = NSCache<NSString, UIImage>()

    private var connected = false
    /// Sube con cada desconexión: lo que vuelve de una conexión vieja no marca fallos nuevos.
    private var epoch = 0
    private var timer: Cancellable?
    /// Fallaron en esta conexión: no se piden de nuevo hasta la siguiente.
    private var failed = Set<String>()
    /// Con una lectura de disco en curso.
    private var loading = Set<String>()
    /// Ya se miró el disco y no estaban: no se vuelve a leer en cada redibujo.
    private var notOnDisk = Set<String>()
    /// Foto del video al empezar a vaciar la cola.
    private var drainStart: VideoSample?
    private var draining = false

    init(requester: IconImageRequesting, disk: IconDiskCache?, clock: Clock,
         io: ((@escaping () -> Void) -> Void)? = nil,
         main: ((@escaping () -> Void) -> Void)? = nil,
         videoSample: (() -> VideoSample)? = nil) {
        self.requester = requester
        self.disk = disk
        self.clock = clock
        let ioQueue = DispatchQueue(label: "cl.cognito.minideck.icons", qos: .utility)
        self.io = io ?? { ioQueue.async(execute: $0) }
        self.main = main ?? { DispatchQueue.main.async(execute: $0) }
        self.videoSample = videoSample
        memory.countLimit = IconImageStore.memoryLimit
    }

    deinit {
        timer?.cancel()
    }

    // MARK: - API (hilo principal)

    /// La imagen si ya está en memoria. Si no, la busca en disco (o la encola) y
    /// avisa con `onImageReady`; mientras tanto, nil = ícono del set.
    func image(for hash: String?) -> UIImage? {
        guard let hash = hash, IconHash.isValid(hash) else { return nil }
        if let image = memory.object(forKey: hash as NSString) { return image }
        ensure(hash)
        return memory.object(forKey: hash as NSString)
    }

    /// Los hashes del welcome: los que faltan se piden de a uno.
    func want(_ hashes: [String]) {
        var seen = Set<String>()
        for hash in hashes where IconHash.isValid(hash) && seen.insert(hash).inserted {
            ensure(hash)
        }
    }

    func connectionChanged(connected: Bool) {
        guard connected != self.connected else { return }
        self.connected = connected
        guard !connected else { return }
        epoch += 1
        timer?.cancel()
        timer = nil
        inFlight = nil
        queue = []
        failed = []
        finishDrain()
    }

    /// Respuesta del servidor. Solo cuenta la del pedido en vuelo.
    func received(hash: String?, png: Data?, error: String?) {
        guard let hash = hash, hash == inFlight else { return }
        timer?.cancel()
        timer = nil
        inFlight = nil
        if let png = png, error == nil {
            let disk = self.disk
            let main = self.main
            let epoch = self.epoch
            io {
                let image = PNGCheck.isValid(png, hash: hash) ? IconImageStore.decode(png) : nil
                if image != nil { disk?.store(png, hash: hash) }
                main { [weak self] in self?.finishReceive(hash, image: image, epoch: epoch) }
            }
        } else {
            markFailed(hash)
        }
        pump()
    }

    func didReceiveMemoryWarning() {
        memory.removeAllObjects()
    }

    // MARK: - Cola

    /// Memoria → disco → cola (con conexión y si no falló en esta).
    private func ensure(_ hash: String) {
        guard memory.object(forKey: hash as NSString) == nil, !loading.contains(hash), inFlight != hash,
              !queue.contains(hash), !failed.contains(hash) else { return }
        guard !notOnDisk.contains(hash), let disk = disk else {
            enqueue(hash)
            return
        }
        loading.insert(hash)
        let main = self.main
        io {
            let image = disk.load(hash).flatMap(IconImageStore.decode)
            main { [weak self] in self?.finishLoad(hash, image: image) }
        }
    }

    private func finishLoad(_ hash: String, image: UIImage?) {
        loading.remove(hash)
        if let image = image {
            memory.setObject(image, forKey: hash as NSString)
            onImageReady?(hash)
        } else {
            notOnDisk.insert(hash)
            enqueue(hash)
        }
    }

    private func enqueue(_ hash: String) {
        guard connected, !failed.contains(hash), inFlight != hash, !queue.contains(hash),
              memory.object(forKey: hash as NSString) == nil else { return }
        queue.append(hash)
        pump()
    }

    /// Manda el siguiente si no hay ninguno en vuelo.
    private func pump() {
        guard connected, inFlight == nil else { return }
        guard !queue.isEmpty else {
            finishDrain()
            return
        }
        if !draining {
            draining = true
            drainStart = videoSample?()
        }
        let hash = queue.removeFirst()
        inFlight = hash
        counters.requested += 1
        requester.requestIconImage(hash: hash)
        let epoch = self.epoch
        timer = clock.schedule(after: IconImageStore.requestTimeout) { [weak self] in
            guard let self = self, self.epoch == epoch, self.inFlight == hash else { return }
            self.timer = nil
            self.inFlight = nil
            self.markFailed(hash)
            self.pump()
        }
    }

    private func finishReceive(_ hash: String, image: UIImage?, epoch: Int) {
        guard let image = image else {
            counters.failed += 1
            if epoch == self.epoch { failed.insert(hash) }
            return
        }
        counters.received += 1
        notOnDisk.remove(hash)
        memory.setObject(image, forKey: hash as NSString)
        onImageReady?(hash)
    }

    private func markFailed(_ hash: String) {
        counters.failed += 1
        failed.insert(hash)
    }

    /// La cola se vació (o se cortó la conexión): se compara con la foto del principio.
    private func finishDrain() {
        guard draining else { return }
        draining = false
        if let before = drainStart, let after = videoSample?() {
            videoDuringIcons = VideoDuringIcons(before: before, after: after)
        }
        drainStart = nil
    }

    /// Decodifica fuera del hilo principal; un PNG que UIKit no abre o que mide
    /// más de 256×256 no se dibuja.
    static func decode(_ data: Data) -> UIImage? {
        guard let image = UIImage(data: data, scale: 1),
              image.size.width <= CGFloat(PNGCheck.maxSide), image.size.height <= CGFloat(PNGCheck.maxSide) else {
            return nil
        }
        return image
    }

    // MARK: - DeckIconDelegate

    func connection(_ connection: DeckConnection, iconsDidChange state: ConnectionState) {
        if case .connected = state {
            connectionChanged(connected: true)
        } else {
            connectionChanged(connected: false)
        }
    }

    func connection(_ connection: DeckConnection, wantsIconImages hashes: [String]) {
        want(hashes)
    }

    func connection(_ connection: DeckConnection, didReceiveIconImage hash: String?, png: Data?, error: String?) {
        received(hash: hash, png: png, error: error)
    }
}

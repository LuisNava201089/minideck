import CoreVideo
import Foundation

/// Por qué se cortó el video en el iPad.
enum ScreenVideoFailure: Equatable {
    /// El frame no traía ninguna imagen o tenía forma inválida.
    case badData
    /// El decodificador rechazó el formato o un cuadro (código OSStatus).
    case decoder(Int32)
    /// Los cuadros llegan más rápido de lo que el iPad los decodifica.
    case tooSlow

    /// Texto corto para mostrar en pantalla.
    var text: String {
        switch self {
        case .badData: return "datos inválidos"
        case .decoder(let status): return "error \(status)"
        case .tooSlow: return "el iPad no alcanza a decodificar"
        }
    }
}

/// Un cuadro listo para mostrar.
struct ScreenVideoFrame {
    let image: CVPixelBuffer
    /// Reloj del servidor que venía con el cuadro.
    let serverTime: UInt32
    /// Tamaño real del video, leído del SPS.
    let width: Int
    let height: Int
}

/// Decodifica los frames 0x03 fuera del hilo principal y entrega el cuadro más nuevo.
///
/// A diferencia del JPEG, aquí no se puede saltar un cuadro suelto: todos se
/// decodifican en orden. Reglas:
/// - Hasta el primer keyframe (IDR con SPS y PPS) no se decodifica nada.
/// - Si cambian el SPS o el PPS, la sesión se recrea.
/// - Tras un fallo se avisa una vez y se ignora todo hasta el próximo keyframe.
/// - Si se juntan más de `maxQueued` frames sin decodificar, se sueltan todos
///   y se avisa: el iPad no da abasto.
/// - Hacia la pantalla, según `delivery`:
///   - `.latest`: una sola casilla; si el hilo principal no tomó el cuadro
///     anterior, el nuevo lo reemplaza (pisado).
///   - `.inOrder`: todos los cuadros, en orden, en una sola vuelta al hilo
///     principal; si se juntan más de `maxPending`, se pisan los más viejos.
///   Los pisados se cuentan en `VideoCounters.overwritten`.
final class ScreenVideoPipeline {

    static let maxQueued = 30
    /// Tope de cuadros decodificados esperando al hilo principal en `.inOrder`.
    static let maxPending = 8

    enum Delivery: Equatable {
        /// Una casilla: solo el más nuevo (modo inmediato).
        case latest
        /// Todos en orden, para el colchón de reproducción.
        case inOrder
    }

    let delivery: Delivery

    /// Se llaman a través de `deliver` (en la app: hilo principal).
    var onFrame: ((ScreenVideoFrame) -> Void)?
    var onFailure: ((ScreenVideoFailure) -> Void)?

    private let decoder: H264Decoding
    private let queue: DispatchQueue
    private let deliver: (@escaping () -> Void) -> Void
    private let lock = NSLock()
    /// Solo para el Diagnóstico; seguros entre hilos por su cuenta.
    private let counters: VideoCounters?
    /// Reloj de llegada (variación de llegada en el Diagnóstico).
    private let now: () -> TimeInterval

    // Con `lock` tomado:
    /// Frames de la generación vigente que esperan su turno.
    private var queued = 0
    /// Sube en cada reset y en cada desborde: lo encolado antes ya no vale.
    private var generation = 0
    /// Decodificados que esperan al hilo principal (uno en `.latest`).
    private var pending: [ScreenVideoFrame] = []
    private var deliveryScheduled = false

    // Solo en `queue`:
    private var sps: Data?
    private var pps: Data?
    private var size: (width: Int, height: Int)?
    private var waitingKeyframe = true

    init(decoder: H264Decoding = VTH264Decoder(),
         queue: DispatchQueue = DispatchQueue(label: "cl.cognito.minideck.screen-video", qos: .userInitiated),
         deliver: ((@escaping () -> Void) -> Void)? = nil,
         counters: VideoCounters? = nil,
         delivery: Delivery = .latest,
         now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        self.decoder = decoder
        self.counters = counters
        self.delivery = delivery
        self.now = now
        self.queue = queue
        self.deliver = deliver ?? { DispatchQueue.main.async(execute: $0) }
    }

    /// Payloads de la generación vigente que esperan decodificarse (cualquier hilo).
    var depth: Int {
        lock.lock()
        defer { lock.unlock() }
        return queued
    }

    /// El payload de un frame 0x03 recién llegado. Se puede llamar desde cualquier hilo.
    func submit(_ payload: Data) {
        let arrivedAt: TimeInterval? = counters == nil ? nil : now()
        lock.lock()
        if queued >= ScreenVideoPipeline.maxQueued {
            // Lo encolado queda sin efecto y hay que volver a empezar desde un keyframe.
            generation += 1
            queued = 0
            let now = generation
            lock.unlock()
            counters?.noteOverflow()
            queue.async { [weak self] in self?.overflowed(generation: now) }
            return
        }
        queued += 1
        let depth = queued
        let submittedIn = generation
        lock.unlock()
        counters?.noteQueued(depth)
        queue.async { [weak self] in self?.process(payload, generation: submittedIn, arrivedAt: arrivedAt) }
    }

    /// Descarta lo que esté esperando y suelta la sesión (al detener, pausar o cambiar de formato).
    func reset() {
        lock.lock()
        generation += 1
        queued = 0
        pending.removeAll()
        lock.unlock()
        queue.async { [weak self] in self?.forget() }
    }

    /// Suelta los decodificados que esperan al hilo principal sin tocar la
    /// sesión del decodificador ni la generación (aviso de memoria): el video
    /// sigue con el próximo cuadro. Devuelve cuántos soltó. Cualquier hilo.
    @discardableResult
    func dropPending() -> Int {
        lock.lock()
        let dropped = pending.count
        pending.removeAll()
        lock.unlock()
        return dropped
    }

    // MARK: - En `queue`

    private func forget() {
        decoder.invalidate()
        sps = nil
        pps = nil
        size = nil
        waitingKeyframe = true
    }

    private func overflowed(generation: Int) {
        waitingKeyframe = true
        fail(.tooSlow, generation: generation)
    }

    private func process(_ payload: Data, generation: Int, arrivedAt: TimeInterval?) {
        lock.lock()
        let stale = generation != self.generation
        // Lo de una generación anterior ya se descontó al cambiarla.
        if !stale { queued -= 1 }
        lock.unlock()
        guard !stale else { return }

        guard let unit = H264.parse(payload) else {
            if !waitingKeyframe {
                waitingKeyframe = true
                fail(.badData, generation: generation)
            }
            return
        }
        if let arrivedAt = arrivedAt {
            counters?.noteArrival(at: arrivedAt, serverTime: unit.serverTime)
        }

        if let newSps = unit.sps, let newPps = unit.pps, unit.hasIDR,
           size == nil || newSps != sps || newPps != pps {
            do {
                size = try decoder.configure(sps: newSps, pps: newPps)
                sps = newSps
                pps = newPps
            } catch {
                forget()
                fail(.decoder(ScreenVideoPipeline.status(of: error)), generation: generation)
                return
            }
        }

        // Un cuadro P sin su keyframe no se puede decodificar: se espera sin avisar.
        if waitingKeyframe && !unit.hasIDR { return }
        guard let size = size else { return }

        do {
            let image = try decoder.decode(avcc: unit.avcc)
            waitingKeyframe = false
            publish(ScreenVideoFrame(image: image, serverTime: unit.serverTime,
                                     width: size.width, height: size.height),
                    generation: generation)
        } catch {
            let wasWaiting = waitingKeyframe
            waitingKeyframe = true
            // Un keyframe que falla siempre se avisa: es lo que dispara la escalera de respaldo.
            if !wasWaiting || unit.hasIDR {
                fail(.decoder(ScreenVideoPipeline.status(of: error)), generation: generation)
            }
        }
    }

    private static func status(of error: Error) -> Int32 {
        return (error as? VideoDecodeError)?.status ?? -1
    }

    private func publish(_ frame: ScreenVideoFrame, generation: Int) {
        lock.lock()
        guard generation == self.generation else {
            lock.unlock()
            return
        }
        let limit = delivery == .latest ? 1 : ScreenVideoPipeline.maxPending
        pending.append(frame)
        let overwritten = max(0, pending.count - limit)
        if overwritten > 0 { pending.removeFirst(overwritten) }
        let schedule = !deliveryScheduled
        if schedule { deliveryScheduled = true }
        lock.unlock()
        for _ in 0..<overwritten {
            counters?.noteOverwritten()
        }
        if schedule {
            deliver { [weak self] in self?.deliverPending() }
        }
    }

    /// En el hilo principal: entrega lo pendiente en orden. Si un `onFrame`
    /// resetea (cambio de escalón o de monitor), el resto de la vuelta no sale.
    private func deliverPending() {
        lock.lock()
        let frames = pending
        pending.removeAll()
        deliveryScheduled = false
        let taken = generation
        lock.unlock()
        for frame in frames {
            lock.lock()
            let current = taken == generation
            lock.unlock()
            guard current else { return }
            counters?.noteFrameDelivered()
            onFrame?(frame)
        }
    }

    private func fail(_ failure: ScreenVideoFailure, generation: Int) {
        deliver { [weak self] in
            guard let self = self else { return }
            self.lock.lock()
            let current = generation == self.generation
            self.lock.unlock()
            if current {
                self.onFailure?(failure)
            }
        }
    }
}

/// Qué pedirle al servidor, y qué hacer cuando el decodificador falla:
/// primero se pide un keyframe (resync); si vuelve a fallar antes de un rato
/// de video sano, se baja un escalón: 1440x1080, 1280x960 y por último JPEG.
struct ScreenVideoLadder: Equatable {

    enum Step: Equatable {
        case h264(width: Int, height: Int)
        case jpeg
    }

    enum Action: Equatable {
        /// Pedir un keyframe y seguir en el mismo escalón.
        case resync
        /// Volver a pedir el espejo con este escalón.
        case restart(Step)
    }

    static let steps: [Step] = [.h264(width: 1440, height: 1080), .h264(width: 1280, height: 960), .jpeg]
    /// Cuadros seguidos sin fallos para dar por bueno un resync (2 s a 30 fps).
    static let healthyFrames = 60

    private(set) var index = 0
    private var resyncUsed = false
    private var goodFrames = 0

    var current: Step {
        return ScreenVideoLadder.steps[index]
    }

    var isAtBottom: Bool {
        return index == ScreenVideoLadder.steps.count - 1
    }

    /// Se mostró un cuadro de video.
    mutating func frameDecoded() {
        guard resyncUsed else { return }
        goodFrames += 1
        if goodFrames >= ScreenVideoLadder.healthyFrames {
            resyncUsed = false
            goodFrames = 0
        }
    }

    // MARK: - Por carga (B3b, punto 3)

    /// Escalones bajados por carga que todavía se pueden deshacer.
    private(set) var loadDrops = 0

    /// Por carga solo se baja entre escalones H.264: nunca a JPEG.
    var canLoadDown: Bool {
        guard index + 1 < ScreenVideoLadder.steps.count else { return false }
        if case .h264 = ScreenVideoLadder.steps[index + 1] { return true }
        return false
    }

    /// Solo se deshace lo bajado por carga; un escalón bajado por fallo es el piso.
    var canLoadUp: Bool {
        return loadDrops > 0 && index > 0
    }

    /// Baja un escalón por carga. nil si no se puede.
    mutating func loadDown() -> Step? {
        guard canLoadDown else { return nil }
        index += 1
        loadDrops += 1
        resyncUsed = false
        goodFrames = 0
        return current
    }

    /// Sube un escalón bajado por carga. nil si no hay.
    mutating func loadUp() -> Step? {
        guard canLoadUp else { return nil }
        index -= 1
        loadDrops -= 1
        resyncUsed = false
        goodFrames = 0
        return current
    }

    /// El decodificador falló. Devuelve qué hacer.
    mutating func failed() -> Action {
        goodFrames = 0
        if !resyncUsed {
            resyncUsed = true
            return .resync
        }
        resyncUsed = false
        if !isAtBottom { index += 1 }
        // Lo bajado por fallo no se vuelve a subir por carga.
        loadDrops = 0
        return .restart(current)
    }
}

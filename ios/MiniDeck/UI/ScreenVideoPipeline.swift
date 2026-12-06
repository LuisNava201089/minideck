import CoreVideo
import Foundation

/// Por qué se cortó el vídeo en el iPad.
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
    /// Tamaño real del vídeo, leído del SPS.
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
/// - Hacia la pantalla hay una sola casilla: si el hilo principal no tomó el
///   cuadro anterior, el nuevo lo reemplaza.
final class ScreenVideoPipeline {

    static let maxQueued = 30

    // B3b: STUB para ver las pruebas en rojo.
    enum Delivery: Equatable {
        case latest
        case inOrder
    }

    static let maxPending = 0
    let delivery: Delivery
    var depth: Int { return 0 }

    /// Se llaman a través de `deliver` (en la app: hilo principal).
    var onFrame: ((ScreenVideoFrame) -> Void)?
    var onFailure: ((ScreenVideoFailure) -> Void)?

    private let decoder: H264Decoding
    private let queue: DispatchQueue
    private let deliver: (@escaping () -> Void) -> Void
    private let lock = NSLock()
    /// Solo para el Diagnóstico; seguros entre hilos por su cuenta.
    private let counters: VideoCounters?

    // Con `lock` tomado:
    /// Frames de la generación vigente que esperan su turno.
    private var queued = 0
    /// Sube en cada reset y en cada desborde: lo encolado antes ya no vale.
    private var generation = 0
    private var latest: ScreenVideoFrame?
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
        self.queue = queue
        self.deliver = deliver ?? { DispatchQueue.main.async(execute: $0) }
    }

    /// El payload de un frame 0x03 recién llegado. Se puede llamar desde cualquier hilo.
    func submit(_ payload: Data) {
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
        queue.async { [weak self] in self?.process(payload, generation: submittedIn) }
    }

    /// Descarta lo que esté esperando y suelta la sesión (al detener, pausar o cambiar de formato).
    func reset() {
        lock.lock()
        generation += 1
        queued = 0
        latest = nil
        lock.unlock()
        queue.async { [weak self] in self?.forget() }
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

    private func process(_ payload: Data, generation: Int) {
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
        latest = frame
        let schedule = !deliveryScheduled
        if schedule { deliveryScheduled = true }
        lock.unlock()
        if schedule {
            deliver { [weak self] in self?.deliverLatest() }
        }
    }

    private func deliverLatest() {
        lock.lock()
        let frame = latest
        latest = nil
        deliveryScheduled = false
        lock.unlock()
        if let frame = frame {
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
/// de vídeo sano, se baja un escalón: 1440x1080, 1280x960 y por último JPEG.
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

    /// Se mostró un cuadro de vídeo.
    mutating func frameDecoded() {
        guard resyncUsed else { return }
        goodFrames += 1
        if goodFrames >= ScreenVideoLadder.healthyFrames {
            resyncUsed = false
            goodFrames = 0
        }
    }

    // B3b: STUB para ver las pruebas en rojo.
    var canLoadDown: Bool { return false }
    var canLoadUp: Bool { return false }
    mutating func loadDown() -> Step? { return nil }
    mutating func loadUp() -> Step? { return nil }

    /// El decodificador falló. Devuelve qué hacer.
    mutating func failed() -> Action {
        goodFrames = 0
        if !resyncUsed {
            resyncUsed = true
            return .resync
        }
        resyncUsed = false
        if !isAtBottom { index += 1 }
        return .restart(current)
    }
}

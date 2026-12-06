import Foundation
import QuartzCore

/// Late a ritmo de pantalla en el hilo principal. La sesión lo usa para sacar
/// los cuadros del colchón a ritmo parejo; las pruebas usan uno manual.
protocol FrameTicker: AnyObject {
    /// Cada latido (hilo principal).
    var onTick: (() -> Void)? { get set }
    var isRunning: Bool { get }
    func start()
    func stop()
    /// Entró un cuadro al colchón. El real no hace nada (late solo).
    func frameArrived()
}

/// CADisplayLink en el runloop principal, en modo `.common`: sigue latiendo
/// mientras se desliza entre vistas (el runloop corre en modo tracking). El
/// link retiene a un intermediario que apunta débil al ticker, así que soltar
/// el ticker lo apaga. Runloop y modo se inyectan solo para probarlos.
final class DisplayLinkTicker: FrameTicker {
    var onTick: (() -> Void)?
    /// Dónde se agrega el link (la app: el principal, en `.common`).
    let runLoop: RunLoop
    let mode: RunLoop.Mode
    private var link: CADisplayLink?

    init(runLoop: RunLoop = .main, mode: RunLoop.Mode = .common) {
        self.runLoop = runLoop
        self.mode = mode
    }

    var isRunning: Bool {
        return link != nil
    }

    func start() {
        guard link == nil else { return }
        let proxy = DisplayLinkProxy(owner: self)
        let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.fire))
        link.preferredFramesPerSecond = 60
        link.add(to: runLoop, forMode: mode)
        self.link = link
    }

    func stop() {
        link?.invalidate()
        link = nil
    }

    func frameArrived() {}

    fileprivate func fire() {
        onTick?()
    }

    deinit {
        link?.invalidate()
    }
}

private final class DisplayLinkProxy: NSObject {
    private weak var owner: DisplayLinkTicker?

    init(owner: DisplayLinkTicker) {
        self.owner = owner
    }

    @objc func fire() {
        owner?.fire()
    }
}

/// Configuración del colchón.
struct ScreenPlayoutConfig: Equatable {
    /// Retraso objetivo de la app (B3b, punto 1). Cambiarlo aquí y armar otro IPA.
    static let appTargetDelay: TimeInterval = 0.060

    /// Cuánto se retiene cada cuadro respecto de la llegada más rápida.
    var targetDelay: TimeInterval
    /// Si lo retenido abarca más que esto, se recorta hasta `targetDelay`.
    var maxBuffered: TimeInterval
    /// Tope de cuadros retenidos (memoria: ~2,3 MB cada uno a 1440×1080).
    var maxFrames: Int
    /// Ventana del ancla: sigue la deriva entre los relojes del equipo y del iPad.
    var anchorWindow: TimeInterval

    init(targetDelay: TimeInterval, maxBuffered: TimeInterval = 0.250, maxFrames: Int = 8, anchorWindow: TimeInterval = 10) {
        self.targetDelay = targetDelay
        self.maxBuffered = maxBuffered
        self.maxFrames = maxFrames
        self.anchorWindow = anchorWindow
    }
}

/// Valores con hora, para percentiles en una ventana de tiempo (p. ej. 30 s).
struct WindowedSamples {
    let window: TimeInterval
    private var samples: [(at: TimeInterval, value: Double)] = []

    init(window: TimeInterval) {
        self.window = window
    }

    mutating func add(_ value: Double, at time: TimeInterval) {
        samples.append((time, value))
        prune(time)
    }

    /// p50 y p95 por rango más cercano; nil si la ventana está vacía.
    mutating func percentiles(at now: TimeInterval) -> (p50: Double, p95: Double)? {
        prune(now)
        guard !samples.isEmpty else { return nil }
        let sorted = samples.map { $0.value }.sorted()
        return (WindowedSamples.rank(0.50, of: sorted), WindowedSamples.rank(0.95, of: sorted))
    }

    private static func rank(_ fraction: Double, of sorted: [Double]) -> Double {
        let index = Int((fraction * Double(sorted.count)).rounded(.up)) - 1
        return sorted[min(max(index, 0), sorted.count - 1)]
    }

    private mutating func prune(_ now: TimeInterval) {
        let limit = now - window
        if let keep = samples.firstIndex(where: { $0.at >= limit }) {
            if keep > 0 { samples.removeFirst(keep) }
        } else {
            samples.removeAll()
        }
    }
}

/// El colchón de reproducción (B3b, punto 1). Solo lógica: la sesión le pone
/// cuadros ya decodificados y le pide uno en cada latido.
///
/// Cada cuadro tiene su hora en el reloj del servidor. El ancla es el menor
/// (llegada − hora del servidor) de los últimos `anchorWindow` segundos: la
/// llegada más rápida. Un cuadro sale cuando `hora + ancla + targetDelay` ya
/// pasó, a lo más uno por latido y en orden: los atrasados se ponen al día al
/// doble de ritmo (60 Hz contra 30 fps) sin saltarse ninguno.
/// - Vacío: no sale nada (la pantalla conserva el último) y se cuenta un vacío.
/// - Demasiado retenido: se sueltan los más viejos hasta volver al objetivo.
///   Son imágenes ya decodificadas: el decodificador no se entera.
struct ScreenPlayoutBuffer<Item> {
    struct Released {
        let item: Item
        /// Desde que entró al colchón hasta que salió.
        let waited: TimeInterval
    }

    private struct Entry {
        let item: Item
        /// Segundos en la línea de tiempo del servidor (sin la vuelta del UInt32).
        let media: TimeInterval
        let arrivedAt: TimeInterval
    }

    /// Un salto mayor en el reloj del servidor es otra línea de tiempo.
    private static var maxGap: TimeInterval { return 2 }
    private static var tolerance: TimeInterval { return 1e-9 }

    let config: ScreenPlayoutConfig
    /// Veces que se vació mientras se esperaba el siguiente cuadro.
    private(set) var underruns = 0
    /// Cuadros soltados sin mostrar por exceso.
    private(set) var trimmed = 0

    private var entries: [Entry] = []
    private var lastServerTime: UInt32?
    private var lastMedia: TimeInterval = 0
    private var frameInterval: TimeInterval = 1.0 / 30
    /// (llegada, llegada − media) con desvíos crecientes: el primero es el mínimo.
    private var anchors: [(at: TimeInterval, offset: TimeInterval)] = []
    private var lastReleaseAt: TimeInterval?
    private var starving = false

    init(config: ScreenPlayoutConfig) {
        self.config = config
    }

    var count: Int {
        return entries.count
    }

    var newest: Item? {
        return entries.last?.item
    }

    /// Entra un cuadro. Devuelve cuántos se soltaron por exceso.
    @discardableResult
    mutating func push(_ item: Item, serverTime: UInt32, at now: TimeInterval) -> Int {
        let media = mediaTime(for: serverTime)
        let offset = now - media
        while let last = anchors.last, last.offset >= offset {
            anchors.removeLast()
        }
        anchors.append((now, offset))
        entries.append(Entry(item: item, media: media, arrivedAt: now))

        guard entries.count > config.maxFrames || span > config.maxBuffered else { return 0 }
        var dropped = 0
        while entries.count > 1 && (entries.count > config.maxFrames || span > config.targetDelay + ScreenPlayoutBuffer.tolerance) {
            entries.removeFirst()
            dropped += 1
        }
        trimmed += dropped
        return dropped
    }

    /// El cuadro que toca ahora, si hay.
    mutating func pop(at now: TimeInterval) -> Released? {
        pruneAnchors(now)
        guard let first = entries.first else {
            if !starving, let last = lastReleaseAt, now - last > frameInterval * 1.5 {
                starving = true
                underruns += 1
            }
            return nil
        }
        let anchor = anchors.first?.offset ?? (first.arrivedAt - first.media)
        let due = first.media + anchor + config.targetDelay
        guard due <= now + ScreenPlayoutBuffer.tolerance else { return nil }
        entries.removeFirst()
        lastReleaseAt = now
        starving = false
        return Released(item: first.item, waited: now - first.arrivedAt)
    }

    /// Olvida todo menos los contadores (cambio de monitor, de escalón, detener).
    mutating func reset() {
        entries.removeAll()
        anchors.removeAll()
        lastServerTime = nil
        lastMedia = 0
        lastReleaseAt = nil
        starving = false
    }

    /// Deja solo los `keep` más nuevos. Devuelve cuántos soltó.
    @discardableResult
    mutating func trim(keepingLast keep: Int) -> Int {
        let drop = max(0, entries.count - max(keep, 0))
        if drop > 0 {
            entries.removeFirst(drop)
            trimmed += drop
        }
        return drop
    }

    private var span: TimeInterval {
        guard let first = entries.first, let last = entries.last else { return 0 }
        return last.media - first.media
    }

    private mutating func mediaTime(for serverTime: UInt32) -> TimeInterval {
        defer { lastServerTime = serverTime }
        guard let previous = lastServerTime else {
            lastMedia = 0
            return 0
        }
        let delta = TimeInterval(Int32(bitPattern: serverTime &- previous)) / 1000
        if delta < 0 || delta > ScreenPlayoutBuffer.maxGap {
            // El reloj del servidor saltó: nueva línea de tiempo y ancla nueva.
            anchors.removeAll()
            lastMedia += frameInterval
        } else {
            if delta > 0 {
                frameInterval = frameInterval * 0.9 + delta * 0.1
            }
            lastMedia += delta
        }
        return lastMedia
    }

    private mutating func pruneAnchors(_ now: TimeInterval) {
        let limit = now - config.anchorWindow
        var drop = 0
        while anchors.count - drop > 1 && anchors[drop].at < limit {
            drop += 1
        }
        if drop > 0 { anchors.removeFirst(drop) }
    }
}

/// Bajar o subir de escalón por carga (B3b, punto 3), mirando la cola de
/// espera del pipeline (antes del desborde de `ScreenVideoPipeline.maxQueued`).
/// - Cola ≥ `highDepth` durante `sustain` seguidos → bajar.
/// - Cola < `lowDepth` (sin fallos ni desbordes) durante `stableNeeded` → subir.
/// - Histéresis: si vuelve a bajar antes de `relapseWindow` (10 min) desde que
///   subió, la espera para subir se duplica (60 → 120 → 240 → 480, tope
///   `maxStablePeriod`). Una carga al límite queda en una subida cada 10 min.
/// - La espera vuelve a `stablePeriod` solo tras `relapseWindow` sin bajar
///   desde la última subida.
struct ScreenLoadGovernor: Equatable {
    static let highDepth = 12
    static let lowDepth = 4
    static let sustain: TimeInterval = 1.5
    static let stablePeriod: TimeInterval = 60
    static let relapseWindow: TimeInterval = 600
    static let maxStablePeriod: TimeInterval = 600

    enum Decision: Equatable {
        case stay
        case down
        case up
    }

    private static var tolerance: TimeInterval { return 1e-9 }

    /// Lo que hay que esperar tranquilo para subir (crece con las recaídas).
    private(set) var stableNeeded: TimeInterval = ScreenLoadGovernor.stablePeriod
    private var highSince: TimeInterval?
    private var calmSince: TimeInterval?
    private var lastUpAt: TimeInterval?

    mutating func sample(depth: Int, at now: TimeInterval, canGoDown: Bool, canGoUp: Bool) -> Decision {
        if let up = lastUpAt, now - up >= ScreenLoadGovernor.relapseWindow - ScreenLoadGovernor.tolerance {
            // 10 min estables desde la última subida: ya no hay recaída posible.
            stableNeeded = ScreenLoadGovernor.stablePeriod
            lastUpAt = nil
        }
        if depth >= ScreenLoadGovernor.highDepth {
            calmSince = nil
            let since = highSince ?? now
            highSince = since
            guard canGoDown, now - since >= ScreenLoadGovernor.sustain - ScreenLoadGovernor.tolerance else { return .stay }
            highSince = nil
            if let up = lastUpAt, now - up < ScreenLoadGovernor.relapseWindow {
                stableNeeded = min(stableNeeded * 2, ScreenLoadGovernor.maxStablePeriod)
            }
            lastUpAt = nil
            return .down
        }
        highSince = nil
        guard depth < ScreenLoadGovernor.lowDepth else {
            calmSince = nil
            return .stay
        }
        let since = calmSince ?? now
        calmSince = since
        guard canGoUp, now - since >= stableNeeded - ScreenLoadGovernor.tolerance else { return .stay }
        calmSince = nil
        lastUpAt = now
        return .up
    }

    /// Un fallo del decodificador o un desborde: la calma vuelve a contar.
    mutating func disturbed() {
        calmSince = nil
    }

    /// El video dejó de correr: las ventanas a medias no valen.
    mutating func interrupted() {
        highSince = nil
        calmSince = nil
    }
}

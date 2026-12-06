import Foundation
@testable import MiniDeck

/// Ticker manual para las pruebas del colchón. `fire()` late solo si está
/// corriendo, como el CADisplayLink real. Con `beatsOnEachFrame` late solo en
/// cuanto llega un cuadro al colchón (modo heredado: las pruebas existentes
/// corren con el colchón activo sin tener que dar ticks a mano).
final class FakeTicker: FrameTicker {
    var onTick: (() -> Void)?
    private(set) var isRunning = false
    private(set) var starts = 0
    private(set) var stops = 0
    let beatsOnEachFrame: Bool

    init(beatsOnEachFrame: Bool = false) {
        self.beatsOnEachFrame = beatsOnEachFrame
    }

    func start() {
        isRunning = true
        starts += 1
    }

    func stop() {
        isRunning = false
        stops += 1
    }

    func frameArrived() {
        if beatsOnEachFrame && isRunning {
            onTick?()
        }
    }

    /// Un latido de pantalla; no hace nada si el ticker está pausado.
    func fire() {
        if isRunning {
            onTick?()
        }
    }
}

/// Reloj de segundos que la prueba mueve a mano (para `now` inyectables).
final class PlayoutClockBox {
    var now: TimeInterval = 0
}

/// Milisegundos del servidor del cuadro `k` a 30 fps.
func playoutMs(_ k: Int) -> UInt32 {
    return UInt32((Double(k) * 1000 / 30).rounded())
}

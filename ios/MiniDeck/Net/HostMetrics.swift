import Foundation

/// Un mensaje `metrics` del servidor (ver server/README.md, Protocolo). Todo
/// campo puede ser nil = no disponible en ese equipo o en ese momento; la vista
/// muestra "—" y nunca un 0 inventado.
///
/// Lo que viene mal (otro tipo, un Bool, fuera de rango) se toma como nil solo en
/// ese campo: un mensaje raro nunca tira la vista entera.
struct HostMetrics: Equatable {
    struct Disk: Equatable {
        var name: String
        var usedPct: Double?
        var totalMiB: Double?
    }

    struct Mirror: Equatable {
        var live: Bool?
        var fps: Double?
        /// "jpeg" o "h264".
        var encoder: String?
    }

    var host: String? = nil
    /// % total, 0–100.
    var cpu: Double? = nil
    /// °C (el servidor todavía no la mide).
    var cpuTemp: Double? = nil
    /// MiB.
    var ramUsed: Double? = nil
    var ramTotal: Double? = nil
    var gpu: Double? = nil
    var gpuTemp: Double? = nil
    var gpuName: String? = nil
    /// W.
    var gpuPower: Double? = nil
    var vramUsed: Double? = nil
    var vramTotal: Double? = nil
    var disks: [Disk]? = nil
    /// Bytes por segundo.
    var netRx: Double? = nil
    var netTx: Double? = nil
    var mirror: Mirror? = nil

    static let maxDisks = 8
    static let maxDiskName = 32
    static let maxText = 64

    private static let percentRange: ClosedRange<Double> = 0...100
    private static let temperatureRange: ClosedRange<Double> = -40...150
    private static let powerRange: ClosedRange<Double> = 0...5_000
    /// Hasta ~1 PB en MiB.
    private static let mibRange: ClosedRange<Double> = 0...1_000_000_000
    private static let rateRange: ClosedRange<Double> = 0...1_000_000_000_000
    private static let fpsRange: ClosedRange<Double> = 0...1_000

    static func parse(_ dict: [String: Any]) -> HostMetrics {
        var m = HostMetrics()
        m.host = text(dict["host"], max: maxText)
        m.cpu = number(dict["cpu"], in: percentRange)
        m.cpuTemp = number(dict["cpuTemp"], in: temperatureRange)
        (m.ramUsed, m.ramTotal) = pair(used: number(dict["ramUsed"], in: mibRange),
                                       total: number(dict["ramTotal"], in: mibRange))
        m.gpu = number(dict["gpu"], in: percentRange)
        m.gpuTemp = number(dict["gpuTemp"], in: temperatureRange)
        m.gpuName = text(dict["gpuName"], max: maxText)
        m.gpuPower = number(dict["gpuPower"], in: powerRange)
        (m.vramUsed, m.vramTotal) = pair(used: number(dict["vramUsed"], in: mibRange),
                                         total: number(dict["vramTotal"], in: mibRange))
        m.disks = disks(dict["disks"])
        m.netRx = number(dict["netRx"], in: rateRange)
        m.netTx = number(dict["netTx"], in: rateRange)
        m.mirror = mirror(dict["mirror"])
        return m
    }

    /// Número de JSON dentro del rango; un Bool, un texto o NaN no cuentan.
    private static func number(_ value: Any?, in range: ClosedRange<Double>) -> Double? {
        guard let number = value as? NSNumber, Messages.strictBool(value) == nil else { return nil }
        let double = number.doubleValue
        guard double.isFinite, range.contains(double) else { return nil }
        return double
    }

    private static func text(_ value: Any?, max: Int) -> String? {
        guard let string = value as? String, !string.isEmpty else { return nil }
        return String(string.prefix(max))
    }

    /// Usada mayor que total no tiene sentido: los dos fuera.
    private static func pair(used: Double?, total: Double?) -> (Double?, Double?) {
        if let used = used, let total = total, used > total { return (nil, nil) }
        return (used, total)
    }

    private static func disks(_ value: Any?) -> [Disk]? {
        var list: [Disk] = []
        for item in value as? [Any] ?? [] {
            guard list.count < maxDisks, let d = item as? [String: Any],
                  let name = text(d["name"], max: maxDiskName) else { continue }
            list.append(Disk(name: name, usedPct: number(d["usedPct"], in: percentRange),
                             totalMiB: number(d["total"], in: mibRange)))
        }
        return list.isEmpty ? nil : list
    }

    private static func mirror(_ value: Any?) -> Mirror? {
        guard let d = value as? [String: Any] else { return nil }
        let encoder = (d["encoder"] as? String).flatMap { ["jpeg", "h264"].contains($0) ? $0 : nil }
        let result = Mirror(live: Messages.strictBool(d["live"]), fps: number(d["fps"], in: fpsRange), encoder: encoder)
        return result.live == nil && result.fps == nil && result.encoder == nil ? nil : result
    }
}

import Foundation

/// Un mensaje `metrics` del servidor. Todo campo puede ser nil (= no disponible).
struct HostMetrics: Equatable {
    struct Disk: Equatable {
        var name: String
        var usedPct: Double?
        var totalMiB: Double?
    }

    struct Mirror: Equatable {
        var live: Bool?
        var fps: Double?
        var encoder: String?
    }

    var host: String? = nil
    var cpu: Double? = nil
    var cpuTemp: Double? = nil
    var ramUsed: Double? = nil
    var ramTotal: Double? = nil
    var gpu: Double? = nil
    var gpuTemp: Double? = nil
    var gpuName: String? = nil
    var gpuPower: Double? = nil
    var vramUsed: Double? = nil
    var vramTotal: Double? = nil
    var disks: [Disk]? = nil
    var netRx: Double? = nil
    var netTx: Double? = nil
    var mirror: Mirror? = nil

    static let maxDisks = 8
    static let maxDiskName = 32
    static let maxText = 64

    static func parse(_ dict: [String: Any]) -> HostMetrics {
        return HostMetrics()
    }
}

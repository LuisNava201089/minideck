import Foundation

struct MetricsRow: Equatable {
    let label: String
    let value: String
}

/// Una tarjeta de la vista Métricas, ya con el texto listo para mostrar.
struct MetricsCard: Equatable {
    enum Kind: Equatable {
        case header, cpu, gpu, memory, network, disks, mirror
    }

    let kind: Kind
    let title: String
    var subtitle: String? = nil
    let rows: [MetricsRow]
}

enum MetricsCards {
    static let dash = "—"
    static let refreshText = ""

    static func make(_ metrics: HostMetrics) -> [MetricsCard] {
        return []
    }

    static func percent(_ value: Double?) -> String { return "" }
    static func mib(_ value: Double?) -> String { return "" }
    static func rate(_ bytesPerSecond: Double?) -> String { return "" }
    static func temperature(_ value: Double?) -> String { return "" }
    static func watts(_ value: Double?) -> String { return "" }
}

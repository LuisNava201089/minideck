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

/// De `HostMetrics` a tarjetas (opción A): Encabezado, CPU, GPU, Memoria, Red,
/// Discos y Espejo. Un campo nil se muestra "—"; una tarjeta con todos sus
/// campos nil no aparece. El Encabezado siempre está.
enum MetricsCards {
    static let dash = "—"
    static let refreshText = "se actualiza cada 2 s"

    static func make(_ m: HostMetrics) -> [MetricsCard] {
        var cards = [MetricsCard(kind: .header, title: "Equipo", subtitle: refreshText,
                                 rows: [MetricsRow(label: "Equipo", value: m.host ?? dash)])]

        if any(m.cpu, m.cpuTemp) {
            cards.append(MetricsCard(kind: .cpu, title: "CPU", rows: [
                MetricsRow(label: "Uso", value: percent(m.cpu)),
                MetricsRow(label: "Temperatura", value: temperature(m.cpuTemp))
            ]))
        }

        if any(m.gpu, m.gpuTemp, m.gpuPower, m.vramUsed, m.vramTotal) || m.gpuName != nil {
            // La cifra grande ("Uso") va primero en cada tarjeta.
            cards.append(MetricsCard(kind: .gpu, title: "GPU", rows: [
                MetricsRow(label: "Uso", value: percent(m.gpu)),
                MetricsRow(label: "Nombre", value: m.gpuName ?? dash),
                MetricsRow(label: "Temperatura", value: temperature(m.gpuTemp)),
                MetricsRow(label: "VRAM", value: usedOf(m.vramUsed, m.vramTotal)),
                MetricsRow(label: "Consumo", value: watts(m.gpuPower))
            ]))
        }

        if any(m.ramUsed, m.ramTotal) {
            var share: Double?
            if let used = m.ramUsed, let total = m.ramTotal, total > 0 { share = used / total * 100 }
            cards.append(MetricsCard(kind: .memory, title: "Memoria", rows: [
                MetricsRow(label: "Uso", value: percent(share)),
                MetricsRow(label: "Usada", value: usedOf(m.ramUsed, m.ramTotal))
            ]))
        }

        if any(m.netRx, m.netTx) {
            cards.append(MetricsCard(kind: .network, title: "Red", rows: [
                MetricsRow(label: "Bajada", value: rate(m.netRx)),
                MetricsRow(label: "Subida", value: rate(m.netTx))
            ]))
        }

        if let disks = m.disks, !disks.isEmpty {
            cards.append(MetricsCard(kind: .disks, title: "Discos", rows: disks.map { disk in
                let value: String
                if disk.usedPct == nil && disk.totalMiB == nil {
                    value = dash
                } else {
                    value = "\(percent(disk.usedPct)) de \(mib(disk.totalMiB))"
                }
                return MetricsRow(label: disk.name, value: value)
            }))
        }

        if let mirror = m.mirror {
            let state: String
            switch mirror.live {
            case .some(true): state = "En vivo"
            case .some(false): state = "Apagado"
            case .none: state = dash
            }
            let encoder: String
            switch mirror.encoder {
            case "h264"?: encoder = "H.264"
            case "jpeg"?: encoder = "JPEG"
            default: encoder = dash
            }
            cards.append(MetricsCard(kind: .mirror, title: "Espejo", rows: [
                MetricsRow(label: "Estado", value: state),
                MetricsRow(label: "Cuadros", value: mirror.fps.map { "\(decimal($0)) fps" } ?? dash),
                MetricsRow(label: "Codificador", value: encoder)
            ]))
        }
        return cards
    }

    static func percent(_ value: Double?) -> String {
        return value.map { "\(decimal($0)) %" } ?? dash
    }

    /// MiB a MB, GB o TB (base 1024).
    static func mib(_ value: Double?) -> String {
        guard let value = value else { return dash }
        if value >= 1024 * 1024 { return "\(decimal(value / (1024 * 1024))) TB" }
        if value >= 1024 { return "\(decimal(value / 1024)) GB" }
        return String(format: "%.0f MB", value)
    }

    /// Bytes por segundo a B/s, KB/s o MB/s (base 1000, como la red).
    static func rate(_ bytesPerSecond: Double?) -> String {
        guard let value = bytesPerSecond else { return dash }
        if value >= 1_000_000 { return "\(decimal(value / 1_000_000)) MB/s" }
        if value >= 1_000 { return "\(decimal(value / 1_000)) KB/s" }
        return String(format: "%.0f B/s", value)
    }

    static func temperature(_ value: Double?) -> String {
        return value.map { String(format: "%.0f °C", $0) } ?? dash
    }

    static func watts(_ value: Double?) -> String {
        return value.map { "\(decimal($0)) W" } ?? dash
    }

    /// "8,0 GB de 16,0 GB"; con un lado nil, "—" en ese lado.
    private static func usedOf(_ used: Double?, _ total: Double?) -> String {
        if used == nil && total == nil { return dash }
        return "\(mib(used)) de \(mib(total))"
    }

    /// Un decimal con coma.
    private static func decimal(_ value: Double) -> String {
        return String(format: "%.1f", value).replacingOccurrences(of: ".", with: ",")
    }

    private static func any(_ values: Double?...) -> Bool {
        return values.contains { $0 != nil }
    }
}

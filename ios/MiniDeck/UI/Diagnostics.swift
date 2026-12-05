import UIKit

/// Datos del sistema para el Diagnóstico. ESQUELETO: se completa en el commit siguiente.
struct SystemSnapshot {
    var appVersion: String
    var build: String
    var iosVersion: String
    var model: String
    var uptime: TimeInterval
    var memoryMB: Double?
    var maxMemoryMB: Double?
    var cpuPercent: Double?
    var thermal: String
}

enum DiagnosticsReport {
    static func text(system: SystemSnapshot, session: ScreenSession, stats: AppStats,
                     store: DeviceStore, tokens: TokenStore, idle: IdleTimerController, launchedAt: Date) -> String {
        return ""
    }
}

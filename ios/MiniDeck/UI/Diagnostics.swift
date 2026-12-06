import UIKit

/// Datos del sistema para el Diagnóstico (plan, sección 7).
struct SystemSnapshot {
    var appVersion: String
    var build: String
    var iosVersion: String
    var model: String
    /// Segundos desde que se abrió la app.
    var uptime: TimeInterval
    var memoryMB: Double?
    var maxMemoryMB: Double?
    var cpuPercent: Double?
    var thermal: String

    /// Lee el sistema ahora y anota la memoria en `stats` (para la máxima).
    static func current(launchedAt: Date, stats: AppStats) -> SystemSnapshot {
        let info = Bundle.main.infoDictionary
        let memory = SystemProbe.footprintBytes()
        if let bytes = memory { stats.noteMemory(bytes) }
        let max = stats.maxMemoryBytes
        return SystemSnapshot(appVersion: info?["CFBundleShortVersionString"] as? String ?? "?",
                              build: info?["CFBundleVersion"] as? String ?? "?",
                              iosVersion: UIDevice.current.systemVersion,
                              model: SystemProbe.model(),
                              uptime: Date().timeIntervalSince(launchedAt),
                              memoryMB: memory.map { Double($0) / 1_048_576 },
                              maxMemoryMB: max > 0 ? Double(max) / 1_048_576 : nil,
                              cpuPercent: SystemProbe.cpuPercent(),
                              thermal: SystemProbe.thermalText())
    }
}

/// El texto de Ajustes > Diagnóstico. Nunca lleva el host, la IP, el puerto,
/// el nombre del equipo ni el token: solo si el elegido tiene token.
enum DiagnosticsReport {
    static func text(system: SystemSnapshot, session: ScreenSession, stats: AppStats,
                     store: DeviceStore, tokens: TokenStore, idle: IdleTimerController, launchedAt: Date,
                     counters: VideoCounters = VideoCounters(), icons: IconImageStore? = nil) -> String {
        let video = session.stats
        var lines: [String] = []

        lines.append("Sistema")
        lines.append("  MiniDeck \(system.appVersion) (\(system.build)) · iOS \(system.iosVersion) · \(system.model)")
        lines.append("  app abierta hace: \(duration(system.uptime))")
        lines.append("  memoria: \(megabytes(system.memoryMB)) · máxima: \(megabytes(system.maxMemoryMB)) · avisos: \(video.memoryWarnings)")
        lines.append("  CPU de la app: \(system.cpuPercent.map { String(format: "%.0f %%", $0) } ?? "—") · estado térmico: \(system.thermal)")

        lines.append("")
        lines.append("Video")
        lines.append("  estado: \(modeText(session.mode))")
        lines.append("  indicador: \(session.indicatorText().trimmingCharacters(in: .whitespaces))")
        lines.append("  cuadros decodificados: \(video.framesDecoded) · mostrados: \(video.framesShown) · fuera de vista: \(video.framesOffscreen)")
        lines.append("  fps decodificados: \(Int(session.decodedFps.rounded())) · mostrados: \(Int(session.shownFps.rounded()))")
        lines.append("  cuadros pisados en la entrega: \(counters.overwritten) · soltados del colchón: \(video.framesDropped)")
        lines.append("  colchón: \(bufferText(session))")
        lines.append("  variación de llegada (30 s): \(percentText(counters.arrivalJitter))")
        lines.append("  fallos del decodificador: \(video.decoderFailures) · resyncs: \(video.resyncs) · escalones bajados: \(video.ladderDrops)")
        lines.append("  último fallo del decodificador: \(session.lastDecoderError ?? "—")")
        lines.append("  escalón: \(stepText(session.ladder.current))")
        lines.append("  escalones automáticos: bajadas \(video.loadDrops) · subidas \(video.loadRaises) · espera para subir: \(Int(session.loadWait)) s")
        lines.append("  último aviso: \(session.notice ?? "—")")
        lines.append("  latencia: \(session.latencyMs.map { "~\(Int($0.rounded())) ms" } ?? "—")")
        lines.append("  cola máxima: \(counters.maxQueued) · desbordes: \(counters.overflows)")

        lines.append("")
        lines.append("Segundo plano")
        lines.append("  ciclos: \(video.backgroundCycles) · reanudaciones: \(video.resumes) · canceladas: \(video.resumesCancelled)")
        lines.append("  última reanudación: \(resumeText(counters.lastResume))")

        lines.append("")
        lines.append("Gesto")
        lines.append("  toques entregados: \(stats.tapsDelivered) · cancelados por el paginado: \(stats.tapsCancelled)")
        lines.append("  cambios de vista por deslizar: \(stats.swipeChanges) · por la barra: \(stats.barChanges)")

        lines.append("")
        lines.append("Conexión")
        lines.append("  estado: \(connectionText(stats.connectionState)) · reconexiones: \(stats.reconnects)")
        lines.append("  último motivo: \(stats.lastReason ?? "—")")

        lines.append("")
        lines.append("Emparejamiento")
        let hasToken = store.selectedID.map { tokens.token(for: $0).map { !$0.isEmpty } ?? false } ?? false
        lines.append("  equipos: \(store.devices.count) · token del elegido: \(hasToken ? "sí" : "no")")

        lines.append("")
        lines.append("Íconos")
        let iconCounters = icons?.counters ?? IconImageStore.Counters()
        lines.append("  pedidos: \(iconCounters.requested) · recibidos: \(iconCounters.received) · fallidos: \(iconCounters.failed)")
        lines.append("  cola máxima del video mientras se bajaban íconos: \(icons?.videoDuringIcons?.text ?? "—")")

        lines.append("")
        lines.append("Pantalla encendida")
        lines.append("  " + IdleDiagnostics.text(isDisabled: idle.currentValue, launchedAt: launchedAt,
                                                 revertCount: idle.revertCount, lastRevert: idle.lastRevert))
        return lines.joined(separator: "\n")
    }

    /// "objetivo 60 ms · real p50 62 ms · p95 80 ms · vacíos 3", o "apagado".
    private static func bufferText(_ session: ScreenSession) -> String {
        guard let config = session.playoutConfig else { return "apagado" }
        let target = Int((config.targetDelay * 1000).rounded())
        return "objetivo \(target) ms · real \(percentText(session.bufferDelay)) · vacíos \(session.stats.underruns)"
    }

    private static func percentText(_ value: (p50: Double, p95: Double)?) -> String {
        guard let value = value else { return "—" }
        return "p50 \(Int(value.p50.rounded())) ms · p95 \(Int(value.p95.rounded())) ms"
    }

    private static func resumeText(_ result: VideoCounters.ResumeResult?) -> String {
        switch result {
        case .none: return "—"
        case .some(.firstFrame(let ms)): return "\(ms) ms hasta el primer cuadro"
        case .some(.cancelled(let reason)): return "cancelada" + (reason.map { " (\($0))" } ?? "")
        }
    }

    private static func duration(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds))
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        return hours > 0 ? "\(hours) h \(minutes) min" : "\(minutes) min \(total % 60) s"
    }

    private static func megabytes(_ value: Double?) -> String {
        return value.map { String(format: "%.1f MB", $0) } ?? "—"
    }

    private static func modeText(_ mode: ScreenSession.Mode) -> String {
        switch mode {
        case .stopped: return "detenido"
        case .running: return "en vivo"
        case .paused: return "en pausa"
        case .suspended: return "suspendido (segundo plano)"
        }
    }

    private static func stepText(_ step: ScreenVideoLadder.Step) -> String {
        switch step {
        case .h264(let width, let height): return "H.264 \(width)×\(height)"
        case .jpeg: return "JPEG"
        }
    }

    /// Sin el host: `.connected(host:)` dice solo "conectado".
    private static func connectionText(_ state: ConnectionState) -> String {
        switch state {
        case .idle: return "sin equipo"
        case .missingToken: return "falta el token"
        case .connecting: return "conectando"
        case .handshaking: return "autenticando"
        case .connected: return "conectado"
        case .waitingRetry(let seconds, _): return "reintento en \(seconds) s"
        case .disconnected: return "desconectado"
        case .paused: return "en pausa"
        case .authRejected: return "emparejamiento rechazado"
        }
    }
}

/// Lecturas del sistema con APIs de Mach y UIKit disponibles en iOS 12.
enum SystemProbe {
    /// Memoria de la app (phys_footprint, lo que mira iOS para matarla).
    static func footprintBytes() -> UInt64? {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) { pointer -> kern_return_t in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { raw in
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), raw, &count)
            }
        }
        guard result == KERN_SUCCESS else { return nil }
        return info.phys_footprint
    }

    /// CPU de la app: suma de los hilos no ociosos, en % de un núcleo.
    static func cpuPercent() -> Double? {
        var threadList: thread_act_array_t?
        var threadCount = mach_msg_type_number_t(0)
        guard task_threads(mach_task_self_, &threadList, &threadCount) == KERN_SUCCESS,
              let threads = threadList else { return nil }
        defer {
            let size = vm_size_t(Int(threadCount) * MemoryLayout<thread_t>.stride)
            vm_deallocate(mach_task_self_, vm_address_t(UInt(bitPattern: threads)), size)
        }
        var total = 0.0
        for index in 0..<Int(threadCount) {
            var info = thread_basic_info()
            var count = mach_msg_type_number_t(MemoryLayout<thread_basic_info>.size / MemoryLayout<integer_t>.size)
            let result = withUnsafeMutablePointer(to: &info) { pointer -> kern_return_t in
                pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { raw in
                    thread_info(threads[index], thread_flavor_t(THREAD_BASIC_INFO), raw, &count)
                }
            }
            guard result == KERN_SUCCESS, info.flags & TH_FLAGS_IDLE == 0 else { continue }
            total += Double(info.cpu_usage) / Double(TH_USAGE_SCALE) * 100
        }
        return total
    }

    /// Identificador del modelo, p. ej. "iPad4,4".
    static func model() -> String {
        var system = utsname()
        uname(&system)
        let bytes = Mirror(reflecting: system.machine).children
            .compactMap { $0.value as? Int8 }
            .prefix { $0 != 0 }
            .map { UInt8(bitPattern: $0) }
        return String(decoding: bytes, as: UTF8.self)
    }

    static func thermalText() -> String {
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: return "normal"
        case .fair: return "templado"
        case .serious: return "alto"
        case .critical: return "crítico"
        @unknown default: return "?"
        }
    }
}

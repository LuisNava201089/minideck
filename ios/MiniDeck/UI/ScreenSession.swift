import UIKit

// ESQUELETO (commit de pruebas): la API existe para que las pruebas compilen
// y fallen por aserción. Todavía no hace nada.

/// Un cuadro listo para mostrar: JPEG o vídeo.
enum ScreenFrame {
    case jpeg(UIImage)
    case video(ScreenVideoFrame)
}

/// La vista de Pantalla. Se engancha con referencia débil.
protocol ScreenSessionObserver: AnyObject {
    func screenSessionDidChange(_ session: ScreenSession)
    func screenSession(_ session: ScreenSession, show frame: ScreenFrame)
    func screenSessionDidHalt(_ session: ScreenSession)
    func screenSessionWantsControls(_ session: ScreenSession)
}

final class ScreenSession: DeckScreenDelegate {

    enum Mode: Equatable {
        case stopped
        case running
        case paused
        case suspended
    }

    static let idleText = "Toca Iniciar para ver la pantalla del equipo"
    static let lostText = "Se perdió la conexión con el equipo"
    static let resumeTimeout: TimeInterval = 60
    static let maxLatencyMs: Double = 5000

    let connection: DeckConnection

    private(set) var mode: Mode = .stopped
    private(set) var monitors: [ScreenMonitor] = []
    private(set) var notice: String?
    private(set) var shownCodec: ScreenCodec?
    private(set) var shownSize: (width: Int, height: Int)?
    private(set) var latencyMs: Double?
    private(set) var message: String? = ScreenSession.idleText
    private(set) var lastFrame: ScreenFrame?
    private(set) var connected = false
    private(set) var refreshing = false
    var selectedMonitor: Int { return 0 }

    init(connection: DeckConnection,
         clock: Clock = DispatchClock(queue: .main),
         decoder: ScreenDecoder = ScreenDecoder(),
         pipeline: ScreenVideoPipeline = ScreenVideoPipeline()) {
        self.connection = connection
    }

    func attach(_ observer: ScreenSessionObserver) {}
    func detach(_ observer: ScreenSessionObserver) {}
    @discardableResult func start() -> Bool { return false }
    @discardableResult func pause() -> Bool { return false }
    func stop() {}
    func selectMonitor(position: Int) {}
    @discardableResult func refreshMonitors() -> Bool { return false }
    func enterBackground() {}
    func enterForeground() {}
    func didReceiveMemoryWarning() {}
    func indicatorText() -> String { return "" }

    func connection(_ connection: DeckConnection, screenDidChange state: ConnectionState) {}
    func connection(_ connection: DeckConnection, didReceive monitors: [ScreenMonitor], error: String?) {}
    func connection(_ connection: DeckConnection, didReceive screen: ScreenState) {}
    func connection(_ connection: DeckConnection, didEstimateServerClockOffset offsetMs: Double) {}
    func connection(_ connection: DeckConnection, didChangeTarget target: ConnectionTarget?) {}
}

extension ScreenViewController {
    /// ESQUELETO: la vista todavía no se engancha a la sesión.
    convenience init(session: ScreenSession, diagnostics: @escaping () -> String, clock: Clock) {
        self.init(connection: session.connection, diagnostics: diagnostics, clock: clock)
    }
}

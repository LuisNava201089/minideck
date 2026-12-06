import XCTest
import UIKit
@testable import MiniDeck

/// Capturas a 1024×768 para revisar el diseño sin el iPad. En CI van al artifact
/// (carpeta de MINIDECK_SHOTS); en local, a la carpeta temporal.
final class ScreenshotTests: XCTestCase {
    private let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 1024, height: 768))

    private func save(_ controller: UIViewController, _ name: String) throws {
        window.rootViewController = controller
        window.isHidden = false
        controller.view.layoutIfNeeded()
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { context in
            window.layer.render(in: context.cgContext)
        }
        let env = ProcessInfo.processInfo.environment["MINIDECK_SHOTS"] ?? ""
        let folder = URL(fileURLWithPath: env.isEmpty ? NSTemporaryDirectory() + "minideck-shots" : env)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try XCTUnwrap(image.pngData()).write(to: folder.appendingPathComponent(name + ".png"))
        XCTAssertEqual(image.size, CGSize(width: 1024, height: 768))
    }

    func testCaptureDeckScreenMetricsAndSettings() throws {
        let defaults = UserDefaults(suiteName: "test.shots")!
        let store = DeviceStore(defaults: defaults)
        let device = Device(id: UUID(), name: "Equipo de prueba", host: "equipo.invalid", port: 47800)
        store.upsert(device)
        store.selectedID = device.id
        let h = Harness()
        // Una imagen real para el primer botón (prioridad sobre el ícono del set).
        let shotFolder = temporaryFolder()
        defer { try? FileManager.default.removeItem(at: shotFolder) }
        let iconStore = IconImageStore(requester: FakeIconRequester(), disk: IconDiskCache(directory: shotFolder),
                                       clock: FakeClock(), io: { $0() }, main: { $0() })
        let shotPNG = makeTestPNG(width: 96, height: 96, hue: 0.08)
        let shotHash = PNGCheck.sha256Hex(shotPNG)
        iconStore.connectionChanged(connected: true)
        iconStore.want([shotHash])
        iconStore.received(hash: shotHash, png: shotPNG, error: nil)
        h.queue.suspend()   // nada de la conexión llega a la vista fuera del hilo principal
        let root = RootContainerViewController(store: store, tokens: FakeTokenStore(),
                                               idleTimer: IdleTimerController(provider: ShotIdleProvider(), clock: FakeClock()),
                                               launchedAt: Date(), connection: h.conn,
                                               screenSession: ScreenSession(connection: h.conn, clock: FakeClock()),
                                               settings: AppSettings(defaults: defaults), clock: FakeClock(),
                                               icons: iconStore)
        root.loadViewIfNeeded()
        h.conn.delegate = h.recorder
        h.conn.iconDelegate = nil
        h.conn.metricsDelegate = nil
        h.queue.resume()
        let icons = ["play", "mic-off", "folder", "video", "radio", "zap", "globe", "terminal", "music", "icono-nuevo", "sun"]
        var buttons = icons.enumerated().map { DeckButton(id: "b\($0.offset)", label: $0.element.capitalized,
                                                          color: ["#3B82F6", "#EF4444", "#22C55E", "#A855F7"][$0.offset % 4], icon: $0.element) }
        buttons[0] = DeckButton(id: "b0", label: "Con imagen", color: "#3B82F6", icon: "play", iconImage: shotHash)
        buttons[2] = DeckButton(id: "f", label: "Carpeta", color: "#F59E0B", kind: .folder([]), icon: "folder")
        buttons[3] = DeckButton(id: "m", label: "Rutina de inicio de transmisión", color: "#22C55E", kind: .multi(steps: 3), icon: "video")
        buttons[4] = DeckButton(id: "s", label: "Transmitir", color: "#EF4444", obs: .stream, icon: "radio")
        root.deck.connection(h.conn, didReceive: [DeckProfile(id: "p", name: "General", buttons: buttons),
                                                  DeckProfile(id: "q", name: "Stream", buttons: [])])
        root.deck.connection(h.conn, didChange: .connected(host: ""))
        root.deck.collectionView(root.deck.collectionView, didSelectItemAt: IndexPath(item: 3, section: 0))
        root.deck.connection(h.conn, press: "m", step: 2, of: 3)
        let pages: [(RootContainerViewController.Page, String)] = [(.deck, "botonera"), (.screen, "pantalla"), (.metrics, "metricas")]
        for (page, name) in pages {
            root.select(page)
            try save(root, name)
        }
        // Métricas: datos de ejemplo, todo null y sin datos.
        root.select(.metrics)
        root.metrics.render(.data(sampleMetrics))
        try save(root, "metricas-datos")
        root.metrics.render(.data(HostMetrics()))
        try save(root, "metricas-todo-null")
        root.metrics.render(.noData)
        try save(root, "metricas-sin-datos")
        try save(root.makeSettings(), "ajustes")
        window.isHidden = true
        defaults.removePersistentDomain(forName: "test.shots")
    }
}

private final class ShotIdleProvider: IdleTimerProvider {
    var isIdleTimerDisabled = false
}

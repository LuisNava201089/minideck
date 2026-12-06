import XCTest
import UIKit
@testable import MiniDeck

private final class DesignIdleProvider: IdleTimerProvider {
    var isIdleTimerDisabled = false
}

/// Contraste de la etiqueta, estado de conexión completo y grilla de 5 columnas a 1024×768.
final class DesignTests: XCTestCase {

    // MARK: - Contraste (WCAG)

    func testContrastMath() {
        XCTAssertEqual(Theme.relativeLuminance(.white), 1, accuracy: 0.001)
        XCTAssertEqual(Theme.relativeLuminance(.black), 0, accuracy: 0.001)
        XCTAssertEqual(Theme.contrastRatio(.white, .black), 21, accuracy: 0.01)
        XCTAssertEqual(Theme.contrastRatio(.black, .white), 21, accuracy: 0.01, "el orden no importa")
        XCTAssertEqual(Theme.contrastRatio(.white, .white), 1, accuracy: 0.001)
        // #767676 sobre blanco: 4,54 (el gris más claro que pasa AA).
        let gray = UIColor(red: 0x76 / 255.0, green: 0x76 / 255.0, blue: 0x76 / 255.0, alpha: 1)
        XCTAssertEqual(Theme.contrastRatio(gray, .white), 4.54, accuracy: 0.01)
    }

    func testLabelColorChoice() {
        XCTAssertEqual(ButtonCell.labelColor(on: Theme.background), .white)
        XCTAssertEqual(ButtonCell.labelColor(on: Theme.warning), Theme.darkLabel, "amarillo: el blanco no llega")
        XCTAssertEqual(ButtonCell.labelColor(on: .white), Theme.darkLabel)
        XCTAssertEqual(ButtonCell.labelColor(on: Theme.live), .white, "rojo al aire: 4,97:1")
    }

    /// Al 22 % sobre el fondo, el blanco siempre pasa, incluso con un botón blanco.
    func testNormalFillKeepsWhite() {
        for hex in ["#FFFFFF", "#FFFF00", "#22C55E", "#F59E0B", "#000000"] {
            let fill = Theme.blend(HexColor.parse(hex)!, over: Theme.background, amount: Theme.buttonFillAmount)
            XCTAssertGreaterThanOrEqual(Theme.contrastRatio(.white, fill), Theme.minContrast, hex)
            XCTAssertEqual(ButtonCell.labelColor(on: fill), .white, hex)
        }
    }

    /// Botón al aire presionado: el fondo real se aclara y el blanco ya no llega.
    func testCellUsesRealBackground() {
        let cell = ButtonCell(frame: CGRect(x: 0, y: 0, width: 180, height: 180))
        let live = ObsState(connected: true, streaming: true, recording: false, paused: false,
                            scene: nil, scenes: [], muted: [:])
        cell.configure(with: DeckButton(id: "s", label: "Transmitir", color: "#EF4444", obs: .stream), obs: live)
        XCTAssertEqual(cell.titleColor, .white)
        cell.isHighlighted = true
        XCTAssertEqual(cell.titleColor, Theme.darkLabel)
        cell.isHighlighted = false
        XCTAssertEqual(cell.titleColor, .white)

        let plain = ButtonCell(frame: CGRect(x: 0, y: 0, width: 180, height: 180))
        plain.configure(with: DeckButton(id: "a", label: "Amarillo", color: "#FFFF00"))
        XCTAssertEqual(plain.titleColor, .white)
        plain.isHighlighted = true
        XCTAssertEqual(plain.titleColor, .white)
    }

    // MARK: - Imagen > Lucide > genérico

    func testImageHasPriorityOverIcon() {
        let cell = ButtonCell(frame: CGRect(x: 0, y: 0, width: 180, height: 180))
        let png = makeTestPNG(width: 64, height: 64)
        let button = DeckButton(id: "a", label: "A", color: "#3B82F6", icon: "play", iconImage: PNGCheck.sha256Hex(png))
        cell.configure(with: button, image: UIImage(data: png))
        XCTAssertTrue(cell.showsIconImage)
        XCTAssertTrue(cell.iconLayer.isHidden)
        cell.prepareForReuse()
        cell.configure(with: button, image: nil)
        XCTAssertFalse(cell.showsIconImage, "sin imagen todavía: Lucide")
        XCTAssertFalse(cell.iconLayer.isHidden)
        XCTAssertNotNil(cell.iconLayer.path)
    }

    // MARK: - Botonera a 1024×768

    private var defaults: UserDefaults!
    private let suite = "test.design"

    override func setUp() {
        super.setUp()
        UserDefaults().removePersistentDomain(forName: suite)
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    private func makeRoot(deviceName: String) -> (RootContainerViewController, Harness) {
        let store = DeviceStore(defaults: defaults)
        let device = Device(id: UUID(), name: deviceName, host: "equipo.invalid", port: 47800)
        store.upsert(device)
        store.selectedID = device.id
        let h = Harness()
        h.queue.suspend()
        let root = RootContainerViewController(store: store, tokens: FakeTokenStore(),
                                               idleTimer: IdleTimerController(provider: DesignIdleProvider(), clock: FakeClock()),
                                               launchedAt: Date(), connection: h.conn,
                                               screenSession: ScreenSession(connection: h.conn, clock: FakeClock()),
                                               settings: AppSettings(defaults: defaults), clock: FakeClock())
        root.view.frame = CGRect(x: 0, y: 0, width: 1024, height: 768)
        root.view.layoutIfNeeded()
        root.beginAppearanceTransition(true, animated: false)
        root.endAppearanceTransition()
        h.conn.delegate = h.recorder
        h.conn.iconDelegate = nil
        h.conn.metricsDelegate = nil
        h.queue.resume()
        return (root, h)
    }

    func testConnectedStatusNeverTruncated() {
        let (root, h) = makeRoot(deviceName: "Equipo con un nombre larguísimo de prueba que no cabe en la píldora de arriba")
        root.deck.connection(h.conn, didChange: .connected(host: "Otro nombre muy largo del servidor"))
        root.view.setNeedsLayout()
        root.view.layoutIfNeeded()
        let label = root.deck.statusLabel
        XCTAssertEqual(label.text, "Conectado")
        XCTAssertGreaterThanOrEqual(label.bounds.width + 0.5, label.intrinsicContentSize.width, "\"Conectado\" completo")
        XCTAssertLessThanOrEqual(label.convert(label.bounds, to: root.view).maxX, 1024)
    }

    func testLongDisconnectTextNeverTruncated() {
        let (root, h) = makeRoot(deviceName: "Equipo con un nombre larguísimo de prueba que no cabe en la píldora de arriba")
        root.deck.connection(h.conn,
                             didChange: .waitingRetry(seconds: 30, reason: "El servidor no responde"))
        root.view.setNeedsLayout()
        root.view.layoutIfNeeded()
        let label = root.deck.statusLabel
        XCTAssertGreaterThanOrEqual(label.bounds.width + 0.5, label.intrinsicContentSize.width)
    }

    func testFiveColumnsFitAt1024x768() {
        let (root, h) = makeRoot(deviceName: "Equipo de prueba")
        let buttons = (0..<15).map { DeckButton(id: "b\($0)", label: "Botón \($0)", color: "#3B82F6", icon: "play") }
        root.deck.connection(h.conn, didReceive: [DeckProfile(id: "p", name: "General", buttons: buttons)])
        root.view.layoutIfNeeded()
        let grid = root.deck.collectionView
        grid.layoutIfNeeded()
        guard let first = grid.layoutAttributesForItem(at: IndexPath(item: 0, section: 0))?.frame,
              let fifth = grid.layoutAttributesForItem(at: IndexPath(item: 4, section: 0))?.frame,
              let sixth = grid.layoutAttributesForItem(at: IndexPath(item: 5, section: 0))?.frame else {
            return XCTFail("sin celdas")
        }
        XCTAssertEqual(fifth.minY, first.minY, accuracy: 0.5, "la quinta va en la primera fila")
        XCTAssertGreaterThan(sixth.minY, first.minY, "la sexta pasa a la segunda fila")
        XCTAssertLessThanOrEqual(fifth.maxX, grid.bounds.width + 0.5)
        XCTAssertLessThanOrEqual(grid.convert(fifth, to: root.view).maxX, 1024.5, "no se corta la quinta")
    }
}

import XCTest
import UIKit
@testable import MiniDeck

/// Botón estilo B (plan, sección 1): color al 22 % sobre el fondo, borde al 38 %,
/// ícono de 52 pt en el color pleno arriba a la izquierda y etiqueta blanca.
final class ButtonStyleTests: XCTestCase {

    private func rgb(_ color: UIColor?, file: StaticString = #file, line: UInt = #line) -> [Int] {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard let color = color, color.getRed(&r, green: &g, blue: &b, alpha: &a) else {
            XCTFail("color no RGB", file: file, line: line)
            return []
        }
        return [r, g, b].map { Int(($0 * 255).rounded()) }
    }

    private func cgRGB(_ color: CGColor?, file: StaticString = #file, line: UInt = #line) -> [Int] {
        return rgb(color.map { UIColor(cgColor: $0) }, file: file, line: line)
    }

    private func makeCell(_ button: DeckButton, online: Bool = true, obsDown: Bool = false) -> ButtonCell {
        let cell = ButtonCell(frame: CGRect(x: 0, y: 0, width: 190, height: 170))
        cell.configure(with: button, online: online, obsDown: obsDown)
        cell.layoutIfNeeded()
        return cell
    }

    /// El trazado que debería mostrar la celda: el del set, escalado a 52 pt.
    private func expectedBox(_ name: String?) -> CGRect {
        let path = Icons.path(named: name)
        let scale = Theme.buttonIconSide / 24
        path.apply(CGAffineTransform(scaleX: scale, y: scale))
        return path.cgPath.boundingBox
    }

    private func titleColor(_ cell: ButtonCell) -> UIColor? {
        guard let text = cell.titleLabel.attributedText, text.length > 0 else { return cell.titleLabel.textColor }
        return text.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? UIColor
    }

    // MARK: - Íconos

    func testIconFromTheWelcomeIsDrawnInTheFullButtonColor() {
        let cell = makeCell(DeckButton(id: "a", label: "Play", color: "#22C55E", icon: "play"))
        XCTAssertEqual(cell.iconLayer.path?.boundingBox, expectedBox("play"))
        XCTAssertFalse(cell.iconLayer.isHidden)
        XCTAssertNil(cell.iconLayer.fillColor, "solo trazo")
        XCTAssertEqual(cgRGB(cell.iconLayer.strokeColor), rgb(HexColor.parse("#22C55E")))
        XCTAssertEqual(cell.iconLayer.lineWidth, 2 * Theme.buttonIconSide / 24, accuracy: 0.001)
        XCTAssertEqual(cell.iconLayer.lineCap, .round)
        XCTAssertEqual(cell.iconLayer.lineJoin, .round)
    }

    func testIconIsFiftyTwoPointsInTheTopLeftCorner() {
        let cell = makeCell(DeckButton(id: "a", label: "Play", color: "#22C55E", icon: "play"))
        XCTAssertEqual(cell.iconLayer.frame.size, CGSize(width: 52, height: 52))
        XCTAssertLessThan(cell.iconLayer.frame.minX, 30)
        XCTAssertLessThan(cell.iconLayer.frame.minY, 30)
        XCTAssertGreaterThan(cell.titleLabel.frame.minY, cell.iconLayer.frame.minY, "la etiqueta va abajo")
    }

    func testMissingIconFallsBackToTheGenericOne() {
        let cell = makeCell(DeckButton(id: "a", label: "Sin ícono", color: "#22C55E"))
        XCTAssertEqual(cell.iconLayer.path?.boundingBox, expectedBox(nil))
        XCTAssertFalse(cell.iconLayer.isHidden, "nunca un hueco")
    }

    func testUnknownIconFallsBackToTheGenericOneWithoutCrashing() {
        let cell = makeCell(DeckButton(id: "a", label: "Nuevo", color: "#22C55E", icon: "icono-del-futuro"))
        XCTAssertEqual(cell.iconLayer.path?.boundingBox, expectedBox(nil))
        XCTAssertFalse(cell.iconLayer.isHidden)
    }

    func testReusedCellDoesNotKeepThePreviousIcon() {
        let cell = makeCell(DeckButton(id: "a", label: "Play", color: "#22C55E", icon: "play"))
        cell.prepareForReuse()
        cell.configure(with: DeckButton(id: "b", label: "Otro", color: "#3B82F6"))
        XCTAssertEqual(cell.iconLayer.path?.boundingBox, expectedBox(nil))
        XCTAssertEqual(cgRGB(cell.iconLayer.strokeColor), rgb(HexColor.parse("#3B82F6")))
    }

    // MARK: - Estilo B

    func testFillBorderAndRadiusFollowTheButtonColor() {
        let color = HexColor.parse("#3B82F6")!
        let cell = makeCell(DeckButton(id: "a", label: "Copiar", color: "#3B82F6"))
        XCTAssertEqual(rgb(cell.contentView.backgroundColor),
                       rgb(Theme.blend(color, over: Theme.background, amount: 0.22)))
        XCTAssertEqual(cgRGB(cell.contentView.layer.borderColor),
                       rgb(Theme.blend(color, over: Theme.background, amount: 0.38)))
        XCTAssertGreaterThan(cell.contentView.layer.borderWidth, 0)
        XCTAssertEqual(cell.contentView.layer.cornerRadius, Theme.radius)
    }

    func testLabelIsWhiteEvenOnLightColorsAndUsesTwoLines() {
        let cell = makeCell(DeckButton(id: "a", label: "Un nombre bastante largo para dos líneas", color: "#FFFFFF"))
        XCTAssertEqual(rgb(titleColor(cell)), [255, 255, 255])
        XCTAssertEqual(cell.titleLabel.numberOfLines, 2)
    }

    // MARK: - Estados

    func testPressedLightensAndReleasingRestores() {
        let cell = makeCell(DeckButton(id: "a", label: "Copiar", color: "#3B82F6"))
        XCTAssertEqual(cell.pressOverlay.alpha, 0)
        cell.isHighlighted = true
        XCTAssertGreaterThan(cell.pressOverlay.alpha, 0)
        XCTAssertEqual(rgb(cell.pressOverlay.backgroundColor), [255, 255, 255], "se aclara, no se oscurece")
        cell.isHighlighted = false
        XCTAssertEqual(cell.pressOverlay.alpha, 0)
    }

    func testOfflineButtonsAreDimmed() {
        XCTAssertLessThan(makeCell(DeckButton(id: "a", label: "A", color: "#3B82F6"), online: false).contentView.alpha, 1)
        XCTAssertEqual(makeCell(DeckButton(id: "a", label: "A", color: "#3B82F6"), online: true).contentView.alpha, 1)
    }

    func testObsButtonWithObsDownIsDimmedWithBadge() {
        let obs = makeCell(DeckButton(id: "s", label: "Stream", color: "#EF4444", obs: .stream), obsDown: true)
        XCTAssertEqual(obs.detailText, ButtonCell.obsDownBadge)
        XCTAssertLessThan(obs.contentView.alpha, 1)
        let plain = makeCell(DeckButton(id: "a", label: "A", color: "#3B82F6"), obsDown: true)
        XCTAssertNil(plain.detailText, "solo los botones de OBS")
        XCTAssertEqual(plain.contentView.alpha, 1)
    }

    func testMultiInProgressShowsStepAndBar() {
        let cell = makeCell(DeckButton(id: "m", label: "Rutina", color: "#3B82F6", kind: .multi(steps: 2)))
        cell.showProgress("Paso 1 de 2", fraction: 0.5)
        XCTAssertEqual(cell.detailText, "Paso 1 de 2")
        XCTAssertEqual(cell.progressFraction, 0.5)
        cell.flash(ok: true)
        XCTAssertNil(cell.progressFraction, "terminada, sin barra")
    }

    func testErrorShowsTheShortReason() {
        let cell = makeCell(DeckButton(id: "a", label: "A", color: "#3B82F6"))
        cell.flash(ok: false, reason: "sin permiso")
        XCTAssertEqual(cell.detailText, "sin permiso")
    }

    // MARK: - Botonera

    private func makeDeck() -> (DeckViewController, DeckConnection) {
        let defaults = UserDefaults(suiteName: "test.button-style")!
        defaults.removePersistentDomain(forName: "test.button-style")
        let deck = DeckViewController(store: DeviceStore(defaults: defaults), tokens: FakeTokenStore(),
                                      brightness: BrightnessController(screen: FakeScreen(0.5)))
        deck.loadViewIfNeeded()
        deck.view.frame = CGRect(x: 0, y: 0, width: 1024, height: 712)
        deck.view.layoutIfNeeded()
        let other = DeckConnection(queue: DispatchQueue(label: "test.button-style"), version: "0", tokenProvider: { _ in nil })
        return (deck, other)
    }

    func testGridIsFiveColumnsByThreeRows() {
        let (deck, connection) = makeDeck()
        let buttons = (0..<15).map { DeckButton(id: "b\($0)", label: "B\($0)", color: "#3B82F6") }
        deck.connection(connection, didReceive: [DeckProfile(id: "p", name: "P", buttons: buttons)])
        deck.view.layoutIfNeeded()
        let grid = deck.collectionView
        let layout = grid.collectionViewLayout
        let size = deck.collectionView(grid, layout: layout, sizeForItemAt: IndexPath(item: 0, section: 0))
        let inset = deck.collectionView(grid, layout: layout, insetForSectionAt: 0)
        let spacing = deck.collectionView(grid, layout: layout, minimumInteritemSpacingForSectionAt: 0)
        let lineSpacing = deck.collectionView(grid, layout: layout, minimumLineSpacingForSectionAt: 0)
        let columns = Int((grid.bounds.width - inset.left - inset.right + spacing) / (size.width + spacing))
        let rows = Int((grid.bounds.height - inset.top - inset.bottom + lineSpacing) / (size.height + lineSpacing))
        XCTAssertEqual(columns, 5)
        XCTAssertEqual(rows, 3)
        XCTAssertGreaterThanOrEqual(size.height, Theme.minTouch)
    }

    func testMultiProgressCarriesTheFractionForTheBar() {
        let (deck, connection) = makeDeck()
        let rutina = DeckButton(id: "rutina", label: "Rutina", color: "#3B82F6", kind: .multi(steps: 4))
        deck.connection(connection, didReceive: [DeckProfile(id: "p", name: "P", buttons: [rutina])])
        deck.collectionView(deck.collectionView, didSelectItemAt: IndexPath(item: 0, section: 0))
        deck.connection(connection, press: "rutina", step: 1, of: 4)
        XCTAssertEqual(deck.runningMultis["rutina"], "Paso 1 de 4")
        XCTAssertEqual(deck.runningFractions["rutina"], 0.25)
        deck.connection(connection, press: "rutina", finished: .ok)
        XCTAssertNil(deck.runningFractions["rutina"])
    }

    func testCellsKnowWhenTheServerOrObsIsDown() {
        let (deck, connection) = makeDeck()
        let stream = DeckButton(id: "s", label: "Stream", color: "#EF4444", obs: .stream)
        let plain = DeckButton(id: "a", label: "A", color: "#3B82F6")
        deck.connection(connection, didReceive: [DeckProfile(id: "p", name: "P", buttons: [stream, plain])])
        XCTAssertFalse(deck.availability(of: plain).online, "sin conexión: apagado")

        deck.connection(connection, didChange: .connected(host: ""))
        XCTAssertTrue(deck.availability(of: plain).online)
        XCTAssertFalse(deck.availability(of: plain).obsDown)
        XCTAssertTrue(deck.availability(of: stream).obsDown, "OBS sin estado: apagado con insignia")

        var obs = ObsState.offline
        obs.connected = true
        deck.connection(connection, didReceive: obs)
        XCTAssertFalse(deck.availability(of: stream).obsDown)
    }
}

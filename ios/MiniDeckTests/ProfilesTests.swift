import XCTest
import UIKit
@testable import MiniDeck

private func action(_ id: String) -> DeckButton {
    return DeckButton(id: id, label: id.uppercased(), color: "#112233")
}

private func folder(_ id: String, _ buttons: [DeckButton]) -> DeckButton {
    return DeckButton(id: id, label: id.uppercased(), color: "#112233", kind: .folder(buttons))
}

private let rutina = DeckButton(id: "rutina", label: "Rutina", color: "#112233", kind: .multi(steps: 3))

private let sample = [
    DeckProfile(id: "general", name: "General", buttons: [action("copiar"), rutina]),
    DeckProfile(id: "stream", name: "Stream", buttons: [folder("juegos", [folder("mas", [action("steam")])])])
]

final class WelcomeDecodingTests: XCTestCase {

    private func profiles(_ json: String) throws -> [DeckProfile] {
        guard case .welcome(_, let profiles) = try Messages.decode(Data(json.utf8)) else {
            XCTFail("se esperaba welcome")
            return []
        }
        return profiles
    }

    func testProfilesWinOverLegacyButtons() throws {
        let list = try profiles("""
        {"type":"welcome","host":"pc","buttons":[{"id":"viejo","label":"V"}],
         "profiles":[{"id":"p","name":"P","buttons":[
           {"id":"f","label":"F","type":"folder","buttons":[{"id":"a","label":"A"}]},
           {"id":"m","label":"M","type":"multi","steps":3},
           {"id":"x","label":"X","type":"futuro"}]}]}
        """)
        XCTAssertEqual(list.map { $0.id }, ["p"])
        XCTAssertEqual(list[0].buttons.map { $0.kind },
                       [.folder([DeckButton(id: "a", label: "A", color: "")]), .multi(steps: 3), .action])
    }

    func testOldServerBecomesSingleGeneralProfile() throws {
        let list = try profiles("{\"type\":\"welcome\",\"host\":\"pc\",\"buttons\":[{\"id\":\"a\",\"label\":\"A\"}]}")
        XCTAssertEqual(list.map { $0.name }, ["General"])
        XCTAssertEqual(list[0].buttons.map { $0.id }, ["a"])
    }

    func testFoldersDeeperThanThreeAreDropped() throws {
        var inner = "{\"id\":\"hoja\",\"label\":\"H\"}"
        for level in [4, 3, 2, 1] {
            inner = "{\"id\":\"f\(level)\",\"label\":\"F\",\"type\":\"folder\",\"buttons\":[\(inner)]}"
        }
        var navigator = DeckNavigator()
        navigator.update(try profiles("{\"type\":\"welcome\",\"profiles\":[{\"id\":\"p\",\"name\":\"P\",\"buttons\":[\(inner)]}]}"),
                         preferred: nil)
        for id in ["f1", "f2", "f3"] {
            XCTAssertTrue(navigator.enter(folder: id))
        }
        XCTAssertTrue(navigator.visible.isEmpty)
    }

    func testProgressDecodingClampsTheWait() throws {
        let message = try Messages.decode(Data("{\"type\":\"progress\",\"id\":\"m\",\"step\":2,\"total\":3,\"waitMs\":999999}".utf8))
        XCTAssertEqual(message, .progress(id: "m", step: 2, total: 3, waitMs: 10_000))
        XCTAssertEqual(try Messages.decode(Data("{\"type\":\"progress\"}".utf8)), .unknown("progress"))
    }
}

final class DeckNavigatorTests: XCTestCase {

    func testEnterAndBackWithTitle() {
        var navigator = DeckNavigator()
        navigator.update(sample, preferred: "stream")
        XCTAssertEqual(navigator.profileID, "stream")
        XCTAssertNil(navigator.folderTitle)
        XCTAssertTrue(navigator.enter(folder: "juegos"))
        XCTAssertTrue(navigator.enter(folder: "mas"))
        XCTAssertEqual(navigator.folderTitle, "MAS")
        XCTAssertEqual(navigator.visible.map { $0.id }, ["steam"])
        navigator.back()
        XCTAssertEqual(navigator.folderTitle, "JUEGOS")
        navigator.back()
        navigator.back()
        XCTAssertNil(navigator.folderTitle)
        XCTAssertFalse(navigator.enter(folder: "mas"), "solo se entra a lo que se ve")
    }

    func testSelectingAProfileLeavesTheFolder() {
        var navigator = DeckNavigator()
        navigator.update(sample, preferred: "stream")
        navigator.enter(folder: "juegos")
        XCTAssertTrue(navigator.selectProfile(at: 0))
        XCTAssertNil(navigator.folderTitle)
        XCTAssertFalse(navigator.selectProfile(at: 0))
        XCTAssertFalse(navigator.selectProfile(at: 7))
        XCTAssertFalse(navigator.selectProfile(at: UISegmentedControl.noSegment))
    }

    func testReconnectKeepsPlaceAndTrimsWhatDisappeared() {
        var navigator = DeckNavigator()
        navigator.update(sample, preferred: "stream")
        navigator.enter(folder: "juegos")
        navigator.enter(folder: "mas")
        navigator.update(sample, preferred: "general")
        XCTAssertEqual(navigator.folderTitle, "MAS", "gana lo que se estaba viendo")

        let trimmed = [sample[0], DeckProfile(id: "stream", name: "Stream", buttons: [folder("juegos", [])])]
        navigator.update(trimmed, preferred: nil)
        XCTAssertEqual(navigator.path, ["juegos"])

        navigator.update([sample[0]], preferred: nil)
        XCTAssertEqual(navigator.profileID, "general")
        XCTAssertTrue(navigator.path.isEmpty)
    }

    func testFindsButtonsAnywhere() {
        var navigator = DeckNavigator()
        navigator.update(sample, preferred: nil)
        XCTAssertEqual(navigator.button(id: "steam")?.label, "STEAM")
        XCTAssertNil(navigator.button(id: "nada"))
    }
}

final class DeckSelectorTests: XCTestCase {

    private let suite = "test.profiles"
    private var defaults: UserDefaults!
    private var store: DeviceStore!
    private var device: Device!

    private final class NoTokens: TokenStore {
        func token(for id: UUID) -> String? { return nil }
        func setToken(_ token: String, for id: UUID) -> Bool { return true }
        func deleteToken(for id: UUID) -> Bool { return true }
        func deleteAll(except keep: Set<UUID>) -> Bool { return true }
    }

    override func setUp() {
        super.setUp()
        defaults = UserDefaults(suiteName: suite)
        defaults.removePersistentDomain(forName: suite)
        store = DeviceStore(defaults: defaults)
        device = Device(id: UUID(), name: "prueba", host: "127.0.0.1", port: 47800)
        store.upsert(device)
        store.selectedID = device.id
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    /// Sin token: el controlador no abre ninguna conexión.
    private func makeController() -> (DeckViewController, DeckConnection) {
        let controller = DeckViewController(store: store, tokens: NoTokens(),
                                            brightness: BrightnessController(screen: FakeScreen(0.5)))
        controller.loadViewIfNeeded()
        let other = DeckConnection(queue: DispatchQueue(label: "test.selector"), version: "0", tokenProvider: { _ in nil })
        return (controller, other)
    }

    private func tap(_ controller: DeckViewController, _ item: Int) {
        controller.collectionView(controller.collectionView, didSelectItemAt: IndexPath(item: item, section: 0))
    }

    func testSelectorShowsProfilesAndRemembersTheLastOne() {
        let (first, connection) = makeController()
        first.connection(connection, didReceive: sample)
        XCTAssertEqual(first.profileButtons.count, 2)
        XCTAssertEqual(first.selectedProfileIndex, 0)
        XCTAssertFalse(first.profileScroll.isHidden)

        first.profileButtons[1].sendActions(for: .touchUpInside)
        XCTAssertEqual(store.lastProfile(for: device.id), "stream")

        let (second, other) = makeController()
        second.connection(other, didReceive: sample)
        XCTAssertEqual(second.selectedProfileIndex, 1)
    }

    // MARK: - Píldoras de perfil

    private func laidOut(_ controller: DeckViewController) {
        controller.view.frame = CGRect(x: 0, y: 0, width: 1024, height: 768)
        controller.view.layoutIfNeeded()
    }

    private func allSubviews(_ view: UIView) -> [UIView] {
        return view.subviews + view.subviews.flatMap { allSubviews($0) }
    }

    func testProfilesAreCapsuleButtonsNotASegmentedControl() {
        let (controller, connection) = makeController()
        controller.connection(connection, didReceive: sample)
        laidOut(controller)
        XCTAssertFalse(allSubviews(controller.view).contains { $0 is UISegmentedControl })
        XCTAssertEqual(controller.profileButtons.map { $0.title(for: .normal) }, ["General", "Stream"])
        for button in controller.profileButtons {
            XCTAssertGreaterThanOrEqual(button.bounds.height, 44, "objetivo táctil mínimo")
            XCTAssertEqual(button.layer.cornerRadius, button.bounds.height / 2, accuracy: 0.01, "cápsula")
        }
    }

    func testSelectedPillIsFilledWithAccentAndTheOthersHaveBorderAndSecondaryText() {
        let (controller, connection) = makeController()
        controller.connection(connection, didReceive: sample)
        laidOut(controller)
        let selected = controller.profileButtons[0]
        let other = controller.profileButtons[1]
        XCTAssertTrue(selected.isSelected)
        XCTAssertFalse(other.isSelected)
        XCTAssertEqual(selected.backgroundColor, Theme.accent, "la elegida va rellena con el acento")
        XCTAssertEqual(other.layer.borderColor, UIColor(red: 0x25 / 255, green: 0x2B / 255, blue: 0x35 / 255, alpha: 1).cgColor)
        XCTAssertEqual(other.layer.borderWidth, 1)
        XCTAssertEqual(other.titleColor(for: .normal), UIColor(red: 0xA9 / 255, green: 0xB6 / 255, blue: 0xC8 / 255, alpha: 1))

        other.sendActions(for: .touchUpInside)
        XCTAssertTrue(other.isSelected)
        XCTAssertFalse(selected.isSelected)
        XCTAssertEqual(other.backgroundColor, Theme.accent)
        XCTAssertNotEqual(selected.backgroundColor, Theme.accent)
        XCTAssertEqual(selected.layer.borderColor, UIColor(red: 0x25 / 255, green: 0x2B / 255, blue: 0x35 / 255, alpha: 1).cgColor)
    }

    func testPillsFollowTheProfileListWhenItChanges() {
        let (controller, connection) = makeController()
        controller.connection(connection, didReceive: sample)
        controller.connection(connection, didReceive: [sample[0]])
        XCTAssertEqual(controller.profileButtons.count, 1)
        XCTAssertTrue(controller.profileScroll.isHidden)
    }

    func testSingleProfileHidesTheSelector() {
        let (controller, connection) = makeController()
        controller.connection(connection, didReceive: [sample[0]])
        XCTAssertTrue(controller.profileScroll.isHidden)
    }

    func testFolderNavigationShowsBackAndTitle() {
        store.setLastProfile("stream", for: device.id)
        let (controller, connection) = makeController()
        controller.connection(connection, didReceive: sample)
        XCTAssertTrue(controller.folderBar.isHidden)

        tap(controller, 0)
        XCTAssertFalse(controller.folderBar.isHidden)
        XCTAssertEqual(controller.folderLabel.text, "JUEGOS")
        XCTAssertEqual(controller.backButton.title(for: .normal), "‹ Volver")
        XCTAssertEqual(controller.navigator.visible.map { $0.id }, ["mas"])

        controller.goBack()
        XCTAssertTrue(controller.folderBar.isHidden)
        XCTAssertEqual(controller.navigator.visible.map { $0.id }, ["juegos"])
    }

    func testMultiShowsProgressUntilItFinishes() {
        let (controller, connection) = makeController()
        controller.connection(connection, didReceive: sample)
        tap(controller, 1)
        XCTAssertEqual(controller.runningMultis["rutina"], "iniciando…")
        controller.connection(connection, press: "rutina", step: 2, of: 3)
        XCTAssertEqual(controller.runningMultis["rutina"], "Paso 2 de 3")
        tap(controller, 1)
        XCTAssertEqual(controller.runningMultis["rutina"], "Paso 2 de 3", "un segundo toque no reinicia nada")
        controller.connection(connection, press: "rutina", finished: .ok)
        XCTAssertNil(controller.runningMultis["rutina"])
        controller.connection(connection, press: "rutina", step: 3, of: 3)
        XCTAssertNil(controller.runningMultis["rutina"], "un avance tardío no la revive")
    }

    func testCellShowsProgressAndClearsItWhenDone() {
        let cell = ButtonCell(frame: CGRect(x: 0, y: 0, width: 180, height: 126))
        cell.configure(with: rutina, progress: "paso 2/3")
        XCTAssertEqual(cell.detailText, "paso 2/3")
        cell.flash(ok: false)
        XCTAssertNil(cell.detailText)
        cell.configure(with: folder("f", []))
        XCTAssertEqual(cell.detailText, "Carpeta ›")
    }
}

final class MultiPressTests: XCTestCase {

    private func progress(_ h: Harness, _ t: FakeTransport, _ step: Int, wait: Int = 0) {
        h.emit(t, .data(serverFrame(["type": "progress", "id": "rutina", "step": step, "total": 3, "waitMs": wait])))
    }

    func testProgressExtendsTheTimeoutByTheAnnouncedWait() {
        let h = Harness()
        let t = h.connectToWelcome()
        h.conn.press(id: "rutina")
        h.drain()
        h.advance(4)
        progress(h, t, 1, wait: 10_000)
        h.emit(t, .data(serverFrame(["type": "pong"])))
        h.advance(4)
        XCTAssertTrue(h.presses.isEmpty, "a los 8 s sigue viva")
        progress(h, t, 2)
        XCTAssertEqual(h.queue.sync { h.recorder.steps }, ["rutina 1/3", "rutina 2/3"])
        h.emit(t, .data(serverFrame(["type": "result", "id": "rutina", "ok": false, "error": "not_found"])))
        XCTAssertEqual(h.presses.last?.outcome, .failed("Paso 2/3: No se encontró el programa en el equipo"))
        XCTAssertEqual(h.pendingTimers, 2, "no queda ningún plazo de press")
    }

    func testSilenceAfterProgressStillTimesOut() {
        let h = Harness()
        let t = h.connectToWelcome()
        h.conn.press(id: "rutina")
        h.drain()
        progress(h, t, 1)
        h.advance(5)
        XCTAssertEqual(h.presses.last?.outcome, .failed("Sin respuesta"))
    }

    /// "busy" rechaza a la pulsación nueva; la que corre sigue pendiente.
    func testBusyResolvesTheNewestPress() {
        let h = Harness()
        let t = h.connectToWelcome()
        h.conn.press(id: "rutina")
        h.drain()
        progress(h, t, 1)
        h.conn.press(id: "rutina")
        h.drain()
        h.emit(t, .data(serverFrame(["type": "result", "id": "rutina", "ok": false, "error": "busy"])))
        XCTAssertEqual(h.presses.last?.outcome, .failed("Ocupado: espera a que termine lo anterior"))
        h.emit(t, .data(serverFrame(["type": "result", "id": "rutina", "ok": true])))
        XCTAssertEqual(h.presses.count, 2)
        XCTAssertEqual(h.presses.last?.outcome, .ok)
    }

    func testProgressForUnknownPressIsIgnored() {
        let h = Harness()
        let t = h.connectToWelcome()
        let timers = h.pendingTimers
        progress(h, t, 1, wait: 5000)
        XCTAssertEqual(h.pendingTimers, timers)
        XCTAssertTrue(h.queue.sync { h.recorder.steps.isEmpty })
    }
}

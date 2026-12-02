import XCTest
import UIKit
@testable import MiniDeck

/// Módulo OBS del lado del iPad: parser, carpeta de escenas, aspecto de los botones.
final class ObsTests: XCTestCase {

    private func decode(_ json: String) throws -> ServerMessage {
        return try Messages.decode(Data(json.utf8))
    }

    private let live = ObsState(connected: true, streaming: true, recording: true, paused: false,
                                scene: "Juego", scenes: ["Inicio", "Juego"], muted: ["@mic1": true])

    // MARK: - Parser

    func testObsStateDecodes() throws {
        let message = try decode("""
        {"type":"obsState","connected":true,"streaming":true,"recording":true,"paused":false,
         "scene":"Juego","scenes":["Inicio","Juego"],"muted":{"@mic1":true},"futuro":1}
        """)
        XCTAssertEqual(message, .obsState(live))
    }

    func testObsStateWithJunkFallsBackToOff() throws {
        let message = try decode("""
        {"type":"obsState","connected":"sí","streaming":1,"scene":7,"scenes":"x","muted":[true]}
        """)
        XCTAssertEqual(message, .obsState(.offline))
        // Un número no es un booleano: 1 no enciende ni mutea nada.
        guard case .obsState(let obs) = try decode("""
        {"type":"obsState","connected":true,"recording":1,"muted":{"@mic1":1,"@mic2":false}}
        """) else { return XCTFail("se esperaba obsState") }
        XCTAssertTrue(obs.connected)
        XCTAssertFalse(obs.recording)
        XCTAssertEqual(obs.muted, ["@mic2": false])
    }

    func testObsStateCapsScenesAndDropsHugeNames() throws {
        let many = (1...150).map { "\"E\($0)\"" }.joined(separator: ",")
        let huge = String(repeating: "x", count: 257)
        guard case .obsState(let obs) = try decode("{\"type\":\"obsState\",\"scenes\":[\"\(huge)\",\"\",\(many)]}") else {
            return XCTFail("se esperaba obsState")
        }
        XCTAssertEqual(obs.scenes.count, Messages.maxObsScenes)
        XCTAssertEqual(obs.scenes.first, "E1")
    }

    /// Un build viejo ya ignoraba lo desconocido; este también.
    func testUnknownTypesAndFieldsAreIgnored() throws {
        XCTAssertEqual(try decode("{\"type\":\"algoNuevo\",\"x\":1}"), .unknown("algoNuevo"))
        guard case .welcome(_, let profiles) = try decode("""
        {"type":"welcome","host":"pc","extra":{"a":1},"profiles":[{"id":"s","name":"S","nuevo":true,"buttons":[
          {"id":"a","label":"A","color":"#000000","obs":"teletransporte","raro":[1]}]}]}
        """) else { return XCTFail("se esperaba welcome") }
        XCTAssertEqual(profiles[0].buttons, [DeckButton(id: "a", label: "A", color: "#000000")])
    }

    func testWelcomeReadsObsHintsAndScenesFolder() throws {
        guard case .welcome(_, let profiles) = try decode("""
        {"type":"welcome","host":"pc","profiles":[{"id":"s","name":"Stream","buttons":[
          {"id":"tx","label":"Tx","color":"#DC2626","obs":"stream"},
          {"id":"rec","label":"Rec","color":"#DC2626","obs":"record"},
          {"id":"pau","label":"Pausa","color":"#DC2626","obs":"pause"},
          {"id":"mic","label":"Mic","color":"#DC2626","obs":"mute","input":"@mic1"},
          {"id":"j","label":"J","color":"#DC2626","obs":"scene","scene":"Juego"},
          {"id":"esc","label":"Escenas","color":"#7C3AED","type":"folder","source":"obs-scenes","buttons":[]}]}]}
        """) else { return XCTFail("se esperaba welcome") }
        let buttons = profiles[0].buttons
        XCTAssertEqual(buttons.map { $0.obs }, [.stream, .record, .pause, .mute("@mic1"), .scene("Juego"), nil])
        XCTAssertEqual(buttons.last?.kind, .obsScenes)
        XCTAssertTrue(buttons.allSatisfy { $0.usesObs })
    }

    func testScenePressAndResultUseTheSceneKey() throws {
        let key = Messages.sceneKey(folder: "esc", scene: "Mi escena")
        let press = Messages.press(id: key)
        XCTAssertEqual(press["id"] as? String, "esc")
        XCTAssertEqual(press["scene"] as? String, "Mi escena")
        XCTAssertNil(Messages.press(id: "tx")["scene"])
        XCTAssertEqual(try decode("{\"type\":\"result\",\"id\":\"esc\",\"scene\":\"Mi escena\",\"ok\":true}"),
                       .result(id: key, ok: true, error: nil))
    }

    // MARK: - Carpeta de escenas

    private func streamNavigator() -> DeckNavigator {
        var navigator = DeckNavigator()
        let profiles = [
            DeckProfile(id: "general", name: "General", buttons: [DeckButton(id: "copiar", label: "C", color: "#000000")]),
            DeckProfile(id: "stream", name: "Stream", buttons: [
                DeckButton(id: "tx", label: "Tx", color: "#DC2626", obs: .stream),
                DeckButton(id: "esc", label: "Escenas", color: "#7C3AED", kind: .obsScenes)
            ])
        ]
        navigator.update(profiles, preferred: "stream")
        return navigator
    }

    func testScenesFolderShowsCurrentScenesAndRebuildsWhenTheyChange() {
        var navigator = streamNavigator()
        XCTAssertTrue(navigator.profileUsesObs)
        XCTAssertFalse(navigator.updateScenes(["A", "B"]), "fuera de la carpeta no hay que recargar")
        XCTAssertTrue(navigator.enter(folder: "esc"))
        XCTAssertEqual(navigator.folderTitle, "Escenas")
        XCTAssertEqual(navigator.visible.map { $0.label }, ["A", "B"])
        XCTAssertEqual(navigator.visible.map { $0.obs }, [.scene("A"), .scene("B")])
        // Renombrada y borrada estando dentro: la lista se rehace, ningún índice viejo.
        XCTAssertTrue(navigator.updateScenes(["A2"]))
        XCTAssertEqual(navigator.visible.map { $0.id }, [Messages.sceneKey(folder: "esc", scene: "A2")])
        XCTAssertFalse(navigator.updateScenes(["A2"]))
        XCTAssertTrue(navigator.updateScenes([]))
        XCTAssertTrue(navigator.visible.isEmpty)
        XCTAssertEqual(navigator.button(id: Messages.sceneKey(folder: "esc", scene: "A2"))?.label, "A2")
    }

    func testGeneralProfileDoesNotUseObs() {
        var navigator = streamNavigator()
        navigator.selectProfile(at: 0)
        XCTAssertFalse(navigator.profileUsesObs)
    }

    // MARK: - Aspecto

    func testLookFollowsState() {
        XCTAssertEqual(ObsLook.make(.stream, state: live), ObsLook(live: true, badge: "EN VIVO"))
        XCTAssertEqual(ObsLook.make(.record, state: live), ObsLook(live: true, badge: "REC"))
        var paused = live
        paused.paused = true
        XCTAssertEqual(ObsLook.make(.record, state: paused).badge, "REC · PAUSA")
        XCTAssertEqual(ObsLook.make(.pause, state: paused), ObsLook(marked: true, badge: "EN PAUSA"))
        XCTAssertEqual(ObsLook.make(.pause, state: live), .plain)
        XCTAssertTrue(ObsLook.make(.scene("Juego"), state: live).marked)
        XCTAssertEqual(ObsLook.make(.scene("Inicio"), state: live), .plain)
        XCTAssertEqual(ObsLook.make(.mute("@mic1"), state: live), ObsLook(struck: true, badge: "MUTEADO"))
        XCTAssertEqual(ObsLook.make(.mute("otro"), state: live), .plain)
    }

    func testNoStaleLookWhenObsIsDisconnectedOrUnknown() {
        var down = live
        down.connected = false
        for binding: ObsBinding in [.stream, .record, .pause, .scene("Juego"), .mute("@mic1")] {
            XCTAssertEqual(ObsLook.make(binding, state: down), .plain)
            XCTAssertEqual(ObsLook.make(binding, state: nil), .plain)
        }
        XCTAssertEqual(ObsLook.make(nil, state: live), .plain)
    }

    func testCellShowsStateAndDoesNotOverwriteMultiProgress() {
        let cell = ButtonCell(frame: CGRect(x: 0, y: 0, width: 180, height: 126))
        let tx = DeckButton(id: "tx", label: "Transmitir", color: "#3B82F6", obs: .stream)
        cell.configure(with: tx, obs: live)
        XCTAssertEqual(cell.detailText, "EN VIVO")
        cell.updateObs(nil)
        XCTAssertNil(cell.detailText)
        cell.showProgress("paso 1/2")
        cell.updateObs(live)
        XCTAssertEqual(cell.detailText, "paso 1/2")
        cell.flash(ok: true)
        XCTAssertEqual(cell.detailText, "EN VIVO")
        let mic = DeckButton(id: "mic", label: "Mic", color: "#3B82F6", obs: .mute("@mic1"))
        cell.configure(with: mic, obs: live)
        XCTAssertEqual(cell.detailText, "MUTEADO")
        let scenes = DeckButton(id: "esc", label: "Escenas", color: "#3B82F6", kind: .obsScenes)
        cell.configure(with: scenes, obs: live)
        XCTAssertEqual(cell.detailText, "Escenas ›")
    }

    // MARK: - Conexión

    func testObsStateBeforeWelcomeIsIgnoredAndAfterwardsDelivered() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        let t = h.last
        h.emit(t, .ready)
        h.emit(t, .data(serverFrame(["type": "obsState", "connected": true])))
        XCTAssertTrue(h.queue.sync { h.recorder.obsStates }.isEmpty)
        h.emit(t, .data(welcomeFrame()))
        h.emit(t, .data(serverFrame(["type": "obsState", "connected": true, "streaming": true])))
        XCTAssertEqual(h.queue.sync { h.recorder.obsStates }.last?.streaming, true)
        XCTAssertEqual(h.state, .connected(host: "equipo-prueba"))
    }

    func testScenePressRoundTrip() {
        let h = Harness()
        let t = h.connectToWelcome()
        let key = Messages.sceneKey(folder: "esc", scene: "Juego")
        h.conn.press(id: key)
        h.drain()
        let sent = h.sent(t).last
        XCTAssertEqual(sent?["id"] as? String, "esc")
        XCTAssertEqual(sent?["scene"] as? String, "Juego")
        h.emit(t, .data(serverFrame(["type": "result", "id": "esc", "scene": "Juego", "ok": false, "error": "scene_not_found"])))
        XCTAssertEqual(h.presses.last?.id, key)
        XCTAssertEqual(h.presses.last?.outcome, .failed("Esa escena ya no existe en OBS"))
    }

    /// Toggle doble: el segundo toque recibe busy y el primero sigue esperando su resultado.
    func testDoubleToggleBusyResolvesTheSecondTap() {
        let h = Harness()
        let t = h.connectToWelcome()
        h.conn.press(id: "tx")
        h.conn.press(id: "tx")
        h.drain()
        h.emit(t, .data(serverFrame(["type": "result", "id": "tx", "ok": false, "error": "busy"])))
        XCTAssertEqual(h.presses.count, 1)
        h.emit(t, .data(serverFrame(["type": "result", "id": "tx", "ok": true])))
        XCTAssertEqual(h.presses.map { $0.outcome }, [.failed("Ocupado: espera a que termine lo anterior"), .ok])
    }
}

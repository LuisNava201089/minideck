import XCTest
import UIKit
@testable import MiniDeck

/// Mute del micrófono del equipo, del lado del iPad.
final class MicTests: XCTestCase {

    private func decode(_ json: String) throws -> ServerMessage {
        return try Messages.decode(Data(json.utf8))
    }

    func testMicStateDecodesOnlyRealBooleans() throws {
        XCTAssertEqual(try decode("{\"type\":\"micState\",\"muted\":true}"), .micState(muted: true))
        XCTAssertEqual(try decode("{\"type\":\"micState\",\"muted\":false}"), .micState(muted: false))
        for junk in ["null", "1", "\"true\""] {
            XCTAssertEqual(try decode("{\"type\":\"micState\",\"muted\":\(junk)}"), .micState(muted: nil))
        }
    }

    func testMicButtonShowsMicOffOnlyWhenMuted() {
        let cell = ButtonCell(frame: CGRect(x: 0, y: 0, width: 180, height: 126))
        let mic = DeckButton(id: "mic-pc", label: "Mic PC", color: "#475569", mic: true)
        cell.configure(with: mic, micMuted: true)
        XCTAssertEqual(cell.detailText, "MIC OFF")
        XCTAssertEqual(cell.contentView.backgroundColor, Theme.live)
        // El estado de OBS no toca un botón de micrófono.
        cell.updateObs(nil)
        XCTAssertEqual(cell.detailText, "MIC OFF")
        cell.updateMic(muted: false)
        XCTAssertNil(cell.detailText)
        XCTAssertNotEqual(cell.contentView.backgroundColor, Theme.live)
        cell.showProgress("paso 1/2")
        cell.updateMic(muted: true)
        XCTAssertEqual(cell.detailText, "paso 1/2")
        cell.flash(ok: true)
        XCTAssertEqual(cell.detailText, "MIC OFF")
        cell.updateMic(muted: nil)
        XCTAssertNil(cell.detailText)
        // Un botón cualquiera no se entera.
        cell.configure(with: DeckButton(id: "x", label: "Copiar", color: "#475569"), micMuted: true)
        cell.updateMic(muted: true)
        XCTAssertNil(cell.detailText)
    }

    func testMicStateBeforeWelcomeIsIgnoredAndAfterwardsDelivered() {
        let h = Harness()
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        let t = h.last
        h.emit(t, .ready)
        h.emit(t, .data(serverFrame(["type": "micState", "muted": true])))
        XCTAssertTrue(h.queue.sync { h.recorder.micStates }.isEmpty)
        h.emit(t, .data(welcomeFrame()))
        h.emit(t, .data(serverFrame(["type": "micState", "muted": true])))
        XCTAssertEqual(h.queue.sync { h.recorder.micStates }, [true])
    }

    func testWelcomeMarksMicButtons() throws {
        guard case .welcome(_, let profiles) = try decode("""
        {"type":"welcome","host":"x","profiles":[{"id":"general","name":"General","buttons":[
          {"id":"a","label":"A","color":"#000000","mic":true},{"id":"b","label":"B","color":"#000000","mic":1}]}]}
        """) else { return XCTFail("se esperaba welcome") }
        XCTAssertEqual(profiles.first?.buttons.map { $0.mic }, [true, false])
    }
}

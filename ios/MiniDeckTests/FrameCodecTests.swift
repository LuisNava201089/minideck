import XCTest
@testable import MiniDeck

final class FrameCodecTests: XCTestCase {

    private func frame(_ text: String) -> Data {
        return try! FrameCodec.encode(payload: Data(text.utf8))
    }

    func testEncoderWritesTypeAndBigEndianLength() throws {
        let data = try FrameCodec.encode(payload: Data(repeating: 0x41, count: 258))
        XCTAssertEqual(Array(data.prefix(5)), [0x01, 0x00, 0x00, 0x01, 0x02])
        XCTAssertEqual(data.count, 5 + 258)
    }

    func testEncoderRejectsOversizePayload() {
        let big = Data(count: FrameCodec.maxPayload + 1)
        XCTAssertThrowsError(try FrameCodec.encode(payload: big)) { error in
            XCTAssertEqual(error as? FrameError, .oversize(FrameCodec.maxPayload + 1))
        }
    }

    func testRoundTripJSON() throws {
        let data = try FrameCodec.encode(json: ["type": "ping"])
        let parser = FrameParser()
        parser.push(data)
        let payload = try XCTUnwrap(try parser.next())
        let json = try JSONSerialization.jsonObject(with: payload, options: []) as? [String: Any]
        XCTAssertEqual(json?["type"] as? String, "ping")
        XCTAssertNil(try parser.next())
    }

    func testFrameSplitByteByByte() throws {
        let data = frame("{\"type\":\"pong\"}")
        let parser = FrameParser()
        var results: [Data] = []
        for byte in data {
            parser.push(Data([byte]))
            if let payload = try parser.next() { results.append(payload) }
        }
        XCTAssertEqual(results, [Data("{\"type\":\"pong\"}".utf8)])
    }

    func testHeaderSplitAcrossChunks() throws {
        let data = frame("hola")
        let parser = FrameParser()
        parser.push(data.subdata(in: 0..<3))
        XCTAssertNil(try parser.next())
        parser.push(data.subdata(in: 3..<6))
        XCTAssertNil(try parser.next())
        parser.push(data.subdata(in: 6..<data.count))
        XCTAssertEqual(try parser.next(), Data("hola".utf8))
    }

    func testMultipleFramesInOneChunk() throws {
        var chunk = frame("a")
        chunk.append(frame(""))
        chunk.append(frame("ccc"))
        chunk.append(frame("dd").prefix(4)) // media cabecera del cuarto
        let parser = FrameParser()
        parser.push(chunk)
        XCTAssertEqual(try parser.next(), Data("a".utf8))
        XCTAssertEqual(try parser.next(), Data())
        XCTAssertEqual(try parser.next(), Data("ccc".utf8))
        XCTAssertNil(try parser.next())
        parser.push(frame("dd").suffix(from: 4))
        XCTAssertEqual(try parser.next(), Data("dd".utf8))
    }

    func testChunkThatIsASliceWithNonZeroStartIndex() throws {
        // Un Data recortado no empieza en 0: el parser no debe crashear ni leer mal.
        var big = Data([0xFF, 0xFF, 0xFF])
        big.append(frame("xy"))
        let slice = big[3...]
        XCTAssertNotEqual(slice.startIndex, 0)
        let parser = FrameParser()
        parser.push(slice)
        XCTAssertEqual(try parser.next(), Data("xy".utf8))
    }

    func testOversizeDetectedFromHeaderAlone() {
        let parser = FrameParser(maxPayload: 1024)
        // Cabecera que anuncia 1025 bytes, sin payload.
        parser.push(Data([0x01, 0x00, 0x00, 0x04, 0x01]))
        XCTAssertThrowsError(try parser.next()) { error in
            XCTAssertEqual(error as? FrameError, .oversize(1025))
        }
        XCTAssertEqual(parser.bufferedCount, 0)
        // Queda inutilizable aunque luego lleguen frames válidos.
        parser.push(frame("ok"))
        XCTAssertThrowsError(try parser.next())
    }

    func testDefaultLimitIsOneMegabyte() {
        let parser = FrameParser()
        parser.push(Data([0x01, 0x00, 0x10, 0x00, 0x01])) // 1 MB + 1
        XCTAssertThrowsError(try parser.next())
    }

    func testUnknownTypeFailsBeforeFullHeader() {
        let parser = FrameParser()
        parser.push(Data([0x02]))
        XCTAssertThrowsError(try parser.next()) { error in
            XCTAssertEqual(error as? FrameError, .badType(0x02))
        }
    }

    // MARK: - Mensajes

    func testHelloShape() throws {
        let hello = Messages.hello(token: "test-token", version: "0.2.0")
        XCTAssertEqual(hello["type"] as? String, "hello")
        XCTAssertEqual(hello["client"] as? String, "ipad")
        XCTAssertEqual(hello["version"] as? String, "0.2.0")
    }

    func testDecodeWelcomeSkipsInvalidButtons() throws {
        let json = "{\"type\":\"welcome\",\"host\":\"pc\",\"buttons\":[{\"id\":\"a\",\"label\":\"A\",\"color\":\"#000000\"},5,{\"label\":\"sin id\"}]}"
        let message = try Messages.decode(Data(json.utf8))
        let general = DeckProfile(id: "general", name: "General", buttons: [DeckButton(id: "a", label: "A", color: "#000000")])
        XCTAssertEqual(message, .welcome(host: "pc", profiles: [general]))
    }

    func testDecodeResultWithNullId() throws {
        let message = try Messages.decode(Data("{\"type\":\"result\",\"id\":null,\"ok\":false,\"error\":\"bad_request\"}".utf8))
        XCTAssertEqual(message, .result(id: nil, ok: false, error: "bad_request"))
    }

    func testDecodeRejectsNonObject() {
        XCTAssertThrowsError(try Messages.decode(Data("[1,2]".utf8)))
        XCTAssertThrowsError(try Messages.decode(Data("{\"x\":1}".utf8)))
    }

    func testHexColor() {
        XCTAssertNotNil(HexColor.parse("#3B82F6"))
        XCTAssertNil(HexColor.parse("3B82F6"))
        XCTAssertNil(HexColor.parse("#GGGGGG"))
        XCTAssertNil(HexColor.parse("#FFF"))
    }
}

import XCTest
@testable import MiniDeck

/// Framing de imágenes y mensajes del espejo de pantalla.
final class ScreenProtocolTests: XCTestCase {

    // MARK: - Utilidades

    private func decode(_ json: String) throws -> ServerMessage {
        return try Messages.decode(Data(json.utf8))
    }

    private func monitorsAndError(_ json: String) throws -> (monitors: [ScreenMonitor], error: String?) {
        let message = try decode(json)
        guard case .screenList(let monitors, let error) = message else {
            XCTFail("se esperaba screenList: \(message)")
            return ([], nil)
        }
        return (monitors, error)
    }

    private func screenState(_ json: String) throws -> ScreenState {
        let message = try decode(json)
        guard case .screenState(let state) = message else {
            XCTFail("se esperaba screenState: \(message)")
            return ScreenState.inactive()
        }
        return state
    }

    private func bytes(_ count: Int, seed: Int) -> Data {
        var out = [UInt8]()
        out.reserveCapacity(count)
        for j in 0..<count {
            out.append(UInt8((seed + j) % 251))
        }
        return Data(out)
    }

    private func monitorJSON(_ fields: String) -> String {
        return "{\"type\":\"screenList\",\"monitors\":[\(fields)]}"
    }

    // MARK: - FrameParser

    func testDefaultParserStillRejectsImageFrame() throws {
        let parser = FrameParser()
        parser.push(try FrameCodec.encode(payload: Data([1, 2, 3]), type: FrameCodec.imageType))
        XCTAssertThrowsError(try parser.nextFrame()) { error in
            XCTAssertEqual(error as? FrameError, FrameError.badType(0x02))
        }
    }

    func testImageFrameWithAcceptsImages() throws {
        let parser = FrameParser(acceptsImages: true)
        let payload = bytes(300, seed: 7)
        parser.push(try FrameCodec.encode(payload: payload, type: FrameCodec.imageType))
        let frame = try parser.nextFrame()
        XCTAssertNotNil(frame)
        XCTAssertEqual(frame?.type, FrameCodec.imageType)
        XCTAssertEqual(frame?.payload, payload)
        XCTAssertNil(try parser.nextFrame())
    }

    private func mixedStream() throws -> (stream: Data, expected: [Frame]) {
        let a = Data("{\"type\":\"pong\"}".utf8)
        let b = bytes(500, seed: 1)
        let c = Data("{\"type\":\"ping\"}".utf8)
        let d = bytes(2000, seed: 9)
        var stream = Data()
        stream.append(try FrameCodec.encode(payload: a, type: FrameCodec.jsonType))
        stream.append(try FrameCodec.encode(payload: b, type: FrameCodec.imageType))
        stream.append(try FrameCodec.encode(payload: c, type: FrameCodec.jsonType))
        stream.append(try FrameCodec.encode(payload: d, type: FrameCodec.imageType))
        let expected: [Frame] = [
            Frame(type: FrameCodec.jsonType, payload: a),
            Frame(type: FrameCodec.imageType, payload: b),
            Frame(type: FrameCodec.jsonType, payload: c),
            Frame(type: FrameCodec.imageType, payload: d)
        ]
        return (stream, expected)
    }

    func testMixedStreamByteByByte() throws {
        let parser = FrameParser(acceptsImages: true)
        let (stream, expected) = try mixedStream()
        var got: [Frame] = []
        for i in 0..<stream.count {
            parser.push(stream.subdata(in: i..<(i + 1)))
            while let frame = try parser.nextFrame() {
                got.append(frame)
            }
        }
        XCTAssertEqual(got, expected)
    }

    func testMixedStreamInOneChunk() throws {
        let parser = FrameParser(acceptsImages: true)
        let (stream, expected) = try mixedStream()
        parser.push(stream)
        var got: [Frame] = []
        while let frame = try parser.nextFrame() {
            got.append(frame)
        }
        XCTAssertEqual(got, expected)
        XCTAssertEqual(parser.bufferedCount, 0)
    }

    func testUnknownTypeFailsEvenWithAcceptsImages() throws {
        let parser = FrameParser(acceptsImages: true)
        // 0x03 ya es el video H.264: el tipo desconocido es otro.
        parser.push(try FrameCodec.encode(payload: Data([1]), type: 0x04))
        XCTAssertThrowsError(try parser.nextFrame()) { error in
            XCTAssertEqual(error as? FrameError, FrameError.badType(0x04))
        }
    }

    func testBufferedCountReturnsToZero() throws {
        let parser = FrameParser(acceptsImages: true)
        parser.push(try FrameCodec.encode(payload: bytes(50, seed: 3), type: FrameCodec.imageType))
        XCTAssertEqual(parser.bufferedCount, 55)
        _ = try parser.nextFrame()
        XCTAssertEqual(parser.bufferedCount, 0)
    }

    func testTwoHundredFramesInMisalignedChunks() throws {
        let parser = FrameParser(acceptsImages: true)
        var stream = Data()
        var expected: [Frame] = []
        for i in 0..<200 {
            let size = (i * 37) % 3000 + 1
            let type: UInt8 = i % 2 == 0 ? FrameCodec.imageType : FrameCodec.jsonType
            let payload = bytes(size, seed: i)
            stream.append(try FrameCodec.encode(payload: payload, type: type))
            expected.append(Frame(type: type, payload: payload))
        }
        var got: [Frame] = []
        var offset = 0
        while offset < stream.count {
            let end = min(offset + 1000, stream.count)
            parser.push(stream.subdata(in: offset..<end))
            offset = end
            while let frame = try parser.nextFrame() {
                got.append(frame)
            }
        }
        XCTAssertEqual(got.count, 200)
        XCTAssertEqual(got, expected)
        XCTAssertEqual(parser.bufferedCount, 0)
    }

    func testImageFrameOverOneMegabyteFailsFromHeader() throws {
        let parser = FrameParser(acceptsImages: true)
        // 1 MB + 1 = 0x00100001; solo la cabecera, sin payload.
        parser.push(Data([0x02, 0x00, 0x10, 0x00, 0x01]))
        XCTAssertThrowsError(try parser.nextFrame()) { error in
            XCTAssertEqual(error as? FrameError, FrameError.oversize(FrameCodec.maxPayload + 1))
        }
    }

    func testLegacyNextStillReturnsPayload() throws {
        let parser = FrameParser()
        let payload = Data("{\"type\":\"pong\"}".utf8)
        parser.push(try FrameCodec.encode(payload: payload))
        let got = try parser.next()
        XCTAssertEqual(got, payload)
    }

    // MARK: - screenList

    func testScreenListValid() throws {
        let result = try monitorsAndError(monitorJSON("""
        {"index":0,"name":"Principal","width":1920,"height":1080},
        {"index":1,"name":"Lateral","width":1280,"height":720}
        """))
        XCTAssertNil(result.error)
        XCTAssertEqual(result.monitors, [
            ScreenMonitor(index: 0, name: "Principal", width: 1920, height: 1080),
            ScreenMonitor(index: 1, name: "Lateral", width: 1280, height: 720)
        ])
    }

    func testScreenListDuplicateIndexKeepsFirst() throws {
        let result = try monitorsAndError(monitorJSON("""
        {"index":1,"name":"Primero","width":10,"height":10},
        {"index":1,"name":"Segundo","width":20,"height":20}
        """))
        XCTAssertEqual(result.monitors.count, 1)
        XCTAssertEqual(result.monitors.first?.name, "Primero")
    }

    func testScreenListDropsInvalidIndexes() throws {
        let bad = ["\"1\"", "-1", "16", "1.5", "true"]
        for index in bad {
            let result = try monitorsAndError(monitorJSON("{\"index\":\(index),\"name\":\"X\",\"width\":1,\"height\":1}"))
            XCTAssertTrue(result.monitors.isEmpty, "index \(index) debió descartarse")
        }
        // Y uno bueno junto a uno malo se queda.
        let mixed = try monitorsAndError(monitorJSON("""
        {"index":true,"name":"Malo"},{"index":2,"name":"Bueno","width":1,"height":1}
        """))
        XCTAssertEqual(mixed.monitors.map { $0.index }, [2])
    }

    func testScreenListCapsAtSixteen() throws {
        var items: [String] = []
        for i in 0..<20 {
            items.append("{\"index\":\(i),\"name\":\"M\(i)\",\"width\":1,\"height\":1}")
        }
        let result = try monitorsAndError(monitorJSON(items.joined(separator: ",")))
        XCTAssertEqual(result.monitors.count, 16)
        XCTAssertEqual(result.monitors.last?.index, 15)
    }

    func testScreenListEmptyNameDroppedAndLongNameTrimmed() throws {
        let long = String(repeating: "a", count: 100)
        let result = try monitorsAndError(monitorJSON("""
        {"index":0,"name":"","width":1,"height":1},
        {"index":1,"name":"\(long)","width":1,"height":1}
        """))
        XCTAssertEqual(result.monitors.count, 1)
        XCTAssertEqual(result.monitors.first?.index, 1)
        XCTAssertEqual(result.monitors.first?.name.count, 64)
    }

    func testScreenListInvalidSizeBecomesZero() throws {
        let result = try monitorsAndError(monitorJSON("""
        {"index":0,"name":"A","width":-5,"height":"x"},
        {"index":1,"name":"B","width":20000,"height":1.5}
        """))
        XCTAssertEqual(result.monitors.count, 2)
        XCTAssertEqual(result.monitors[0].width, 0)
        XCTAssertEqual(result.monitors[0].height, 0)
        XCTAssertEqual(result.monitors[1].width, 0)
        XCTAssertEqual(result.monitors[1].height, 0)
    }

    func testScreenListWithError() throws {
        let result = try monitorsAndError("{\"type\":\"screenList\",\"error\":\"screen_disabled\"}")
        XCTAssertEqual(result.error, "screen_disabled")
        XCTAssertTrue(result.monitors.isEmpty)
    }

    // MARK: - screenState

    func testScreenStateActiveComplete() throws {
        let state = try screenState("{\"type\":\"screenState\",\"active\":true,\"monitor\":1,\"width\":1024,\"height\":768,\"fps\":15}")
        XCTAssertEqual(state, ScreenState(active: true, monitor: 1, width: 1024, height: 768, fps: 15, error: nil))
    }

    func testScreenStateNumericActiveIsNotTrue() throws {
        let state = try screenState("{\"type\":\"screenState\",\"active\":1,\"monitor\":0}")
        XCTAssertFalse(state.active)
    }

    func testScreenStateMonitorOutOfRangeIsNil() throws {
        for value in ["16", "-1", "99", "1.5", "true", "\"1\""] {
            let state = try screenState("{\"type\":\"screenState\",\"active\":true,\"monitor\":\(value)}")
            XCTAssertNil(state.monitor, "monitor \(value)")
        }
    }

    func testScreenStateWithoutFieldsIsInactive() throws {
        let state = try screenState("{\"type\":\"screenState\"}")
        XCTAssertEqual(state, ScreenState.inactive())
    }

    func testScreenStateKeepsError() throws {
        let state = try screenState("{\"type\":\"screenState\",\"active\":false,\"error\":\"capture_failed\"}")
        XCTAssertEqual(state, ScreenState.inactive(error: "capture_failed"))
    }

    // MARK: - Mensajes del cliente

    func testScreenStartShape() {
        let message = Messages.screenStart(monitor: 2)
        XCTAssertEqual(message.count, 3)
        XCTAssertEqual(message["type"] as? String, "screen")
        XCTAssertEqual(message["action"] as? String, "start")
        XCTAssertEqual(message["monitor"] as? Int, 2)
    }

    func testScreenStopShape() {
        let message = Messages.screenStop
        XCTAssertEqual(message.count, 2)
        XCTAssertEqual(message["type"] as? String, "screen")
        XCTAssertEqual(message["action"] as? String, "stop")
    }

    func testScreenListRequestShape() {
        let yes = Messages.screenList(refresh: true)
        XCTAssertEqual(yes.count, 3)
        XCTAssertEqual(yes["type"] as? String, "screen")
        XCTAssertEqual(yes["action"] as? String, "list")
        XCTAssertEqual(yes["refresh"] as? Bool, true)
        let no = Messages.screenList(refresh: false)
        XCTAssertEqual(no["refresh"] as? Bool, false)
    }

    // MARK: - Frames de video (0x03)

    func testDefaultParserRejectsVideoFrame() throws {
        let parser = FrameParser()
        parser.push(H264Fixture.frame(H264Fixture.keyframe()))
        XCTAssertThrowsError(try parser.nextFrame()) { error in
            XCTAssertEqual(error as? FrameError, FrameError.badType(0x03))
        }
    }

    func testVideoFrameAcceptedWithAcceptsImages() throws {
        let parser = FrameParser(acceptsImages: true)
        let payload = H264Fixture.keyframe()
        parser.push(H264Fixture.frame(payload))
        let frame = try parser.nextFrame()
        XCTAssertEqual(frame?.type, FrameCodec.videoType)
        XCTAssertEqual(frame?.payload, payload)
        XCTAssertNil(try parser.nextFrame())
        XCTAssertEqual(parser.bufferedCount, 0)
    }

    func testVideoTypeConstantIsThree() {
        XCTAssertEqual(FrameCodec.videoType, 0x03)
    }

    func testVideoJsonAndImageInOneChunkKeepOrder() throws {
        let parser = FrameParser(acceptsImages: true)
        let json = Data("{\"type\":\"pong\"}".utf8)
        let video1 = H264Fixture.keyframe(time: 1)
        let image = bytes(120, seed: 4)
        let video2 = H264Fixture.pFrame(time: 2)
        var stream = Data()
        stream.append(H264Fixture.frame(video1))
        stream.append(try FrameCodec.encode(payload: json, type: FrameCodec.jsonType))
        stream.append(try FrameCodec.encode(payload: image, type: FrameCodec.imageType))
        stream.append(H264Fixture.frame(video2))
        parser.push(stream)
        var got: [Frame] = []
        while let frame = try parser.nextFrame() {
            got.append(frame)
        }
        XCTAssertEqual(got, [
            Frame(type: FrameCodec.videoType, payload: video1),
            Frame(type: FrameCodec.jsonType, payload: json),
            Frame(type: FrameCodec.imageType, payload: image),
            Frame(type: FrameCodec.videoType, payload: video2)
        ])
    }

    func testVideoFrameByteByByteArrivesOnce() throws {
        let parser = FrameParser(acceptsImages: true)
        let payload = H264Fixture.keyframe()
        let whole = H264Fixture.frame(payload)
        var got: [Frame] = []
        for i in 0..<whole.count {
            parser.push(whole.subdata(in: i..<(i + 1)))
            while let frame = try parser.nextFrame() {
                got.append(frame)
            }
        }
        XCTAssertEqual(got, [Frame(type: FrameCodec.videoType, payload: payload)])
    }

    func testVideoFrameOverOneMegabyteFailsFromHeader() {
        let parser = FrameParser(acceptsImages: true)
        parser.push(Data([0x03, 0x00, 0x10, 0x00, 0x01]))
        XCTAssertThrowsError(try parser.nextFrame()) { error in
            XCTAssertEqual(error as? FrameError, FrameError.oversize(FrameCodec.maxPayload + 1))
        }
    }

    // MARK: - screen start / resync con video

    func testScreenStartWithVideoShape() {
        let message = Messages.screenStart(monitor: 1, video: ScreenVideoRequest(width: 1440, height: 1080))
        XCTAssertEqual(message.count, 6)
        XCTAssertEqual(message["type"] as? String, "screen")
        XCTAssertEqual(message["action"] as? String, "start")
        XCTAssertEqual(message["monitor"] as? Int, 1)
        XCTAssertEqual(message["codec"] as? String, "h264")
        XCTAssertEqual(message["width"] as? Int, 1440)
        XCTAssertEqual(message["height"] as? Int, 1080)
        XCTAssertNil(message["fps"])
    }

    func testScreenStartWithVideoAndFpsHasSevenKeys() {
        let message = Messages.screenStart(monitor: 0, video: ScreenVideoRequest(width: 1280, height: 960, fps: 30))
        XCTAssertEqual(message.count, 7)
        XCTAssertEqual(message["fps"] as? Int, 30)
        XCTAssertEqual(message["codec"] as? String, "h264")
    }

    func testScreenStartWithoutVideoStillHasThreeKeys() {
        let message = Messages.screenStart(monitor: 2, video: nil)
        XCTAssertEqual(message.count, 3)
        XCTAssertNil(message["codec"])
        XCTAssertNil(message["width"])
        XCTAssertNil(message["height"])
    }

    func testScreenVideoRequestDefaultsToNoFps() {
        XCTAssertNil(ScreenVideoRequest(width: 1, height: 2).fps)
    }

    func testScreenResyncShape() {
        let message = Messages.screenResync
        XCTAssertEqual(message.count, 2)
        XCTAssertEqual(message["type"] as? String, "screen")
        XCTAssertEqual(message["action"] as? String, "resync")
    }

    func testScreenCodecRawValues() {
        XCTAssertEqual(ScreenCodec.h264.rawValue, "h264")
        XCTAssertEqual(ScreenCodec.jpeg.rawValue, "jpeg")
    }

    // MARK: - screenState con códec

    func testScreenStateWithH264AndBitrate() throws {
        let state = try screenState("""
        {"type":"screenState","active":true,"monitor":0,"width":1440,"height":1080,"fps":30,"codec":"h264","bitrate":6000}
        """)
        XCTAssertEqual(state, ScreenState(active: true, monitor: 0, width: 1440, height: 1080, fps: 30,
                                          error: nil, codec: .h264, bitrate: 6000, fallback: nil))
    }

    func testScreenStateUnknownOrMissingCodecIsJpeg() throws {
        XCTAssertEqual(try screenState("{\"type\":\"screenState\",\"active\":true,\"codec\":\"vp9\"}").codec, .jpeg)
        XCTAssertEqual(try screenState("{\"type\":\"screenState\",\"active\":true,\"codec\":5}").codec, .jpeg)
        XCTAssertEqual(try screenState("{\"type\":\"screenState\",\"active\":true}").codec, .jpeg)
        XCTAssertEqual(try screenState("{\"type\":\"screenState\",\"active\":true}").bitrate, 0)
    }

    func testScreenStateBitrateOutOfRangeIsZero() throws {
        for value in ["-1", "1000001", "1.5", "true", "\"9\""] {
            let state = try screenState("{\"type\":\"screenState\",\"active\":true,\"codec\":\"h264\",\"bitrate\":\(value)}")
            XCTAssertEqual(state.bitrate, 0, "bitrate \(value)")
        }
    }

    func testScreenStateKeepsFallback() throws {
        let state = try screenState("{\"type\":\"screenState\",\"active\":true,\"fallback\":\"h264_unavailable\"}")
        XCTAssertEqual(state.fallback, "h264_unavailable")
        XCTAssertEqual(state.codec, .jpeg)
        XCTAssertNil(try screenState("{\"type\":\"screenState\",\"active\":true,\"fallback\":7}").fallback)
        XCTAssertNil(try screenState("{\"type\":\"screenState\",\"active\":true}").fallback)
    }

    func testScreenStateFallbackIsTrimmed() throws {
        let long = String(repeating: "x", count: 200)
        let state = try screenState("{\"type\":\"screenState\",\"active\":true,\"fallback\":\"\(long)\"}")
        XCTAssertEqual(state.fallback?.count, Messages.maxMonitorName)
    }

    func testInactiveStateDefaultsNewFields() {
        let state = ScreenState.inactive()
        XCTAssertEqual(state.codec, .jpeg)
        XCTAssertEqual(state.bitrate, 0)
        XCTAssertNil(state.fallback)
    }

    // MARK: - pong con reloj del servidor

    func testPongWithServerTime() throws {
        XCTAssertEqual(try decode("{\"type\":\"pong\",\"t\":12345}"), ServerMessage.pong(serverTime: 12345))
        XCTAssertEqual(try decode("{\"type\":\"pong\",\"t\":0}"), ServerMessage.pong(serverTime: 0))
        XCTAssertEqual(try decode("{\"type\":\"pong\",\"t\":4294967295}"), ServerMessage.pong(serverTime: 4_294_967_295))
    }

    func testPongWithoutServerTime() throws {
        XCTAssertEqual(try decode("{\"type\":\"pong\"}"), ServerMessage.pong(serverTime: nil))
    }

    func testPongWithInvalidServerTimeIsNil() throws {
        for value in ["1.5", "-1", "true", "false", "\"5\"", "null", "4294967296", "[1]"] {
            XCTAssertEqual(try decode("{\"type\":\"pong\",\"t\":\(value)}"), ServerMessage.pong(serverTime: nil), "t \(value)")
        }
    }

    // MARK: - Aviso de respaldo

    func testScreenFallbackTexts() {
        let generic = Messages.screenFallbackText("algo_raro")
        let unavailable = Messages.screenFallbackText("h264_unavailable")
        let stalled = Messages.screenFallbackText("h264_stalled")
        XCTAssertNotEqual(unavailable, generic)
        XCTAssertNotEqual(stalled, generic)
        XCTAssertNotEqual(unavailable, stalled)
        XCTAssertEqual(Messages.screenFallbackText(nil), generic)
        XCTAssertFalse(generic.isEmpty)
    }

    // MARK: - Textos de error

    func testScreenErrorTexts() {
        let fallback = "No se pudo espejar la pantalla"
        let known = ["screen_disabled", "screen_unsupported", "ffmpeg_missing", "capture_failed",
                     "capture_stopped", "no_monitor", "bad_request", "offline"]
        var seen = Set<String>()
        for code in known {
            let text = Messages.screenErrorText(code)
            XCTAssertNotEqual(text, fallback, code)
            seen.insert(text)
        }
        XCTAssertEqual(seen.count, known.count)
        XCTAssertEqual(Messages.screenErrorText("algo_raro"), fallback)
        XCTAssertEqual(Messages.screenErrorText(nil), fallback)
    }
}

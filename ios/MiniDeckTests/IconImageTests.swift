import XCTest
import UIKit
@testable import MiniDeck

// MARK: - Ayudas

/// PNG real de `width`×`height` (escala 1), en el color `hue`.
func makeTestPNG(width: Int, height: Int, hue: CGFloat = 0.6) -> Data {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let size = CGSize(width: width, height: height)
    let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
        UIColor(hue: hue, saturation: 0.8, brightness: 0.9, alpha: 1).setFill()
        context.fill(CGRect(origin: .zero, size: size))
    }
    return image.pngData()!
}

/// Ícono número `index`: PNG distinto para cada uno, con su hash verdadero.
func testIcon(_ index: Int) -> (hash: String, png: Data) {
    let png = makeTestPNG(width: 4 + index % 200, height: 4 + index / 200)
    return (PNGCheck.sha256Hex(png), png)
}

/// Firma PNG correcta y basura después.
let fakePNG: Data = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) + Data(repeating: 0x41, count: 64)

func temporaryFolder() -> URL {
    return FileManager.default.temporaryDirectory.appendingPathComponent("minideck-test-" + UUID().uuidString)
}

/// Cola de fondo controlada por la prueba: los bloques corren solo con `drain()`.
final class ManualExecutor {
    private var blocks: [() -> Void] = []

    func run(_ block: @escaping () -> Void) {
        blocks.append(block)
    }

    func drain() {
        while !blocks.isEmpty {
            blocks.removeFirst()()
        }
    }
}

final class FakeIconRequester: IconImageRequesting {
    private(set) var requested: [String] = []

    func requestIconImage(hash: String) {
        requested.append(hash)
    }
}

final class IconRecorder: DeckIconDelegate {
    private(set) var states: [ConnectionState] = []
    private(set) var wanted: [[String]] = []
    private(set) var responses: [(hash: String?, png: Data?, error: String?)] = []

    func connection(_ connection: DeckConnection, iconsDidChange state: ConnectionState) {
        states.append(state)
    }

    func connection(_ connection: DeckConnection, wantsIconImages hashes: [String]) {
        wanted.append(hashes)
    }

    func connection(_ connection: DeckConnection, didReceiveIconImage hash: String?, png: Data?, error: String?) {
        responses.append((hash, png, error))
    }
}

// MARK: - Hash y PNG

final class IconHashAndPNGTests: XCTestCase {
    private let good = String(repeating: "a", count: 64)

    func testSha256KnownVector() {
        XCTAssertEqual(PNGCheck.sha256Hex(Data("abc".utf8)),
                       "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    }

    func testHashFormat() {
        XCTAssertTrue(IconHash.isValid(good))
        XCTAssertTrue(IconHash.isValid("0123456789abcdef" + String(repeating: "0", count: 48)))
        XCTAssertFalse(IconHash.isValid(nil))
        XCTAssertFalse(IconHash.isValid(""))
        XCTAssertFalse(IconHash.isValid(String(repeating: "a", count: 63)))
        XCTAssertFalse(IconHash.isValid(String(repeating: "a", count: 65)))
        XCTAssertFalse(IconHash.isValid(String(repeating: "A", count: 64)), "solo minúsculas")
        XCTAssertFalse(IconHash.isValid(String(repeating: "g", count: 64)))
        XCTAssertFalse(IconHash.isValid("../" + String(repeating: "a", count: 61)), "ruta hacia arriba")
        XCTAssertFalse(IconHash.isValid(String(repeating: "a", count: 60) + ".png"))
        XCTAssertFalse(IconHash.isValid(String(repeating: "a", count: 62) + "/a"))
    }

    func testRealPNGPasses() {
        let png = makeTestPNG(width: 16, height: 12)
        XCTAssertEqual(PNGCheck.dimensions(png)?.width, 16)
        XCTAssertEqual(PNGCheck.dimensions(png)?.height, 12)
        XCTAssertTrue(PNGCheck.isValid(png, hash: PNGCheck.sha256Hex(png)))
        let edge = makeTestPNG(width: 256, height: 256)
        XCTAssertTrue(PNGCheck.isValid(edge, hash: PNGCheck.sha256Hex(edge)), "256×256 es el borde permitido")
    }

    /// Ataque: firma correcta y basura, JPEG renombrado, vacío.
    func testFakePNGRejected() {
        XCTAssertNil(PNGCheck.dimensions(fakePNG))
        XCTAssertFalse(PNGCheck.isValid(fakePNG, hash: PNGCheck.sha256Hex(fakePNG)))
        let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0]) + Data(repeating: 0, count: 64)
        XCTAssertFalse(PNGCheck.isValid(jpeg, hash: PNGCheck.sha256Hex(jpeg)))
        XCTAssertFalse(PNGCheck.isValid(Data(), hash: PNGCheck.sha256Hex(Data())))
        // Firma y largo de IHDR correctos, pero el chunk no se llama IHDR.
        var renamed = makeTestPNG(width: 8, height: 8)
        renamed[12] = UInt8(ascii: "X")
        XCTAssertFalse(PNGCheck.isValid(renamed, hash: PNGCheck.sha256Hex(renamed)))
    }

    func testTooLargeSideRejected() {
        for (w, h) in [(257, 257), (257, 10), (10, 300)] {
            let png = makeTestPNG(width: w, height: h)
            XCTAssertFalse(PNGCheck.isValid(png, hash: PNGCheck.sha256Hex(png)), "\(w)×\(h)")
        }
    }

    func testHashMismatchRejected() {
        let png = makeTestPNG(width: 8, height: 8)
        XCTAssertFalse(PNGCheck.isValid(png, hash: good))
        XCTAssertFalse(PNGCheck.isValid(png, hash: "../" + String(PNGCheck.sha256Hex(png).dropFirst(3))))
    }

    func testOversizedBytesRejected() {
        var big = makeTestPNG(width: 8, height: 8)
        big.append(Data(count: PNGCheck.maxBytes))
        XCTAssertNotNil(PNGCheck.dimensions(big))
        XCTAssertFalse(PNGCheck.isValid(big, hash: PNGCheck.sha256Hex(big)))
    }
}

// MARK: - Mensajes

final class IconMessageTests: XCTestCase {
    private let good = String(repeating: "a", count: 64)
    private let good2 = String(repeating: "b", count: 64)

    private func decode(_ json: [String: Any]) -> ServerMessage? {
        guard let data = try? JSONSerialization.data(withJSONObject: json, options: []) else { return nil }
        return try? Messages.decode(data)
    }

    func testWelcomeReadsOnlyValidIconImage() {
        let buttons: [[String: Any]] = [
            ["id": "a", "label": "A", "color": "#3B82F6", "icon": "play", "iconImage": good],
            ["id": "b", "label": "B", "color": "#3B82F6", "iconImage": "../../etc/passwd"],
            ["id": "c", "label": "C", "color": "#3B82F6", "iconImage": 5],
            ["id": "f", "label": "F", "color": "#3B82F6", "type": "folder", "iconImage": good2,
             "buttons": [["id": "d", "label": "D", "color": "#3B82F6", "iconImage": good]]]
        ]
        guard case .welcome(_, let profiles)? = decode(["type": "welcome", "host": "x",
                                                         "profiles": [["id": "p", "name": "P", "buttons": buttons]]]) else {
            return XCTFail("no es welcome")
        }
        let list = profiles[0].buttons
        XCTAssertEqual(list.count, 4, "un iconImage malo no descarta el botón")
        XCTAssertEqual(list[0].iconImage, good)
        XCTAssertEqual(list[0].icon, "play")
        XCTAssertNil(list[1].iconImage)
        XCTAssertNil(list[2].iconImage)
        XCTAssertEqual(list[3].iconImage, good2)
        guard case .folder(let children) = list[3].kind else { return XCTFail("no es carpeta") }
        XCTAssertEqual(children.first?.iconImage, good)
    }

    func testIconImageResponse() {
        let png = makeTestPNG(width: 8, height: 8)
        XCTAssertEqual(decode(["type": "iconImage", "hash": good, "png": png.base64EncodedString()]),
                       ServerMessage.iconImage(hash: good, png: png, error: nil))
    }

    func testIconImageErrors() {
        XCTAssertEqual(decode(["type": "iconImage", "hash": good, "error": "not_found"]),
                       ServerMessage.iconImage(hash: good, png: nil, error: "not_found"))
        XCTAssertEqual(decode(["type": "iconImage", "hash": good, "error": "rate_limited"]),
                       ServerMessage.iconImage(hash: good, png: nil, error: "rate_limited"))
        XCTAssertEqual(decode(["type": "iconImage", "hash": NSNull(), "error": "bad_request"]),
                       ServerMessage.iconImage(hash: nil, png: nil, error: "bad_request"))
        XCTAssertEqual(decode(["type": "iconImage", "hash": good]),
                       ServerMessage.iconImage(hash: good, png: nil, error: "bad_response"))
    }

    /// Ataque: una respuesta gigante se rechaza sin decodificar el base64.
    func testGiantResponseRejected() {
        let giant = String(repeating: "A", count: Messages.maxIconBase64 + 4)
        XCTAssertEqual(decode(["type": "iconImage", "hash": good, "png": giant]),
                       ServerMessage.iconImage(hash: good, png: nil, error: "too_large"))
    }

    func testBadBase64() {
        XCTAssertEqual(decode(["type": "iconImage", "hash": good, "png": "%%%%"]),
                       ServerMessage.iconImage(hash: good, png: nil, error: "bad_png"))
    }

    /// Ataque: un hash con ruta en la respuesta no llega como hash.
    func testTraversalHashInResponseBecomesNil() {
        let png = makeTestPNG(width: 8, height: 8)
        XCTAssertEqual(decode(["type": "iconImage", "hash": "../../" + good, "png": png.base64EncodedString()]),
                       ServerMessage.iconImage(hash: nil, png: png, error: nil))
    }

    func testRequestShape() {
        let message = Messages.iconImage(hash: good)
        XCTAssertEqual(message["type"] as? String, "iconImage")
        XCTAssertEqual(message["hash"] as? String, good)
        XCTAssertEqual(message.count, 2)
    }
}

// MARK: - Caché en disco

final class IconDiskCacheTests: XCTestCase {
    private var folder: URL!
    private var date = Date(timeIntervalSince1970: 1_000_000)

    override func setUp() {
        super.setUp()
        folder = temporaryFolder()
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: folder)
        super.tearDown()
    }

    private func makeCache(maxFiles: Int = IconDiskCache.defaultMaxFiles,
                           maxBytes: Int = IconDiskCache.defaultMaxBytes) -> IconDiskCache {
        return IconDiskCache(directory: folder, maxFiles: maxFiles, maxBytes: maxBytes, now: { [unowned self] in self.date })
    }

    private func files() -> [String] {
        return ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).sorted()
    }

    func testLimits() {
        XCTAssertEqual(IconDiskCache.defaultMaxFiles, 512)
        XCTAssertEqual(IconDiskCache.defaultMaxBytes, 32 * 1024 * 1024)
    }

    func testStoreAndLoad() {
        let cache = makeCache()
        let icon = testIcon(1)
        XCTAssertTrue(cache.store(icon.png, hash: icon.hash))
        XCTAssertEqual(cache.load(icon.hash), icon.png)
        XCTAssertEqual(files(), [icon.hash + ".png"], "nombre = hash")
        XCTAssertEqual(cache.fileCount, 1)
        XCTAssertEqual(cache.totalBytes, icon.png.count)
    }

    /// Ataque: un PNG falso nunca se guarda.
    func testFakePNGNeverStored() {
        let cache = makeCache()
        XCTAssertFalse(cache.store(fakePNG, hash: PNGCheck.sha256Hex(fakePNG)))
        let large = makeTestPNG(width: 300, height: 300)
        XCTAssertFalse(cache.store(large, hash: PNGCheck.sha256Hex(large)))
        XCTAssertEqual(files(), [])
    }

    /// Ataque: un hash con ../ no toca el disco, ni para guardar ni para leer.
    func testTraversalHashNeverTouchesDisk() {
        let cache = makeCache()
        let icon = testIcon(2)
        let escape = "../" + String(icon.hash.dropFirst(3))
        XCTAssertFalse(cache.store(icon.png, hash: escape))
        XCTAssertNil(cache.load(escape))
        XCTAssertNil(cache.load("../../" + icon.hash))
        XCTAssertEqual(files(), [])
        let parent = folder.deletingLastPathComponent()
        XCTAssertFalse(FileManager.default.fileExists(atPath: parent.appendingPathComponent(String(icon.hash.dropFirst(3)) + ".png").path))
    }

    /// Un archivo corrupto en la caché se borra al leerlo.
    func testCorruptFileIsDeleted() throws {
        let cache = makeCache()
        let icon = testIcon(3)
        XCTAssertTrue(cache.store(icon.png, hash: icon.hash))
        try fakePNG.write(to: folder.appendingPathComponent(icon.hash + ".png"))
        XCTAssertNil(cache.load(icon.hash))
        XCTAssertEqual(files(), [])
    }

    func testOldestLeavesPastFileLimit() {
        let cache = makeCache(maxFiles: 3)
        let icons = (0..<4).map(testIcon)
        for icon in icons {
            XCTAssertTrue(cache.store(icon.png, hash: icon.hash))
            date = date.addingTimeInterval(60)
        }
        XCTAssertEqual(cache.fileCount, 3)
        XCTAssertNil(cache.load(icons[0].hash), "el más viejo sale primero")
        for icon in icons.dropFirst() {
            XCTAssertNotNil(cache.load(icon.hash))
        }
    }

    func testOldestLeavesPastByteLimit() {
        let icons = (10..<13).map(testIcon)
        let cache = makeCache(maxBytes: icons[1].png.count + icons[2].png.count)
        for icon in icons {
            XCTAssertTrue(cache.store(icon.png, hash: icon.hash))
            date = date.addingTimeInterval(60)
        }
        XCTAssertNil(cache.load(icons[0].hash))
        XCTAssertNotNil(cache.load(icons[1].hash))
        XCTAssertNotNil(cache.load(icons[2].hash))
        XCTAssertLessThanOrEqual(cache.totalBytes, icons[1].png.count + icons[2].png.count)
    }
}

// MARK: - Cola de pedidos

final class IconImageStoreTests: XCTestCase {
    private var folder: URL!
    private var disk: IconDiskCache!
    private var requester: FakeIconRequester!
    private var clock: FakeClock!
    private var store: IconImageStore!
    private var sample = IconImageStore.VideoSample(maxQueued: 0, overflows: 0)
    private var ready: [String] = []

    override func setUp() {
        super.setUp()
        folder = temporaryFolder()
        disk = IconDiskCache(directory: folder)
        requester = FakeIconRequester()
        clock = FakeClock()
        store = IconImageStore(requester: requester, disk: disk, clock: clock,
                               io: { $0() }, main: { $0() },
                               videoSample: { [unowned self] in self.sample })
        store.onImageReady = { [unowned self] hash in self.ready.append(hash) }
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: folder)
        super.tearDown()
    }

    func testRequestsOnlyMissingOneAtATime() {
        let cached = testIcon(0), a = testIcon(1), b = testIcon(2)
        XCTAssertTrue(disk.store(cached.png, hash: cached.hash))
        store.connectionChanged(connected: true)
        store.want([cached.hash, a.hash, b.hash, a.hash, "../" + String(a.hash.dropFirst(3))])
        XCTAssertEqual(requester.requested, [a.hash], "de a uno, sin el que ya está en disco")
        XCTAssertNotNil(store.image(for: cached.hash), "el del disco se usa sin pedirlo")
        store.received(hash: a.hash, png: a.png, error: nil)
        XCTAssertEqual(requester.requested, [a.hash, b.hash])
        XCTAssertNotNil(store.image(for: a.hash))
        XCTAssertTrue(ready.contains(a.hash))
        XCTAssertEqual(disk.load(a.hash), a.png, "lo recibido queda en disco")
    }

    func testNothingRequestedWhileDisconnected() {
        store.want([testIcon(1).hash])
        XCTAssertEqual(requester.requested, [])
    }

    /// Ataque: 300 íconos. Nunca más de uno en vuelo y cada hash una sola vez.
    func testThreeHundredIcons() {
        let icons = (0..<300).map(testIcon)
        store.connectionChanged(connected: true)
        store.want(icons.map { $0.hash })
        for (index, icon) in icons.enumerated() {
            XCTAssertEqual(requester.requested.count, index + 1)
            XCTAssertEqual(store.inFlight, icon.hash)
            store.received(hash: icon.hash, png: icon.png, error: nil)
        }
        XCTAssertNil(store.inFlight)
        XCTAssertEqual(requester.requested.count, 300)
        XCTAssertEqual(Set(requester.requested).count, 300)
        XCTAssertEqual(store.counters, IconImageStore.Counters(requested: 300, received: 300, failed: 0))
    }

    /// rate_limited: Lucide para ese y la cola sigue, sin reintento en bucle.
    func testRateLimitedNoRetryLoop() {
        let icons = (0..<3).map(testIcon)
        store.connectionChanged(connected: true)
        store.want(icons.map { $0.hash })
        store.received(hash: icons[0].hash, png: nil, error: "rate_limited")
        XCTAssertEqual(requester.requested, [icons[0].hash, icons[1].hash])
        XCTAssertNil(store.image(for: icons[0].hash))
        store.received(hash: icons[1].hash, png: icons[1].png, error: nil)
        store.received(hash: icons[2].hash, png: icons[2].png, error: nil)
        // Un segundo welcome con lo mismo no vuelve a pedir nada.
        store.want(icons.map { $0.hash })
        _ = store.image(for: icons[0].hash)
        XCTAssertEqual(requester.requested.count, 3)
        XCTAssertEqual(store.counters, IconImageStore.Counters(requested: 3, received: 2, failed: 1))
        // En la conexión siguiente se intenta una vez más.
        store.connectionChanged(connected: false)
        store.connectionChanged(connected: true)
        store.want([icons[0].hash])
        XCTAssertEqual(requester.requested.count, 4)
        XCTAssertEqual(requester.requested.last, icons[0].hash)
    }

    func testNotFoundAndErrorCountAsFailed() {
        let a = testIcon(1), b = testIcon(2)
        store.connectionChanged(connected: true)
        store.want([a.hash, b.hash])
        store.received(hash: a.hash, png: nil, error: "not_found")
        store.received(hash: b.hash, png: nil, error: "error")
        XCTAssertEqual(store.counters, IconImageStore.Counters(requested: 2, received: 0, failed: 2))
        XCTAssertNil(store.inFlight)
    }

    /// Ataque: PNG falso en la respuesta. No se guarda ni se dibuja.
    func testFakePNGResponseRejected() {
        let a = testIcon(1)
        store.connectionChanged(connected: true)
        store.want([a.hash])
        store.received(hash: a.hash, png: fakePNG, error: nil)
        XCTAssertNil(store.image(for: a.hash))
        XCTAssertNil(disk.load(a.hash))
        XCTAssertEqual(disk.fileCount, 0)
        XCTAssertEqual(store.counters.failed, 1)
    }

    /// Ataque: el PNG es válido pero no es el del hash pedido.
    func testWrongImageForHashRejected() {
        let a = testIcon(1), b = testIcon(2)
        store.connectionChanged(connected: true)
        store.want([a.hash])
        store.received(hash: a.hash, png: b.png, error: nil)
        XCTAssertNil(store.image(for: a.hash))
        XCTAssertEqual(store.counters.failed, 1)
    }

    func testOversizedImageRejected() {
        let png = makeTestPNG(width: 257, height: 257)
        let hash = PNGCheck.sha256Hex(png)
        store.connectionChanged(connected: true)
        store.want([hash])
        store.received(hash: hash, png: png, error: nil)
        XCTAssertNil(store.image(for: hash))
        XCTAssertEqual(store.counters.failed, 1)
    }

    func testAnswerForUnrequestedHashIgnored() {
        let a = testIcon(1), b = testIcon(2)
        store.connectionChanged(connected: true)
        store.want([a.hash])
        store.received(hash: b.hash, png: b.png, error: nil)
        store.received(hash: nil, png: nil, error: "bad_request")
        XCTAssertEqual(store.inFlight, a.hash)
        XCTAssertNil(store.image(for: b.hash))
        XCTAssertEqual(store.counters, IconImageStore.Counters(requested: 1, received: 0, failed: 0))
    }

    func testTimeoutMovesOnAndLateAnswerIgnored() {
        let a = testIcon(1), b = testIcon(2)
        store.connectionChanged(connected: true)
        store.want([a.hash, b.hash])
        clock.advance(by: IconImageStore.requestTimeout)
        XCTAssertEqual(store.inFlight, b.hash)
        XCTAssertEqual(store.counters.failed, 1)
        store.received(hash: a.hash, png: a.png, error: nil)
        XCTAssertNil(store.image(for: a.hash), "la respuesta tardía no cuenta")
        XCTAssertEqual(store.inFlight, b.hash)
    }

    func testDisconnectClearsQueueAndLateAnswerIgnored() {
        let a = testIcon(1), b = testIcon(2)
        store.connectionChanged(connected: true)
        store.want([a.hash, b.hash])
        store.connectionChanged(connected: false)
        XCTAssertNil(store.inFlight)
        XCTAssertEqual(store.queue, [])
        XCTAssertEqual(clock.pendingCount, 0, "sin timers vivos")
        store.received(hash: a.hash, png: a.png, error: nil)
        XCTAssertNil(store.image(for: a.hash))
        XCTAssertEqual(requester.requested, [a.hash])
    }

    func testMemoryWarningKeepsDisk() {
        let a = testIcon(1)
        store.connectionChanged(connected: true)
        store.want([a.hash])
        store.received(hash: a.hash, png: a.png, error: nil)
        store.didReceiveMemoryWarning()
        _ = store.image(for: a.hash)
        XCTAssertNotNil(store.image(for: a.hash), "vuelve del disco")
        XCTAssertEqual(requester.requested, [a.hash], "sin pedirla de nuevo")
    }

    // MARK: Revisión adversarial (carreras con la cola de fondo)

    /// Una validación que termina después de reconectar no deja el hash bloqueado en la conexión nueva.
    func testOldValidationDoesNotBlockNextConnection() {
        let io = ManualExecutor()
        let store = IconImageStore(requester: requester, disk: disk, clock: clock, io: { io.run($0) }, main: { $0() })
        let a = testIcon(1)
        store.connectionChanged(connected: true)
        store.want([a.hash])
        io.drain()
        XCTAssertEqual(requester.requested, [a.hash])
        store.received(hash: a.hash, png: fakePNG, error: nil)
        store.connectionChanged(connected: false)
        store.connectionChanged(connected: true)
        io.drain()
        XCTAssertEqual(store.counters.failed, 1)
        store.want([a.hash])
        io.drain()
        XCTAssertEqual(requester.requested, [a.hash, a.hash], "la conexión nueva lo intenta una vez")
    }

    /// Una lectura de disco que vuelve después de desconectar no manda nada.
    func testDiskMissAfterDisconnectRequestsNothing() {
        let io = ManualExecutor()
        let store = IconImageStore(requester: requester, disk: disk, clock: clock, io: { io.run($0) }, main: { $0() })
        store.connectionChanged(connected: true)
        store.want([testIcon(1).hash])
        store.connectionChanged(connected: false)
        io.drain()
        XCTAssertEqual(requester.requested, [])
        XCTAssertNil(store.inFlight)
    }

    /// Una imagen válida que termina de validarse tras desconectar igual se guarda y se muestra.
    func testValidImageFinishingAfterDisconnectIsKept() {
        let io = ManualExecutor()
        let store = IconImageStore(requester: requester, disk: disk, clock: clock, io: { io.run($0) }, main: { $0() })
        let a = testIcon(1)
        store.connectionChanged(connected: true)
        store.want([a.hash])
        io.drain()
        store.received(hash: a.hash, png: a.png, error: nil)
        store.connectionChanged(connected: false)
        io.drain()
        XCTAssertNotNil(store.image(for: a.hash))
        XCTAssertEqual(disk.load(a.hash), a.png)
    }

    func testNoImageForNilOrInvalidHash() {
        XCTAssertNil(store.image(for: nil))
        XCTAssertNil(store.image(for: "../x"))
    }

    /// La cola del video se fotografía al empezar a bajar íconos y se compara al terminar.
    func testVideoQueueDuringIcons() {
        let a = testIcon(1), b = testIcon(2), c = testIcon(3)
        sample = IconImageStore.VideoSample(maxQueued: 5, overflows: 1)
        store.connectionChanged(connected: true)
        store.want([a.hash, b.hash])
        sample = IconImageStore.VideoSample(maxQueued: 9, overflows: 3)
        store.received(hash: a.hash, png: a.png, error: nil)
        XCTAssertNil(store.videoDuringIcons, "todavía bajando")
        store.received(hash: b.hash, png: b.png, error: nil)
        XCTAssertEqual(store.videoDuringIcons?.before, IconImageStore.VideoSample(maxQueued: 5, overflows: 1))
        XCTAssertEqual(store.videoDuringIcons?.after, IconImageStore.VideoSample(maxQueued: 9, overflows: 3))
        XCTAssertEqual(store.videoDuringIcons?.text, "9 · desbordes: 2")
        // El máximo histórico no sube: solo se sabe la cota.
        store.want([c.hash])
        store.received(hash: c.hash, png: c.png, error: nil)
        XCTAssertEqual(store.videoDuringIcons?.text, "≤ 9 (no superó el máximo previo) · desbordes: 0")
    }

    func testDiagnosticsIconSection() {
        let a = testIcon(1), b = testIcon(2)
        store.connectionChanged(connected: true)
        store.want([a.hash, b.hash])
        store.received(hash: a.hash, png: a.png, error: nil)
        store.received(hash: b.hash, png: nil, error: "not_found")
        let h = Harness()
        let text = DiagnosticsReport.text(system: SystemSnapshot(appVersion: "0.7.0", build: "1", iosVersion: "12.5.7",
                                                                 model: "iPad4,4", uptime: 10, memoryMB: nil,
                                                                 maxMemoryMB: nil, cpuPercent: nil, thermal: "normal"),
                                          session: ScreenSession(connection: h.conn, clock: FakeClock()),
                                          stats: AppStats(), store: DeviceStore(defaults: UserDefaults(suiteName: "test.icons.diag")!),
                                          tokens: FakeTokenStore(),
                                          idle: IdleTimerController(provider: IconIdleProvider(), clock: FakeClock()),
                                          launchedAt: Date(), icons: store)
        XCTAssertTrue(text.contains("Íconos"))
        XCTAssertTrue(text.contains("pedidos: 2 · recibidos: 1 · fallidos: 1"), text)
        XCTAssertTrue(text.contains("cola máxima del video mientras se bajaban íconos: "), text)
    }
}

private final class IconIdleProvider: IdleTimerProvider {
    var isIdleTimerDisabled = false
}

// MARK: - Conexión

final class IconConnectionTests: XCTestCase {
    private let good = String(repeating: "a", count: 64)
    private let good2 = String(repeating: "b", count: 64)

    func testWelcomeHandsValidHashesToIconDelegate() {
        let h = Harness()
        let recorder = IconRecorder()
        h.conn.iconDelegate = recorder
        h.conn.setTarget(Harness.deviceA)
        h.drain()
        let transport = h.last
        h.emit(transport, .ready)
        let buttons: [[String: Any]] = [
            ["id": "a", "label": "A", "color": "#3B82F6", "iconImage": good],
            ["id": "x", "label": "X", "color": "#3B82F6", "iconImage": "../x"],
            ["id": "f", "label": "F", "color": "#3B82F6", "type": "folder",
             "buttons": [["id": "d", "label": "D", "color": "#3B82F6", "iconImage": good2],
                         ["id": "e", "label": "E", "color": "#3B82F6", "iconImage": good]]]
        ]
        h.emit(transport, .data(welcomeFrame(buttons: buttons)))
        h.drain()
        XCTAssertEqual(h.queue.sync { recorder.wanted }, [[good, good2]])
        XCTAssertEqual(h.queue.sync { recorder.states.last }, ConnectionState.connected(host: "equipo-prueba"))
    }

    func testRequestSendsOnlyValidHashWhenConnected() {
        let h = Harness()
        h.conn.requestIconImage(hash: good)
        h.drain()
        XCTAssertEqual(h.madeCount, 0)
        let transport = h.connectToWelcome()
        h.conn.requestIconImage(hash: good)
        h.conn.requestIconImage(hash: "../" + good)
        h.drain()
        let sent = h.sent(transport).filter { $0["type"] as? String == "iconImage" }
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent.first?["hash"] as? String, good)
    }

    func testResponseReachesIconDelegate() {
        let h = Harness()
        let recorder = IconRecorder()
        h.conn.iconDelegate = recorder
        let transport = h.connectToWelcome()
        let png = makeTestPNG(width: 8, height: 8)
        h.emit(transport, .data(serverFrame(["type": "iconImage", "hash": good, "png": png.base64EncodedString()])))
        h.emit(transport, .data(serverFrame(["type": "iconImage", "hash": good2, "error": "rate_limited"])))
        h.drain()
        let responses = h.queue.sync { recorder.responses }
        XCTAssertEqual(responses.count, 2)
        XCTAssertEqual(responses.first?.png, png)
        XCTAssertEqual(responses.last?.error, "rate_limited")
    }
}

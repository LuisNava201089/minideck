import XCTest
import UIKit
@testable import MiniDeck

// MARK: - Ayudas

/// El ejemplo del README (valores ficticios).
let sampleMetricsJSON: [String: Any] = [
    "type": "metrics", "host": "MiPC", "cpu": 23.5, "ramUsed": 8192, "ramTotal": 16384,
    "gpu": 40, "gpuTemp": 61, "gpuName": "NVIDIA GeForce RTX 4070", "gpuPower": 120.5,
    "vramUsed": 2048, "vramTotal": 8192,
    "disks": [["name": "C:", "usedPct": 70, "total": 953869]],
    "netRx": 1_260_000, "netTx": 80_000,
    "mirror": ["live": true, "fps": 29.8, "encoder": "h264"],
    "cpuTemp": NSNull(), "ts": 1_700_000_000_000
]

let sampleMetrics = HostMetrics(host: "MiPC", cpu: 23.5, cpuTemp: nil, ramUsed: 8192, ramTotal: 16384,
                                gpu: 40, gpuTemp: 61, gpuName: "NVIDIA GeForce RTX 4070", gpuPower: 120.5,
                                vramUsed: 2048, vramTotal: 8192,
                                disks: [HostMetrics.Disk(name: "C:", usedPct: 70, totalMiB: 953869)],
                                netRx: 1_260_000, netTx: 80_000,
                                mirror: HostMetrics.Mirror(live: true, fps: 29.8, encoder: "h264"))

final class FakeMetricsSender: MetricsSending {
    private(set) var sent: [String] = []

    func subscribeMetrics() {
        sent.append("sub")
    }

    func unsubscribeMetrics() {
        sent.append("unsub")
    }
}

final class MetricsRecorder: DeckMetricsDelegate {
    private(set) var states: [ConnectionState] = []
    private(set) var metrics: [HostMetrics] = []
    private(set) var unavailable = 0

    func connection(_ connection: DeckConnection, metricsDidChange state: ConnectionState) {
        states.append(state)
    }

    func connection(_ connection: DeckConnection, didReceive metrics: HostMetrics) {
        self.metrics.append(metrics)
    }

    func connectionMetricsUnavailable(_ connection: DeckConnection) {
        unavailable += 1
    }
}

// MARK: - Mensaje

final class HostMetricsTests: XCTestCase {
    func testParsesTheSample() {
        XCTAssertEqual(HostMetrics.parse(sampleMetricsJSON), sampleMetrics)
    }

    func testDecodeMetricsMessage() throws {
        let data = try JSONSerialization.data(withJSONObject: sampleMetricsJSON, options: [])
        XCTAssertEqual(try Messages.decode(data), ServerMessage.metrics(sampleMetrics))
    }

    /// Ataque: todo null. Nada se vuelve 0.
    func testAllNull() {
        var json: [String: Any] = ["type": "metrics", "ts": 1]
        for key in ["host", "cpu", "cpuTemp", "ramUsed", "ramTotal", "gpu", "gpuTemp", "gpuName", "gpuPower",
                    "vramUsed", "vramTotal", "disks", "netRx", "netTx", "mirror"] {
            json[key] = NSNull()
        }
        XCTAssertEqual(HostMetrics.parse(json), HostMetrics())
        XCTAssertEqual(HostMetrics.parse(["type": "metrics"]), HostMetrics())
    }

    func testOutOfRangeOrWrongTypeBecomesNull() {
        let metrics = HostMetrics.parse([
            "cpu": 150, "gpu": -1, "gpuTemp": "61", "netRx": true, "netTx": -5,
            "ramUsed": 20000, "ramTotal": 16384,
            "vramUsed": 4096, "vramTotal": 2048,
            "gpuPower": 1e9, "host": 12
        ])
        XCTAssertNil(metrics.cpu)
        XCTAssertNil(metrics.gpu)
        XCTAssertNil(metrics.gpuTemp, "un texto no es un número")
        XCTAssertNil(metrics.netRx, "un Bool no es un número")
        XCTAssertNil(metrics.netTx)
        XCTAssertNil(metrics.ramUsed, "usada mayor que total: las dos fuera")
        XCTAssertNil(metrics.ramTotal)
        XCTAssertNil(metrics.vramUsed)
        XCTAssertNil(metrics.vramTotal)
        XCTAssertNil(metrics.gpuPower)
        XCTAssertNil(metrics.host)
    }

    func testDisksAndTextsCapped() {
        let disks = (0..<50).map { ["name": String(repeating: "D", count: 100) + "\($0)", "usedPct": 10, "total": 1000] as [String: Any] }
        let metrics = HostMetrics.parse(["disks": disks, "gpuName": String(repeating: "G", count: 500),
                                         "host": String(repeating: "H", count: 500)])
        XCTAssertEqual(metrics.disks?.count, HostMetrics.maxDisks)
        XCTAssertTrue(metrics.disks?.allSatisfy { $0.name.count <= HostMetrics.maxDiskName } ?? false)
        XCTAssertEqual(metrics.gpuName?.count, HostMetrics.maxText)
        XCTAssertEqual(metrics.host?.count, HostMetrics.maxText)
        XCTAssertNil(HostMetrics.parse(["disks": []]).disks, "lista vacía = sin discos")
    }

    func testMirrorFields() {
        let off = HostMetrics.parse(["mirror": ["live": false, "fps": NSNull(), "encoder": NSNull()]])
        XCTAssertEqual(off.mirror, HostMetrics.Mirror(live: false, fps: nil, encoder: nil))
        let odd = HostMetrics.parse(["mirror": ["live": 1, "fps": 9999, "encoder": "vp9"]])
        XCTAssertNil(odd.mirror, "sin ningún campo válido, la tarjeta no tiene nada")
    }
}

// MARK: - Tarjetas

final class MetricsCardsTests: XCTestCase {
    func testFullSampleShowsEveryCard() {
        let cards = MetricsCards.make(sampleMetrics)
        XCTAssertEqual(cards.map { $0.kind }, [.header, .cpu, .gpu, .memory, .network, .disks, .mirror])
        XCTAssertEqual(cards.first?.rows.first?.value, "MiPC")
        XCTAssertEqual(cards.first?.subtitle, "se actualiza cada 2 s")
    }

    /// Ataque: todo null. Queda solo el encabezado, con "—", y ningún 0.
    func testAllNullShowsOnlyHeader() {
        let cards = MetricsCards.make(HostMetrics())
        XCTAssertEqual(cards.map { $0.kind }, [.header])
        XCTAssertEqual(cards.first?.rows.first?.value, MetricsCards.dash)
        XCTAssertEqual(cards.first?.subtitle, "se actualiza cada 2 s")
        XCTAssertFalse(cards.flatMap { $0.rows }.contains { $0.value.hasPrefix("0") })
    }

    func testPartialCardShowsDash() {
        let cards = MetricsCards.make(HostMetrics(gpuName: "GPU de prueba"))
        XCTAssertEqual(cards.map { $0.kind }, [.header, .gpu])
        guard cards.count > 1 else { return XCTFail("falta la tarjeta GPU") }
        let gpu = cards[1]
        XCTAssertEqual(gpu.rows.first { $0.label == "Nombre" }?.value, "GPU de prueba")
        XCTAssertEqual(gpu.rows.first { $0.label == "Uso" }?.value, MetricsCards.dash)
        XCTAssertEqual(gpu.rows.first { $0.label == "Temperatura" }?.value, MetricsCards.dash)
    }

    func testFormats() {
        XCTAssertEqual(MetricsCards.percent(23.5), "23,5 %")
        XCTAssertEqual(MetricsCards.percent(nil), "—")
        XCTAssertEqual(MetricsCards.mib(8192), "8,0 GB")
        XCTAssertEqual(MetricsCards.mib(512), "512 MB")
        XCTAssertEqual(MetricsCards.mib(953_869), "931,5 GB")
        XCTAssertEqual(MetricsCards.mib(2_097_152), "2,0 TB")
        XCTAssertEqual(MetricsCards.mib(nil), "—")
        XCTAssertEqual(MetricsCards.rate(1_260_000), "1,3 MB/s")
        XCTAssertEqual(MetricsCards.rate(80_000), "80,0 KB/s")
        XCTAssertEqual(MetricsCards.rate(500), "500 B/s")
        XCTAssertEqual(MetricsCards.rate(nil), "—")
        XCTAssertEqual(MetricsCards.temperature(61), "61 °C")
        XCTAssertEqual(MetricsCards.watts(120.5), "120,5 W")
    }

    func testMemoryAndDisksRows() {
        let cards = MetricsCards.make(sampleMetrics)
        let memory = cards.first { $0.kind == .memory }
        XCTAssertEqual(memory?.rows.first { $0.label == "Usada" }?.value, "8,0 GB de 16,0 GB")
        XCTAssertEqual(memory?.rows.first { $0.label == "Uso" }?.value, "50,0 %")
        let disks = cards.first { $0.kind == .disks }
        XCTAssertEqual(disks?.rows.first?.label, "C:")
        XCTAssertEqual(disks?.rows.first?.value, "70,0 % de 931,5 GB")
        let mirror = cards.first { $0.kind == .mirror }
        XCTAssertEqual(mirror?.rows.first { $0.label == "Estado" }?.value, "En vivo")
        XCTAssertEqual(mirror?.rows.first { $0.label == "Codificador" }?.value, "H.264")
    }
}

// MARK: - Suscripción

final class MetricsSubscriptionTests: XCTestCase {
    private var sender: FakeMetricsSender!
    private var clock: FakeClock!
    private var sub: MetricsSubscription!
    private var shown: [MetricsSubscription.Display] = []

    override func setUp() {
        super.setUp()
        sender = FakeMetricsSender()
        clock = FakeClock()
        sub = MetricsSubscription(sender: sender, clock: clock)
        sub.onDisplay = { [unowned self] display in self.shown.append(display) }
    }

    private func connect() {
        sub.connectionChanged(.connected(host: "x"))
    }

    func testSubscribesOnlyVisibleForegroundAndConnected() {
        sub.setVisible(true)
        XCTAssertEqual(sender.sent, [], "sin conexión no se suscribe")
        connect()
        XCTAssertEqual(sender.sent, ["sub"])
        XCTAssertTrue(sub.isSubscribed)
        sub.setVisible(true)
        connect()
        XCTAssertEqual(sender.sent, ["sub"], "un subscribe repetido no se reenvía")
    }

    func testHiddenPageNeverSubscribes() {
        connect()
        sub.setForeground(false)
        sub.setForeground(true)
        XCTAssertEqual(sender.sent, [])
    }

    func testLeavingThePageUnsubscribes() {
        connect()
        sub.setVisible(true)
        sub.setVisible(false)
        XCTAssertEqual(sender.sent, ["sub", "unsub"])
        XCTAssertFalse(sub.isSubscribed)
        XCTAssertEqual(clock.pendingCount, 0, "sin el vigilante de 6 s")
    }

    /// Segundo plano: desuscribe; al volver, un solo subscribe.
    func testBackgroundUnsubscribes() {
        connect()
        sub.setVisible(true)
        sub.setForeground(false)
        XCTAssertEqual(sender.sent, ["sub", "unsub"])
        sub.setForeground(false)
        XCTAssertEqual(sender.sent, ["sub", "unsub"])
        sub.setForeground(true)
        XCTAssertEqual(sender.sent, ["sub", "unsub", "sub"])
    }

    func testDisconnectSendsNothingAndResubscribesOnce() {
        connect()
        sub.setVisible(true)
        sub.connectionChanged(.waitingRetry(seconds: 2, reason: "x"))
        XCTAssertEqual(sender.sent, ["sub"], "con el socket caído no se manda nada")
        XCTAssertFalse(sub.isSubscribed)
        XCTAssertEqual(sub.display, .noData)
        XCTAssertEqual(clock.pendingCount, 0, "el vigilante no queda vivo sin conexión")
        sub.connectionChanged(.connecting)
        sub.connectionChanged(.handshaking)
        XCTAssertEqual(sender.sent, ["sub"])
        connect()
        XCTAssertEqual(sender.sent, ["sub", "sub"])
    }

    /// Revisión adversarial: al volver al frente con la conexión todavía en pausa
    /// no se manda nada; el subscribe sale con el .connected.
    func testReturnFromBackgroundWaitsForConnected() {
        connect()
        sub.setVisible(true)
        sub.setForeground(false)
        sub.connectionChanged(.paused)
        sub.setForeground(true)
        XCTAssertEqual(sender.sent, ["sub", "unsub"])
        sub.connectionChanged(.connecting)
        connect()
        XCTAssertEqual(sender.sent, ["sub", "unsub", "sub"])
    }

    /// Revisión adversarial: un vigilante viejo no pisa los datos de una suscripción nueva.
    func testOldWatchdogDoesNotFireOnNewSubscription() {
        connect()
        sub.setVisible(true)
        clock.advance(by: 4)
        sub.setVisible(false)
        sub.setVisible(true)
        clock.advance(by: 3)
        XCTAssertEqual(sub.display, .waiting, "el plazo empezó de nuevo con la suscripción nueva")
        clock.advance(by: 3.1)
        XCTAssertEqual(sub.display, .noData)
    }

    func testNoDataAfterSixSeconds() {
        connect()
        sub.setVisible(true)
        XCTAssertEqual(sub.display, .waiting)
        clock.advance(by: 5.9)
        XCTAssertEqual(sub.display, .waiting)
        clock.advance(by: 0.2)
        XCTAssertEqual(sub.display, .noData)
        sub.received(sampleMetrics)
        XCTAssertEqual(sub.display, .data(sampleMetrics))
        clock.advance(by: 5.9)
        XCTAssertEqual(sub.display, .data(sampleMetrics), "cada dato reinicia el plazo")
        clock.advance(by: 0.2)
        XCTAssertEqual(sub.display, .noData)
        XCTAssertEqual(shown.last, .noData)
    }

    func testMetricsDisabledShowsNoData() {
        connect()
        sub.setVisible(true)
        sub.unavailable()
        XCTAssertEqual(sub.display, .noData)
    }

    func testLateMetricsAfterUnsubscribeIgnored() {
        connect()
        sub.setVisible(true)
        sub.setVisible(false)
        sub.received(sampleMetrics)
        XCTAssertNotEqual(sub.display, .data(sampleMetrics))
    }

    func testAllNullMetricsAreShownAsData() {
        connect()
        sub.setVisible(true)
        sub.received(HostMetrics())
        XCTAssertEqual(sub.display, .data(HostMetrics()))
    }
}

// MARK: - Conexión y ciclo de vida

final class MetricsConnectionTests: XCTestCase {
    func testSubscribeSendsOnlyWhenConnected() {
        let h = Harness()
        h.conn.subscribeMetrics()
        h.drain()
        XCTAssertEqual(h.madeCount, 0)
        let transport = h.connectToWelcome()
        h.conn.subscribeMetrics()
        h.conn.unsubscribeMetrics()
        h.drain()
        XCTAssertEqual(Array(h.sentTypes(transport).suffix(2)), ["metrics_subscribe", "metrics_unsubscribe"])
    }

    func testMetricsAndDisabledReachTheDelegate() {
        let h = Harness()
        let recorder = MetricsRecorder()
        h.conn.metricsDelegate = recorder
        let transport = h.connectToWelcome()
        h.emit(transport, .data(serverFrame(sampleMetricsJSON)))
        h.emit(transport, .data(serverFrame(["type": "error", "error": "metrics_disabled"])))
        h.drain()
        XCTAssertEqual(h.queue.sync { recorder.metrics }, [sampleMetrics])
        XCTAssertEqual(h.queue.sync { recorder.unavailable }, 1)
        XCTAssertEqual(h.state, ConnectionState.connected(host: "equipo-prueba"), "metrics_disabled no corta la conexión")
        XCTAssertEqual(h.queue.sync { recorder.states.last }, ConnectionState.connected(host: "equipo-prueba"))
    }

    /// Segundo plano: el unsubscribe sale antes de cerrar el socket.
    func testBackgroundSendsUnsubscribeBeforeClosing() {
        let h = Harness()
        let sub = MetricsSubscription(sender: h.conn, clock: FakeClock())
        h.conn.metricsDelegate = sub
        let transport = h.connectToWelcome()
        h.drain()
        sub.setVisible(true)
        h.drain()
        XCTAssertEqual(h.sentTypes(transport).last, "metrics_subscribe")
        AppDelegate.enterBackground(screen: nil, metrics: sub, connection: h.conn)
        h.drain()
        XCTAssertEqual(h.sentTypes(transport).last, "metrics_unsubscribe")
        XCTAssertTrue(h.queue.sync { transport.cancelled })
        XCTAssertFalse(sub.isSubscribed)
    }

    /// La página Métricas se suscribe solo mientras está a la vista.
    func testMetricsPageDrivesTheSubscription() {
        let defaults = UserDefaults(suiteName: "test.metrics.page")!
        let h = Harness()
        let sender = FakeMetricsSender()
        let sub = MetricsSubscription(sender: sender, clock: FakeClock())
        // El contenedor espera 1 s con Métricas asentada antes de suscribir (verificador, punto 5).
        let clock = FakeClock()
        let root = RootContainerViewController(store: DeviceStore(defaults: defaults), tokens: FakeTokenStore(),
                                               idleTimer: IdleTimerController(provider: MetricsIdleProvider(), clock: FakeClock()),
                                               launchedAt: Date(), connection: h.conn,
                                               screenSession: ScreenSession(connection: h.conn, clock: FakeClock()),
                                               settings: AppSettings(defaults: defaults), clock: clock,
                                               metricsSubscription: sub)
        // Los avisos de la conexión se entregan a mano en el hilo principal.
        h.conn.metricsDelegate = nil
        h.conn.iconDelegate = nil
        root.view.frame = CGRect(x: 0, y: 0, width: 1024, height: 768)
        root.view.layoutIfNeeded()
        root.beginAppearanceTransition(true, animated: false)
        root.endAppearanceTransition()
        sub.connectionChanged(.connected(host: ""))
        XCTAssertEqual(sender.sent, [], "con la Botonera a la vista, nada")
        root.select(.metrics)
        clock.advance(by: RootContainerViewController.metricsDwellTime)
        XCTAssertEqual(sender.sent, ["sub"])
        root.select(.screen)
        XCTAssertEqual(sender.sent, ["sub", "unsub"])
        sub.received(sampleMetrics)
        root.select(.metrics)
        clock.advance(by: RootContainerViewController.metricsDwellTime)
        sub.received(sampleMetrics)
        XCTAssertEqual(root.metrics.visibleCards.count, 7)
        sub.received(HostMetrics())
        XCTAssertEqual(root.metrics.visibleCards.map { $0.kind }, [.header])
        defaults.removePersistentDomain(forName: "test.metrics.page")
    }

    /// Regresión (captura del intento 1): la cifra grande de "Uso" se montaba
    /// sobre la fila de arriba. Ninguna etiqueta se sale de su fila.
    func testBigFiguresStayInsideTheirRow() {
        let view = MetricsViewController(subscription: nil)
        view.view.frame = CGRect(x: 0, y: 0, width: 1024, height: 768)
        view.loadViewIfNeeded()
        view.render(.data(sampleMetrics))
        view.view.layoutIfNeeded()
        func all(_ root: UIView) -> [UIView] { return [root] + root.subviews.flatMap(all) }
        let lines = all(view.view).compactMap { $0 as? UIStackView }.filter {
            $0.axis == .horizontal && $0.arrangedSubviews.count == 2 && $0.arrangedSubviews.allSatisfy { $0 is UILabel }
        }
        XCTAssertGreaterThan(lines.count, 10)
        for line in lines {
            for label in line.arrangedSubviews where !label.isHidden {
                XCTAssertGreaterThanOrEqual(label.frame.minY, -0.5, (label as? UILabel)?.text ?? "")
                XCTAssertLessThanOrEqual(label.frame.maxY, line.bounds.height + 0.5, (label as? UILabel)?.text ?? "")
            }
        }
    }

    func testMetricsViewShowsNoDataText() {
        let view = MetricsViewController(subscription: nil)
        view.loadViewIfNeeded()
        view.render(.noData)
        XCTAssertEqual(view.statusText, "Sin datos del equipo")
        XCTAssertEqual(view.visibleCards, [])
        view.render(.data(sampleMetrics))
        XCTAssertNil(view.statusText)
        XCTAssertEqual(view.visibleCards.count, 7)
    }
}

private final class MetricsIdleProvider: IdleTimerProvider {
    var isIdleTimerDisabled = false
}

/// Verificador 5: Métricas se suscribe solo con la página asentada (sin
/// deslizamiento en curso) y a la vista 1 s o más. Asomarla al deslizar no suscribe.
final class MetricsSettleTests: XCTestCase {
    private let suite = "test.metrics.settle"
    private var defaults: UserDefaults!
    private var h: Harness!
    private var clock: FakeClock!
    private var sender: FakeMetricsSender!
    private var sub: MetricsSubscription!
    private var root: RootContainerViewController!

    override func setUp() {
        super.setUp()
        defaults = UserDefaults(suiteName: suite)
        defaults.removePersistentDomain(forName: suite)
        h = Harness()
        clock = FakeClock()
        sender = FakeMetricsSender()
        sub = MetricsSubscription(sender: sender, clock: clock)
        root = RootContainerViewController(store: DeviceStore(defaults: defaults), tokens: FakeTokenStore(),
                                           idleTimer: IdleTimerController(provider: MetricsIdleProvider(), clock: FakeClock()),
                                           launchedAt: Date(), connection: h.conn,
                                           screenSession: ScreenSession(connection: h.conn, clock: FakeClock()),
                                           settings: AppSettings(defaults: defaults), clock: clock,
                                           metricsSubscription: sub)
        h.conn.metricsDelegate = nil
        h.conn.iconDelegate = nil
        root.view.frame = CGRect(x: 0, y: 0, width: 1024, height: 768)
        root.view.layoutIfNeeded()
        root.beginAppearanceTransition(true, animated: false)
        root.endAppearanceTransition()
        sub.connectionChanged(.connected(host: ""))
    }

    override func tearDown() {
        root = nil
        sub = nil
        h = nil
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    private var width: CGFloat {
        return root.scrollView.bounds.width
    }

    /// El dedo mueve el contenido hasta `page` (fracción de página), sin soltar.
    private func drag(to page: CGFloat) {
        root.scrollView.contentOffset = CGPoint(x: width * page, y: 0)
        root.scrollViewDidScroll(root.scrollView)
    }

    func testSettledOnMetricsSubscribesAfterOneSecond() {
        root.select(.metrics)
        XCTAssertEqual(sender.sent, [], "recién llegada no se suscribe")
        clock.advance(by: 0.9)
        XCTAssertEqual(sender.sent, [])
        clock.advance(by: 0.1)
        XCTAssertEqual(sender.sent, ["sub"], "asentada y a la vista 1 s")
        clock.advance(by: 5)
        XCTAssertEqual(sender.sent, ["sub"], "un solo subscribe")
    }

    func testPeekingAtMetricsWhileSwipingNeverSubscribes() {
        root.select(.screen)
        clock.advance(by: 2)
        root.scrollViewWillBeginDragging(root.scrollView)
        drag(to: 1.6)
        XCTAssertTrue(root.metrics.isViewLoaded)
        clock.advance(by: 3)
        XCTAssertEqual(sender.sent, [], "asomarla al deslizar no suscribe")
        drag(to: 1.0)
        root.scrollViewDidEndDragging(root.scrollView, willDecelerate: false)
        clock.advance(by: 3)
        XCTAssertEqual(sender.sent, [], "volvió a Pantalla: nada")
        XCTAssertEqual(root.currentPage, .screen)
    }

    func testDraggingOntoMetricsSubscribesOnlyOnceItSettles() {
        root.select(.screen)
        root.scrollViewWillBeginDragging(root.scrollView)
        drag(to: 2.0)
        clock.advance(by: 3)
        XCTAssertEqual(sender.sent, [], "con el dedo todavía encima no está asentada")
        root.scrollViewDidEndDragging(root.scrollView, willDecelerate: true)
        clock.advance(by: 3)
        XCTAssertEqual(sender.sent, [], "frenando todavía no está asentada")
        root.scrollViewDidEndDecelerating(root.scrollView)
        XCTAssertEqual(root.currentPage, .metrics)
        clock.advance(by: 0.5)
        XCTAssertEqual(sender.sent, [])
        clock.advance(by: 0.5)
        XCTAssertEqual(sender.sent, ["sub"])
    }

    func testLeavingBeforeOneSecondNeverSubscribes() {
        root.select(.metrics)
        clock.advance(by: 0.5)
        root.select(.screen)
        clock.advance(by: 3)
        XCTAssertEqual(sender.sent, [])
        root.select(.metrics)
        clock.advance(by: 0.5)
        root.scrollViewWillBeginDragging(root.scrollView)
        drag(to: 1.8)
        clock.advance(by: 3)
        XCTAssertEqual(sender.sent, [], "empezar a deslizar antes de 1 s cancela la espera")
    }

    func testLeavingAfterSubscribingUnsubscribesAndAPeekBackDoesNotChurn() {
        root.select(.metrics)
        clock.advance(by: 1)
        XCTAssertEqual(sender.sent, ["sub"])
        // Un deslizamiento que asoma Pantalla y vuelve: sigue suscrita, sin vaivén.
        root.scrollViewWillBeginDragging(root.scrollView)
        drag(to: 1.7)
        drag(to: 2.0)
        root.scrollViewDidEndDragging(root.scrollView, willDecelerate: false)
        clock.advance(by: 2)
        XCTAssertEqual(sender.sent, ["sub"])
        root.select(.screen)
        XCTAssertEqual(sender.sent, ["sub", "unsub"], "al salir de la página se desuscribe")
        clock.advance(by: 3)
        XCTAssertEqual(sender.sent, ["sub", "unsub"])
    }

    /// Revisión adversarial: un toque a la barra a mitad del frenado corta el
    /// paginado sin que llegue su fin; no puede quedar "deslizando" para siempre.
    func testABarTapMidDecelerationStillSubscribesAfterOneSecond() {
        root.select(.screen)
        root.scrollViewWillBeginDragging(root.scrollView)
        drag(to: 1.3)
        root.scrollViewDidEndDragging(root.scrollView, willDecelerate: true)
        root.select(.metrics)
        clock.advance(by: 1)
        XCTAssertEqual(sender.sent, ["sub"])
    }

    /// Revisión adversarial: un cambio animado a la página donde ya está no
    /// mueve nada, así que nunca llega el fin de la animación: no puede dejar
    /// a Métricas "en movimiento" para siempre.
    func testAnAnimatedBarChangeToTheSamePageLeavesNothingStuck() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 1024, height: 768))
        window.rootViewController = root
        window.isHidden = false
        root.view.layoutIfNeeded()
        defer { window.isHidden = true }

        root.select(.metrics)
        clock.advance(by: 0.5)
        root.select(.metrics, animated: true)
        clock.advance(by: 0.5)
        XCTAssertEqual(sender.sent, ["sub"])
    }
}

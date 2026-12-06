import XCTest
import UIKit
@testable import MiniDeck

private final class RootIdleProvider: IdleTimerProvider {
    private var value = false
    var isIdleTimerDisabled: Bool {
        get { return value }
        set { value = newValue }
    }

    /// El sistema la revierte por su cuenta.
    func revert() { value = false }
}

/// Contenedor paginado (plan 4.1): tres vistas siempre cargadas, barra propia,
/// brillo e idle timer en cada cambio y un video que nunca se corta al cambiar.
final class RootContainerTests: XCTestCase {
    private let suite = "test.root"
    private var defaults: UserDefaults!
    private var h: Harness!
    private var session: ScreenSession!
    private var light: FakeScreen!
    private var brightness: BrightnessController!
    private var idleProvider: RootIdleProvider!
    private var idleClock: FakeClock!
    private var idle: IdleTimerController!
    private var settings: AppSettings!
    private var stats: AppStats!
    private var root: RootContainerViewController!
    private var transport: FakeTransport!

    override func setUp() {
        super.setUp()
        UserDefaults().removePersistentDomain(forName: suite)
        defaults = UserDefaults(suiteName: suite)
        h = Harness()
        session = ScreenSession(connection: h.conn, clock: FakeClock(),
                                decoder: ScreenDecoder(queue: DispatchQueue(label: "test.root.decode"), deliver: { _ in }),
                                pipeline: ScreenVideoPipeline(decoder: FakeH264Decoder(),
                                                              queue: DispatchQueue(label: "test.root.video"),
                                                              deliver: { _ in }))
        light = FakeScreen(0.8)
        brightness = BrightnessController(screen: light)
        idleProvider = RootIdleProvider()
        idleClock = FakeClock()
        idle = IdleTimerController(provider: idleProvider, clock: idleClock)
        settings = AppSettings(defaults: defaults)
        stats = AppStats()
        root = RootContainerViewController(store: DeviceStore(defaults: defaults), tokens: FakeTokenStore(),
                                           idleTimer: idle, launchedAt: Date(),
                                           connection: h.conn, screenSession: session,
                                           settings: settings, brightness: brightness, stats: stats,
                                           clock: FakeClock())
        root.view.frame = CGRect(x: 0, y: 0, width: 1024, height: 768)
        root.view.layoutIfNeeded()
        root.beginAppearanceTransition(true, animated: false)
        root.endAppearanceTransition()
        // Los avisos de la conexión se entregan a mano en el hilo principal.
        h.conn.screenDelegate = nil
        h.conn.iconDelegate = nil
        h.conn.metricsDelegate = nil
        h.conn.delegate = h.recorder
        transport = h.connectToWelcome()
        h.drain()
    }

    override func tearDown() {
        root = nil
        session = nil
        transport = nil
        h = nil
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    // MARK: - Ayudas

    private func connectSession() {
        session.connection(h.conn, screenDidChange: .connected(host: "equipo-prueba"))
        h.drain()
    }

    private func screenActions() -> [String] {
        h.drain()
        return h.sent(transport).filter { ($0["type"] as? String) == "screen" }
            .compactMap { $0["action"] as? String }
    }

    private func startVideoOnScreen() {
        connectSession()
        root.select(.screen)
        root.screen.startTapped()
        h.drain()
        XCTAssertEqual(session.mode, .running)
    }

    // MARK: - Estructura y gesto

    func testThreePagesAlwaysLoadedAndOneFingerPaging() {
        XCTAssertEqual(root.children.count, 3)
        XCTAssertTrue(root.deck.isViewLoaded)
        XCTAssertTrue(root.screen.isViewLoaded)
        XCTAssertTrue(root.metrics.isViewLoaded)
        XCTAssertTrue(root.scrollView.isPagingEnabled)
        XCTAssertFalse(root.scrollView.bounces)
        XCTAssertTrue(root.scrollView.isDirectionalLockEnabled)
        XCTAssertEqual(root.scrollView.panGestureRecognizer.maximumNumberOfTouches, 1)
        XCTAssertEqual(root.screen.threeFingerTap?.numberOfTouchesRequired, 3, "los 3 dedos siguen")
        XCTAssertFalse(root.deck.collectionView.delaysContentTouches, "el presionado se ve al instante")
        XCTAssertEqual(root.currentPage, .deck)
        XCTAssertEqual(root.scrollView.contentSize.width, 3 * 1024, accuracy: 0.5)
    }

    func testOnlyTheVisiblePageIsAttached() {
        XCTAssertFalse(root.screen.isAttached)
        root.select(.screen)
        XCTAssertTrue(root.screen.isAttached)
        XCTAssertEqual(root.scrollView.contentOffset.x, 1024, accuracy: 0.5)
        root.select(.metrics)
        XCTAssertFalse(root.screen.isAttached)
        root.select(.screen)
        XCTAssertTrue(root.screen.isAttached)
    }

    /// Regla dura: cambiar de vista nunca detiene ni reinicia el video.
    func testChangingPagesNeverStopsTheVideo() {
        startVideoOnScreen()
        // "list" es de solo lectura y ScreenSession la repite al reaparecer si aún
        // no hay lista: se filtra, y todo lo demás debe quedar exactamente igual.
        let before = screenActions()
        XCTAssertTrue(before.contains("start"))
        for page in [RootContainerViewController.Page.deck, .metrics, .screen, .deck, .metrics] {
            root.select(page)
        }
        XCTAssertEqual(root.currentPage, .metrics)
        XCTAssertEqual(screenActions().filter { $0 != "list" }, before.filter { $0 != "list" },
                       "cambiar de vista no manda nada al servidor salvo la lista")
        XCTAssertEqual(session.mode, .running)
    }

    /// Sin lista de monitores, al volver a Pantalla se pide `list`, y solo eso.
    func testReturningToScreenWithoutMonitorListSendsListButNeverStartOrStop() {
        startVideoOnScreen()
        let before = screenActions()
        XCTAssertTrue(before.contains("start"))
        XCTAssertFalse(before.contains("stop"))
        root.select(.metrics)
        let listsBefore = screenActions().filter { $0 == "list" }.count
        root.select(.screen)
        let after = screenActions()
        XCTAssertGreaterThan(after.filter { $0 == "list" }.count, listsBefore, "al volver se manda list")
        XCTAssertEqual(after.filter { $0 == "start" }.count, before.filter { $0 == "start" }.count,
                       "no se manda otro start")
        XCTAssertFalse(after.contains("stop"), "no se manda stop")
        XCTAssertEqual(session.mode, .running)
    }

    /// Detenido a mitad del deslizamiento hacia Pantalla, Pantalla cuenta como
    /// visible (se ve a medias): su vista aparece y el video sigue en vivo.
    func testHalfwayToScreenCountsAsVisibleAndTheVideoKeepsRunning() {
        startVideoOnScreen()
        root.select(.deck)
        XCTAssertFalse(root.screen.isAttached)
        let width = root.scrollView.bounds.width
        root.scrollView.contentOffset = CGPoint(x: width * 0.5, y: 0)
        root.scrollViewDidScroll(root.scrollView)
        XCTAssertTrue(root.screen.isAttached, "a medio camino Pantalla es visible")
        XCTAssertEqual(session.mode, .running, "el video sigue en vivo")
        XCTAssertFalse(screenActions().contains("stop"))
    }

    // MARK: - Brillo e idle timer (prueba propia del plan)

    func testLeavingTheDeckRestoresBrightness() {
        brightness.cycle()
        XCTAssertEqual(light.brightness, 0.3, accuracy: 0.001)
        root.select(.screen)
        XCTAssertEqual(light.brightness, 0.8, accuracy: 0.001)
        XCTAssertEqual(brightness.level, .normal)

        root.select(.deck)
        brightness.cycle()
        XCTAssertEqual(light.brightness, 0.3, accuracy: 0.001)
        root.select(.metrics)
        XCTAssertEqual(light.brightness, 0.8, accuracy: 0.001)
    }

    func testEveryPageChangeReappliesTheIdleTimer() {
        idle.activate()
        idleClock.advance(by: 0)
        idleProvider.revert()
        root.select(.screen)
        XCTAssertTrue(idleProvider.isIdleTimerDisabled)
        XCTAssertEqual(idle.revertCount, 1)
        idleProvider.revert()
        root.select(.metrics)
        XCTAssertTrue(idleProvider.isIdleTimerDisabled)
        XCTAssertEqual(idle.revertCount, 2)
    }

    // MARK: - Barra inferior

    func testBarIsHiddenOnlyOnScreenInFullScreen() {
        XCTAssertFalse(root.bottomBar.isHidden)
        startVideoOnScreen()
        XCTAssertTrue(root.screen.isFullScreen)
        XCTAssertTrue(root.bottomBar.isHidden)
        root.select(.deck)
        XCTAssertFalse(root.bottomBar.isHidden)
        root.select(.screen)
        XCTAssertTrue(root.screen.isFullScreen, "al volver sigue en completa")
        XCTAssertTrue(root.bottomBar.isHidden)
        root.screen.stopTapped()
        XCTAssertFalse(root.bottomBar.isHidden)
    }

    func testBarTapsAndSwipesChangePageAndAreCounted() {
        guard root.bottomBar.buttons.count == 3 else {
            return XCTFail("la barra debe tener 3 botones: Botonera, Pantalla, Métricas")
        }
        root.bottomBar.buttons[2].sendActions(for: .touchUpInside)
        XCTAssertEqual(root.currentPage, .metrics)
        XCTAssertEqual(stats.barChanges, 1)
        XCTAssertEqual(root.bottomBar.selectedIndex, 2)

        root.barSwiped(forward: false)
        XCTAssertEqual(root.currentPage, .screen)
        root.barSwiped(forward: false)
        XCTAssertEqual(root.currentPage, .deck)
        root.barSwiped(forward: false)
        XCTAssertEqual(root.currentPage, .deck, "no hay página antes de la Botonera")
        XCTAssertEqual(stats.barChanges, 3)

        // Deslizar sobre el contenido: el paginado termina en la página 1.
        root.scrollView.contentOffset = CGPoint(x: 1024, y: 0)
        root.scrollViewDidEndDecelerating(root.scrollView)
        XCTAssertEqual(root.currentPage, .screen)
        XCTAssertEqual(stats.swipeChanges, 1)
    }

    func testLiveDotFollowsTheVideoAlsoOffscreen() {
        XCTAssertFalse(root.bottomBar.isLiveDotVisible)
        startVideoOnScreen()
        XCTAssertTrue(root.bottomBar.isLiveDotVisible)
        root.select(.deck)
        XCTAssertTrue(root.bottomBar.isLiveDotVisible, "encendido fuera de vista")
        session.stop()
        XCTAssertFalse(root.bottomBar.isLiveDotVisible)
    }

    func testStatusBarFollowsTheCurrentPage() {
        XCTAssertTrue(root.childForStatusBarHidden === root.deck)
        root.select(.screen)
        XCTAssertTrue(root.childForStatusBarHidden === root.screen)
    }

    // MARK: - Ajuste "Solo en la barra"

    func testBarOnlySettingDisablesContentSwipeAndIsSaved() {
        XCTAssertEqual(settings.swipeMode, .everywhere, "por defecto, toda la pantalla")
        XCTAssertTrue(root.scrollView.isScrollEnabled)
        settings.swipeMode = .barOnly
        XCTAssertFalse(root.scrollView.isScrollEnabled)
        XCTAssertEqual(defaults.string(forKey: AppSettings.swipeKey), "barOnly")
        XCTAssertEqual(AppSettings(defaults: defaults).swipeMode, .barOnly)
        root.barSwiped(forward: true)
        XCTAssertEqual(root.currentPage, .screen, "sobre la barra se sigue pudiendo")
        settings.swipeMode = .everywhere
        XCTAssertTrue(root.scrollView.isScrollEnabled)
    }

    // MARK: - Toques

    func testPagingCancelsAPendingButtonTouchAndTapsAreCounted() {
        let parser = FrameParser()
        parser.push(welcomeFrame())
        guard let payload = (try? parser.next()) ?? nil,
              case .welcome(_, let profiles)? = try? Messages.decode(payload) else {
            return XCTFail("welcome de prueba inválido")
        }
        root.deck.connection(h.conn, didReceive: profiles)
        let first = IndexPath(item: 0, section: 0)

        root.deck.collectionView(root.deck.collectionView, didHighlightItemAt: first)
        root.scrollViewWillBeginDragging(root.scrollView)
        XCTAssertEqual(stats.tapsCancelled, 1)
        XCTAssertEqual(stats.tapsDelivered, 0)

        root.deck.collectionView(root.deck.collectionView, didHighlightItemAt: first)
        root.deck.collectionView(root.deck.collectionView, didSelectItemAt: first)
        root.scrollViewWillBeginDragging(root.scrollView)
        XCTAssertEqual(stats.tapsDelivered, 1)
        XCTAssertEqual(stats.tapsCancelled, 1, "un toque ya entregado no se cuenta como cancelado")
    }

    // MARK: - Ajustes

    func testSettingsSheetHasSwipeVersionAndDiagnostics() {
        XCTAssertNotNil(root.deck.onOpenSettings, "el engranaje de la Botonera abre Ajustes")
        let nav = root.makeSettings()
        guard let sheet = nav.viewControllers.first as? SettingsViewController else {
            return XCTFail("Ajustes debería ser la raíz de la hoja")
        }
        sheet.loadViewIfNeeded()
        XCTAssertEqual(sheet.tableView.numberOfSections, 3)
        sheet.tableView(sheet.tableView, didSelectRowAt: IndexPath(row: 1, section: 0))
        XCTAssertEqual(settings.swipeMode, .barOnly)
        XCTAssertFalse(root.scrollView.isScrollEnabled)
        sheet.tableView(sheet.tableView, didSelectRowAt: IndexPath(row: 0, section: 0))
        XCTAssertEqual(settings.swipeMode, .everywhere)
    }
}

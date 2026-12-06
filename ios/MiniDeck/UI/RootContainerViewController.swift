import UIKit

/// Scroll paginado que deja deslizar aunque el dedo empiece sobre un botón:
/// el toque pendiente se cancela y el paginado sigue (plan 4.1).
final class PagingScrollView: UIScrollView {
    override func touchesShouldCancel(in view: UIView) -> Bool {
        return true
    }
}

/// Contenedor de la app: Botonera, Pantalla y Métricas lado a lado en un scroll
/// paginado, con una barra inferior propia (reemplaza a UITabBarController).
///
/// Las tres vistas se cargan una vez y no se destruyen. Cambiar de vista solo
/// reenvía apariciones (viewWillAppear / viewDidDisappear) a la que entra y a
/// la que sale: el video es de ScreenSession y nunca se detiene ni se reinicia
/// por un cambio de vista. Usar desde el hilo principal.
final class RootContainerViewController: UIViewController, UIScrollViewDelegate, BottomBarHosting, ScreenSessionModeObserver {

    enum Page: Int, CaseIterable {
        case deck, screen, metrics

        var title: String {
            switch self {
            case .deck: return "Botonera"
            case .screen: return "Pantalla"
            case .metrics: return "Métricas"
            }
        }
    }

    let deck: DeckViewController
    let screen: ScreenViewController
    let metrics: MetricsViewController
    /// Imágenes reales de los botones (las pide la Botonera, las guarda en disco).
    let icons: IconImageStore
    /// Suscripción a las métricas: solo con Métricas a la vista y la app al frente.
    let metricsSubscription: MetricsSubscription
    let scrollView: UIScrollView = PagingScrollView()
    let bottomBar = BottomBar(titles: Page.allCases.map { $0.title })
    private(set) var currentPage: Page = .deck

    private let store: DeviceStore
    private let tokens: TokenStore
    private let idleTimer: IdleTimerController
    private let launchedAt: Date
    private let session: ScreenSession
    private let settings: AppSettings
    private let brightness: BrightnessController
    private let stats: AppStats
    private let counters: VideoCounters
    /// Último modo que avisó la sesión, para que los contadores vean de dónde viene.
    private var lastMode: ScreenSession.Mode

    /// Está en pantalla (entre su viewWillAppear y su viewWillDisappear).
    private var isOnScreen = false
    /// Hijos a los que se les reenvió "apareció" y todavía no "desapareció".
    private var appeared: Set<Page> = []
    /// Tamaño del último layout: el desplazamiento se recoloca solo si cambia.
    private var laidOutSize = CGSize.zero

    /// Cuánto tiene que estar Métricas asentada y a la vista para suscribirse.
    static let metricsDwellTime: TimeInterval = 1
    private let clock: Clock
    /// Un dedo arrastra o el paginado todavía frena (hasta `settle`).
    private var dragging = false
    /// Un cambio animado desde la barra que todavía no termina.
    private var scrollingToPage = false
    /// La espera de 1 s con Métricas asentada.
    private var metricsDwell: Cancellable?
    /// Lo último que se le dijo a la suscripción.
    private var metricsShown = false

    /// Sin conexión ni sesión (pruebas) crea las suyas; la app le pasa las de AppDelegate.
    init(store: DeviceStore, tokens: TokenStore, idleTimer: IdleTimerController, launchedAt: Date,
         connection: DeckConnection? = nil, screenSession: ScreenSession? = nil,
         settings: AppSettings = AppSettings(),
         brightness: BrightnessController = BrightnessController(screen: UIScreen.main),
         stats: AppStats = AppStats(),
         counters: VideoCounters = VideoCounters(),
         clock: Clock = DispatchClock(queue: .main),
         icons: IconImageStore? = nil,
         metricsSubscription: MetricsSubscription? = nil) {
        let connection = connection ?? DeckConnection.forApp(tokens: tokens)
        let session = screenSession ?? ScreenSession(connection: connection)
        self.store = store
        self.tokens = tokens
        self.idleTimer = idleTimer
        self.launchedAt = launchedAt
        self.session = session
        self.settings = settings
        self.brightness = brightness
        self.stats = stats
        self.counters = counters
        self.clock = clock
        lastMode = session.mode
        // La cola del video se lee, nunca se escribe: solo para el Diagnóstico de íconos.
        let iconStore = icons ?? IconImageStore(requester: connection, disk: IconDiskCache.appDefault(), clock: clock,
                                                videoSample: { [counters] in
            IconImageStore.VideoSample(maxQueued: counters.maxQueued, overflows: counters.overflows)
        })
        let subscription = metricsSubscription ?? MetricsSubscription(sender: connection, clock: clock)
        connection.iconDelegate = iconStore
        connection.metricsDelegate = subscription
        self.icons = iconStore
        self.metricsSubscription = subscription
        metrics = MetricsViewController(subscription: subscription)
        deck = DeckViewController(store: store, tokens: tokens, brightness: brightness,
                                  connection: connection, stats: stats, icons: iconStore)
        screen = ScreenViewController(session: session, diagnostics: {
            IdleDiagnostics.text(isDisabled: idleTimer.currentValue, launchedAt: launchedAt,
                                 revertCount: idleTimer.revertCount, lastRevert: idleTimer.lastRevert)
        }, clock: clock)
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    deinit {
        metricsDwell?.cancel()
    }

    private func viewController(for page: Page) -> UIViewController {
        switch page {
        case .deck: return deck
        case .screen: return screen
        case .metrics: return metrics
        }
    }

    // MARK: - Ciclo de vida

    /// Las apariciones de los hijos las decide la página visible, no la vista raíz.
    override var shouldAutomaticallyForwardAppearanceMethods: Bool {
        return false
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background

        scrollView.isPagingEnabled = true
        scrollView.bounces = false
        scrollView.isDirectionalLockEnabled = true
        scrollView.showsHorizontalScrollIndicator = false
        scrollView.showsVerticalScrollIndicator = false
        scrollView.scrollsToTop = false
        scrollView.delaysContentTouches = false
        scrollView.contentInsetAdjustmentBehavior = .never
        // Un dedo pagina; los 3 dedos de Pantalla siguen siendo de Pantalla.
        scrollView.panGestureRecognizer.maximumNumberOfTouches = 1
        scrollView.delegate = self
        view.addSubview(scrollView)

        for page in Page.allCases {
            let child = viewController(for: page)
            addChild(child)
            scrollView.addSubview(child.view)
            child.didMove(toParent: self)
            child.additionalSafeAreaInsets.bottom = BottomBar.height
        }

        bottomBar.onSelect = { [weak self] index in
            guard let page = Page(rawValue: index) else { return }
            self?.select(page, animated: true)
        }
        bottomBar.onSwipe = { [weak self] forward in
            self?.barSwiped(forward: forward)
        }
        view.addSubview(bottomBar)

        deck.onOpenSettings = { [weak self] in
            self?.openSettings()
        }
        settings.onChange = { [weak self] in
            self?.applySettings()
        }
        icons.onImageReady = { [weak self] hash in
            self?.deck.iconImageReady(hash)
        }
        session.modeObserver = self
        bottomBar.isLiveDotVisible = session.mode == .running
        bottomBar.selectedIndex = currentPage.rawValue
        applySettings()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let bounds = view.bounds
        let size = bounds.size
        scrollView.frame = bounds
        for page in Page.allCases {
            viewController(for: page).view.frame = CGRect(x: CGFloat(page.rawValue) * size.width, y: 0,
                                                          width: size.width, height: size.height)
        }
        scrollView.contentSize = CGSize(width: size.width * CGFloat(Page.allCases.count), height: size.height)
        // Al rotar o cambiar el tamaño se queda en la misma vista.
        if size != laidOutSize {
            laidOutSize = size
            scrollView.contentOffset = CGPoint(x: CGFloat(currentPage.rawValue) * size.width, y: 0)
        }
        let barHeight = BottomBar.height + view.safeAreaInsets.bottom
        bottomBar.frame = CGRect(x: 0, y: size.height - barHeight, width: size.width, height: barHeight)
        updateVisiblePages(animated: false)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        isOnScreen = true
        updateVisiblePages(animated: animated)
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        isOnScreen = false
        updateVisiblePages(animated: animated)
    }

    // MARK: - Páginas

    /// Las páginas que se ven ahora (dos mientras se desliza).
    private func visiblePages() -> Set<Page> {
        let width = scrollView.bounds.width
        guard isOnScreen, width > 0 else { return [] }
        let position = scrollView.contentOffset.x / width
        let first = Int((position + 0.001).rounded(.down))
        let last = Int((position - 0.001).rounded(.up))
        return Set((first...max(first, last)).compactMap { Page(rawValue: $0) })
    }

    /// Reenvía las apariciones: primero salen las que dejaron de verse.
    private func updateVisiblePages(animated: Bool) {
        let target = visiblePages()
        for page in Page.allCases where appeared.contains(page) && !target.contains(page) {
            let child = viewController(for: page)
            child.beginAppearanceTransition(false, animated: animated)
            child.endAppearanceTransition()
            appeared.remove(page)
        }
        for page in Page.allCases where target.contains(page) && !appeared.contains(page) {
            let child = viewController(for: page)
            child.beginAppearanceTransition(true, animated: animated)
            child.endAppearanceTransition()
            appeared.insert(page)
        }
        updateMetricsVisibility()
    }

    // MARK: - Suscripción de Métricas

    /// Métricas asentada: es la actual, se ve entera y nada se está moviendo.
    private var isMetricsSettled: Bool {
        return !dragging && !scrollingToPage && currentPage == .metrics && visiblePages() == [.metrics]
    }

    /// Se suscribe con Métricas asentada y a la vista `metricsDwellTime`;
    /// asomarla al deslizar no cuenta. Se desuscribe cuando deja de verse del
    /// todo (un deslizamiento que asoma la vecina y vuelve no hace vaivén).
    private func updateMetricsVisibility() {
        guard visiblePages().contains(.metrics) else {
            cancelMetricsDwell()
            if metricsShown {
                metricsShown = false
                metricsSubscription.setVisible(false)
            }
            return
        }
        guard isMetricsSettled else {
            cancelMetricsDwell()
            return
        }
        guard !metricsShown, metricsDwell == nil else { return }
        metricsDwell = clock.schedule(after: RootContainerViewController.metricsDwellTime) { [weak self] in
            guard let self = self else { return }
            self.metricsDwell = nil
            guard self.isMetricsSettled, !self.metricsShown else { return }
            self.metricsShown = true
            self.metricsSubscription.setVisible(true)
        }
    }

    private func cancelMetricsDwell() {
        metricsDwell?.cancel()
        metricsDwell = nil
    }

    /// Cambia de vista desde la barra (botón o deslizar sobre ella).
    func select(_ page: Page, animated: Bool = false) {
        let width = scrollView.bounds.width
        let animate = animated && view.window != nil
        let previous = currentPage
        currentPage = page
        // Fijar el desplazamiento corta cualquier frenado: ya no llega su fin.
        dragging = false
        if width > 0 {
            let target = CGPoint(x: CGFloat(page.rawValue) * width, y: 0)
            // Sin movimiento no llega el fin de la animación: no se marca.
            if animate && scrollView.contentOffset != target {
                scrollingToPage = true
            }
            scrollView.setContentOffset(target, animated: animate)
        }
        if !animate {
            updateVisiblePages(animated: false)
        }
        pageDidChange(from: previous, source: .bar)
    }

    /// Deslizar sobre la barra: `forward` = hacia la vista de la derecha.
    func barSwiped(forward: Bool) {
        guard let next = Page(rawValue: currentPage.rawValue + (forward ? 1 : -1)) else { return }
        select(next, animated: true)
    }

    /// El paginado se detuvo: la vista centrada pasa a ser la actual.
    private func settle(source: PageChangeSource) {
        dragging = false
        scrollingToPage = false
        let width = scrollView.bounds.width
        guard width > 0 else {
            updateMetricsVisibility()
            return
        }
        let index = Int((scrollView.contentOffset.x / width).rounded())
        guard let page = Page(rawValue: min(max(index, 0), Page.allCases.count - 1)) else { return }
        updateVisiblePages(animated: false)
        let previous = currentPage
        currentPage = page
        pageDidChange(from: previous, source: source)
        updateMetricsVisibility()
    }

    /// Lo que pasa en cada cambio de vista. Nada aquí toca el video.
    private func pageDidChange(from previous: Page, source: PageChangeSource) {
        guard previous != currentPage else { return }
        if previous == .deck {
            // El brillo bajo es solo de la Botonera.
            brightness.restore()
            deck.updateDimButton()
        }
        // iOS a veces revierte el idle timer: se reafirma en cada cambio.
        idleTimer.activate()
        stats.pageChanged(by: source)
        bottomBar.selectedIndex = currentPage.rawValue
        updateBar()
        setNeedsStatusBarAppearanceUpdate()
    }

    // MARK: - UIScrollViewDelegate

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        updateVisiblePages(animated: false)
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        dragging = true
        deck.pagingDidBegin()
        updateMetricsVisibility()
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { settle(source: .swipe) }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        settle(source: .swipe)
    }

    /// Fin de un cambio animado desde la barra (ya contado en `select`).
    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        settle(source: .bar)
    }

    // MARK: - Barra inferior

    /// Pantalla avisa al entrar o salir de pantalla completa. La barra se oculta
    /// solo con Pantalla a la vista y en completa; se lee el estado de Pantalla
    /// para que el aviso de "salí de la vista" no la deje mal al volver.
    func setBottomBarHidden(_ hidden: Bool) {
        updateBar()
    }

    private func updateBar() {
        let hidden = currentPage == .screen && screen.isFullScreen
        bottomBar.isHidden = hidden
        screen.additionalSafeAreaInsets.bottom = screen.isFullScreen ? 0 : BottomBar.height
    }

    // MARK: - ScreenSessionModeObserver

    /// El punto verde de Pantalla sigue al video aunque esté en otra vista.
    func screenSession(_ session: ScreenSession, didChangeMode mode: ScreenSession.Mode) {
        bottomBar.isLiveDotVisible = mode == .running
        let previous = lastMode
        lastMode = mode
        counters.modeChanged(from: previous, to: mode)
        if previous == .suspended && mode == .stopped {
            // El aviso llega antes de que la sesión termine de detenerse: se lee
            // en la vuelta siguiente del hilo principal. El motivo es la causa
            // real (B3b); si no hay, el mensaje de la sesión.
            let counters = self.counters
            DispatchQueue.main.async { [weak session] in
                counters.noteCancelReason(session?.lastResumeCancel?.text ?? session?.message)
            }
        }
    }

    // MARK: - Ajustes

    private func applySettings() {
        scrollView.isScrollEnabled = settings.swipeMode == .everywhere
    }

    func makeSettings() -> UINavigationController {
        let settingsController = SettingsViewController(settings: settings) { [weak self] in
            guard let self = self else { return UIViewController() }
            return self.makeDiagnostics()
        }
        let nav = UINavigationController(rootViewController: settingsController)
        nav.navigationBar.barStyle = .black
        nav.navigationBar.tintColor = Theme.accent
        nav.modalPresentationStyle = .formSheet
        return nav
    }

    private func makeDiagnostics() -> UIViewController {
        let session = self.session
        let stats = self.stats
        let counters = self.counters
        let store = self.store
        let tokens = self.tokens
        let idle = self.idleTimer
        let launchedAt = self.launchedAt
        let icons = self.icons
        return DiagnosticsViewController(report: {
            DiagnosticsReport.text(system: SystemSnapshot.current(launchedAt: launchedAt, stats: stats),
                                   session: session, stats: stats, store: store, tokens: tokens,
                                   idle: idle, launchedAt: launchedAt, counters: counters, icons: icons)
        }, copy: { text in
            UIPasteboard.general.string = text
        })
    }

    private func openSettings() {
        guard presentedViewController == nil else { return }
        present(makeSettings(), animated: true, completion: nil)
    }

    // MARK: - Barra de estado y orientación

    /// Pantalla oculta la barra de estado en pantalla completa.
    override var childForStatusBarHidden: UIViewController? {
        return viewController(for: currentPage)
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        return .lightContent
    }

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        return .landscape
    }
}

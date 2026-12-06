import UIKit

// Ciclo de vida clásico (sin SceneDelegate): compatible con iOS 12.
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    /// Hora de arranque del proceso, para el diagnóstico en pantalla.
    private let launchedAt = Date()
    private lazy var idleTimer = IdleTimerController(provider: UIApplication.shared, clock: DispatchClock(queue: .main))
    /// Una sola conexión para toda la app: los botones y el espejo de pantalla
    /// viajan por el mismo socket (y ocupan un solo cupo del servidor).
    private var connection: DeckConnection?
    /// Dueño del espejo de pantalla: no depende de ninguna vista.
    private var screenSession: ScreenSession?
    /// Contadores del Diagnóstico (cola, desbordes, reanudación).
    private let videoCounters = VideoCounters()
    /// La vista raíz: de ella salen las métricas y las imágenes para el ciclo de vida.
    private var root: RootContainerViewController?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        let store = DeviceStore()
        let tokens = KeychainTokenStore()
        // Tokens huérfanos de una instalación anterior. Si falla, se reintenta en el próximo arranque.
        KeychainLaunchCleanup.run(defaults: .standard, store: store, tokens: tokens)

        let connection = DeckConnection.forApp(tokens: tokens)
        // Los mismos decodificadores que crearía la sesión, con los contadores enganchados.
        let session = ScreenSession(connection: connection,
                                    decoder: ScreenDecoder(counters: videoCounters),
                                    pipeline: ScreenVideoPipeline(counters: videoCounters))
        self.connection = connection
        self.screenSession = session

        let window = UIWindow(frame: UIScreen.main.bounds)
        window.backgroundColor = Theme.background
        let root = RootContainerViewController(store: store, tokens: tokens,
                                               idleTimer: idleTimer, launchedAt: launchedAt,
                                               connection: connection, screenSession: session,
                                               counters: videoCounters)
        self.root = root
        window.rootViewController = root
        window.makeKeyAndVisible()
        self.window = window
        idleTimer.activate()
        return true
    }

    // Con la app activa la pantalla no se apaga sola; solo en background se restaura.
    func applicationDidBecomeActive(_ application: UIApplication) {
        idleTimer.activate()
    }

    // Único observador de segundo plano del video y la conexión: primero la
    // sesión (suspende y suelta el decodificador), después la conexión (cierra).
    func applicationDidEnterBackground(_ application: UIApplication) {
        idleTimer.deactivate()
        AppDelegate.enterBackground(screen: screenSession, metrics: root?.metricsSubscription, connection: connection)
    }

    /// Orden del segundo plano: sesión, métricas y por último la conexión. El
    /// unsubscribe de métricas va por la cola de la conexión antes del cierre.
    static func enterBackground(screen: ScreenSession?, metrics: MetricsSubscription?, connection: DeckConnection?) {
        screen?.enterBackground()
        metrics?.setForeground(false)
        connection?.enterBackground()
    }

    // Primero la sesión (arma el plazo de reanudación), después la conexión
    // (reconecta). La sesión solo actúa cuando llega el `.connected`.
    func applicationWillEnterForeground(_ application: UIApplication) {
        videoCounters.noteForeground()
        screenSession?.enterForeground()
        connection?.enterForeground()
        // Se vuelve a suscribir solo si Métricas está a la vista, al llegar el .connected.
        root?.metricsSubscription.setForeground(true)
    }

    /// Se suelta el cuadro guardado; el video sigue.
    func applicationDidReceiveMemoryWarning(_ application: UIApplication) {
        screenSession?.didReceiveMemoryWarning()
        root?.icons.didReceiveMemoryWarning()
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        return .landscape
    }
}

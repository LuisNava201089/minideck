import UIKit

// Ciclo de vida clásico (sin SceneDelegate): compatible con iOS 12.
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    /// Hora de arranque del proceso, para el diagnóstico en pantalla.
    private let launchedAt = Date()
    private lazy var idleTimer = IdleTimerController(provider: UIApplication.shared, clock: DispatchClock(queue: .main))

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        let store = DeviceStore()
        let tokens = KeychainTokenStore()
        // Tokens huérfanos de una instalación anterior. Si falla, se reintenta en el próximo arranque.
        KeychainLaunchCleanup.run(defaults: .standard, store: store, tokens: tokens)

        let window = UIWindow(frame: UIScreen.main.bounds)
        window.backgroundColor = Theme.background
        window.rootViewController = MainTabBarController(store: store, tokens: tokens,
                                                         idleTimer: idleTimer, launchedAt: launchedAt)
        window.makeKeyAndVisible()
        self.window = window
        idleTimer.activate()
        return true
    }

    // Con la app activa la pantalla no se apaga sola; solo en background se restaura.
    func applicationDidBecomeActive(_ application: UIApplication) {
        idleTimer.activate()
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        idleTimer.deactivate()
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        return .landscape
    }
}

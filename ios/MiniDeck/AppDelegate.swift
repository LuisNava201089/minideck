import UIKit

// Ciclo de vida clásico (sin SceneDelegate): compatible con iOS 12.
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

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
        window.rootViewController = MainTabBarController(store: store, tokens: tokens)
        window.makeKeyAndVisible()
        self.window = window
        return true
    }

    // Con la app activa la pantalla no se apaga sola; en background se restaura.
    func applicationDidBecomeActive(_ application: UIApplication) {
        application.isIdleTimerDisabled = true
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        application.isIdleTimerDisabled = false
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        return .landscape
    }
}

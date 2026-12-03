import UIKit

final class MainTabBarController: UITabBarController, UITabBarControllerDelegate {

    private let store: DeviceStore
    private let tokens: TokenStore
    private let idleTimer: IdleTimerController
    private let launchedAt: Date

    init(store: DeviceStore, tokens: TokenStore, idleTimer: IdleTimerController, launchedAt: Date) {
        self.store = store
        self.tokens = tokens
        self.idleTimer = idleTimer
        self.launchedAt = launchedAt
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    override func viewDidLoad() {
        super.viewDidLoad()

        // Estilo oscuro con APIs disponibles desde antes de iOS 12
        // (sin UITabBarAppearance ni overrideUserInterfaceStyle).
        tabBar.barStyle = .black
        tabBar.isTranslucent = false
        tabBar.barTintColor = Theme.bar
        tabBar.tintColor = Theme.accent
        tabBar.unselectedItemTintColor = Theme.secondaryText

        // Una sola conexión para las dos pestañas: los botones y el espejo de
        // pantalla viajan por el mismo socket (y ocupan un solo cupo del servidor).
        let connection = DeckConnection.forApp(tokens: tokens)
        let botonera = DeckViewController(store: store, tokens: tokens, connection: connection)
        botonera.tabBarItem = MainTabBarController.makeItem(title: "Botonera", tag: 0)

        let idle = idleTimer
        let launched = launchedAt
        let pantalla = ScreenViewController(connection: connection, diagnostics: {
            IdleDiagnostics.text(isDisabled: idle.currentValue, launchedAt: launched,
                                 revertCount: idle.revertCount, lastRevert: idle.lastRevert)
        })
        pantalla.tabBarItem = MainTabBarController.makeItem(title: "Pantalla", tag: 1)

        viewControllers = [botonera, pantalla]
        delegate = self
    }

    func tabBarController(_ tabBarController: UITabBarController, didSelect viewController: UIViewController) {
        idleTimer.activate()
    }

    /// La pestaña Pantalla oculta la barra de estado en pantalla completa.
    override var childForStatusBarHidden: UIViewController? {
        return selectedViewController
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        return .lightContent
    }

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        return .landscape
    }

    /// Pestañas solo con título (sin SF Symbols, que son iOS 13+).
    private static func makeItem(title: String, tag: Int) -> UITabBarItem {
        let item = UITabBarItem(title: title, image: nil, tag: tag)
        let font = UIFont.systemFont(ofSize: 17, weight: .medium)
        item.setTitleTextAttributes([.font: font], for: .normal)
        item.setTitleTextAttributes([.font: font], for: .selected)
        return item
    }
}

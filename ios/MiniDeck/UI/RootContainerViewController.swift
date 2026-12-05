import UIKit

/// Contenedor paginado que reemplaza a MainTabBarController.
/// ESQUELETO: se completa en el commit siguiente.
final class RootContainerViewController: UIViewController, UIScrollViewDelegate {

    enum Page: Int, CaseIterable {
        case deck, screen, metrics
    }

    let deck: DeckViewController
    let screen: ScreenViewController
    let metrics = MetricsViewController()
    let scrollView = UIScrollView()
    let bottomBar = BottomBar()
    private(set) var currentPage: Page = .deck

    init(store: DeviceStore, tokens: TokenStore, idleTimer: IdleTimerController, launchedAt: Date,
         connection: DeckConnection? = nil, screenSession: ScreenSession? = nil,
         settings: AppSettings = AppSettings(),
         brightness: BrightnessController = BrightnessController(screen: UIScreen.main),
         stats: AppStats = AppStats(),
         clock: Clock = DispatchClock(queue: .main)) {
        let connection = connection ?? DeckConnection.forApp(tokens: tokens)
        let session = screenSession ?? ScreenSession(connection: connection)
        deck = DeckViewController(store: store, tokens: tokens, brightness: brightness, connection: connection)
        screen = ScreenViewController(session: session, diagnostics: { "" }, clock: clock)
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    func select(_ page: Page, animated: Bool = false) {}

    func barSwiped(forward: Bool) {}

    func makeSettings() -> UINavigationController {
        return UINavigationController(rootViewController: SettingsViewController())
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {}

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {}
}

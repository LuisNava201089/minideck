import UIKit

final class MainTabBarController: UITabBarController {

    override func viewDidLoad() {
        super.viewDidLoad()

        // Estilo oscuro con APIs disponibles desde antes de iOS 12
        // (sin UITabBarAppearance ni overrideUserInterfaceStyle).
        tabBar.barStyle = .black
        tabBar.isTranslucent = false
        tabBar.barTintColor = Theme.bar
        tabBar.tintColor = Theme.accent
        tabBar.unselectedItemTintColor = Theme.secondaryText

        let botonera = PlaceholderViewController(text: "Botonera")
        botonera.tabBarItem = MainTabBarController.makeItem(title: "Botonera", tag: 0)

        let pantalla = PlaceholderViewController(text: "Pantalla")
        pantalla.tabBarItem = MainTabBarController.makeItem(title: "Pantalla", tag: 1)

        viewControllers = [botonera, pantalla]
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

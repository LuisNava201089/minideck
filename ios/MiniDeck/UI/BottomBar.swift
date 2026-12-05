import UIKit

/// Lo que Pantalla le pide al contenedor: ocultar o mostrar la barra inferior.
protocol BottomBarHosting: AnyObject {
    func setBottomBarHidden(_ hidden: Bool)
}

/// Barra inferior propia (no UITabBar). ESQUELETO: se completa en el commit siguiente.
final class BottomBar: UIView {
    private(set) var buttons: [UIButton] = []
    var selectedIndex = 0
    var isLiveDotVisible: Bool { return false }
}

import UIKit

/// ESQUELETO (sesión 4): licencias de terceros incluidas en la app.
enum Licenses {
    static let lucideResource = "LICENSE"

    static func lucide() -> String? {
        return nil
    }
}

final class LicensesViewController: UIViewController {
    let textView = UITextView()

    init(text: String) {
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }
}

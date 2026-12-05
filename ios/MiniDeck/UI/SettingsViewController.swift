import UIKit

/// Ajustes. ESQUELETO: se completa en el commit siguiente.
final class SettingsViewController: UITableViewController {}

/// Ajustes > Diagnóstico. ESQUELETO: se completa en el commit siguiente.
final class DiagnosticsViewController: UIViewController {
    static let refreshInterval: TimeInterval = 1
    let textView = UITextView()

    init(report: @escaping () -> String, copy: @escaping (String) -> Void, clock: Clock = DispatchClock(queue: .main)) {
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    @objc func copyTapped() {}
}

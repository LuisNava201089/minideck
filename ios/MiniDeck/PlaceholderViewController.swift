import UIKit

/// Pantalla provisional: un label central y, abajo, la versión de la app y
/// una línea de diagnóstico que se relee mientras la pestaña está visible.
/// La app ya no la muestra (la pestaña Pantalla es ScreenViewController);
/// queda para una pestaña futura que todavía no tenga contenido.
final class PlaceholderViewController: UIViewController {

    private let text: String
    private let diagnostics: () -> String
    private let clock: Clock
    private var timer: Cancellable?
    let diagnosticsLabel = UILabel()

    init(text: String, diagnostics: @escaping () -> String, clock: Clock = DispatchClock(queue: .main)) {
        self.text = text
        self.diagnostics = diagnostics
        self.clock = clock
        super.init(nibName: nil, bundle: nil)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        refreshDiagnostics()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        timer?.cancel()
        timer = nil
    }

    private func refreshDiagnostics() {
        diagnosticsLabel.text = diagnostics()
        timer?.cancel()
        timer = clock.schedule(after: IdleDiagnostics.refreshInterval) { [weak self] in
            self?.refreshDiagnostics()
        }
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background

        let titleLabel = UILabel()
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.text = text
        titleLabel.textColor = Theme.text
        titleLabel.font = UIFont.systemFont(ofSize: 44, weight: .semibold)
        titleLabel.textAlignment = .center
        view.addSubview(titleLabel)

        let versionLabel = UILabel()
        versionLabel.translatesAutoresizingMaskIntoConstraints = false
        versionLabel.text = PlaceholderViewController.versionText()
        versionLabel.textColor = Theme.secondaryText
        versionLabel.font = UIFont.systemFont(ofSize: 15, weight: .regular)
        versionLabel.textAlignment = .center
        view.addSubview(versionLabel)

        diagnosticsLabel.translatesAutoresizingMaskIntoConstraints = false
        diagnosticsLabel.textColor = Theme.secondaryText
        diagnosticsLabel.font = UIFont.systemFont(ofSize: 12, weight: .regular)
        diagnosticsLabel.textAlignment = .center
        view.addSubview(diagnosticsLabel)

        NSLayoutConstraint.activate([
            diagnosticsLabel.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            diagnosticsLabel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -10),
            titleLabel.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            titleLabel.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            versionLabel.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            versionLabel.bottomAnchor.constraint(equalTo: diagnosticsLabel.topAnchor, constant: -4)
        ])
    }

    private static func versionText() -> String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "MiniDeck v\(version) (\(build))"
    }
}

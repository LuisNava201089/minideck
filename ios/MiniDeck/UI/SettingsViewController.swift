import UIKit

/// Ajustes: hoja modal que se abre con el engranaje de la Botonera.
/// Secciones: Deslizar, Información (versión y licencias) y Diagnóstico.
final class SettingsViewController: UITableViewController {

    private let settings: AppSettings
    private let makeDiagnostics: () -> UIViewController

    init(settings: AppSettings, makeDiagnostics: @escaping () -> UIViewController) {
        self.settings = settings
        self.makeDiagnostics = makeDiagnostics
        super.init(style: .grouped)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Ajustes"
        tableView.backgroundColor = Theme.background
        tableView.separatorColor = Theme.border
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(close))
    }

    @objc private func close() {
        dismiss(animated: true, completion: nil)
    }

    static func versionText() -> String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "MiniDeck v\(version) (\(build))"
    }

    // MARK: - Tabla

    override func numberOfSections(in tableView: UITableView) -> Int {
        return 3
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        return section == 2 ? 1 : 2
    }

    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        switch section {
        case 0: return "Deslizar entre vistas"
        case 1: return "Información"
        default: return "Diagnóstico"
        }
    }

    override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
        return section == 0 ? "Con “Solo en la barra”, deslizar sobre los botones o el vídeo no cambia de vista." : nil
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell(style: .value1, reuseIdentifier: nil)
        cell.backgroundColor = Theme.bar
        cell.textLabel?.textColor = Theme.text
        cell.detailTextLabel?.textColor = Theme.secondaryText
        cell.tintColor = Theme.accent
        switch indexPath.section {
        case 0:
            let mode: AppSettings.SwipeMode = indexPath.row == 0 ? .everywhere : .barOnly
            cell.textLabel?.text = mode == .everywhere ? "En toda la pantalla" : "Solo en la barra"
            cell.accessoryType = settings.swipeMode == mode ? .checkmark : .none
        case 1 where indexPath.row == 0:
            cell.textLabel?.text = "Versión"
            cell.detailTextLabel?.text = SettingsViewController.versionText()
            cell.selectionStyle = .none
        case 1:
            cell.textLabel?.text = "Licencias"
            cell.accessoryType = .disclosureIndicator
        default:
            cell.textLabel?.text = "Diagnóstico"
            cell.accessoryType = .disclosureIndicator
        }
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        switch indexPath.section {
        case 0:
            settings.swipeMode = indexPath.row == 0 ? .everywhere : .barOnly
            tableView.reloadData()
        case 1 where indexPath.row == 1:
            let licenses = LicensesViewController(text: Licenses.lucide() ?? "No se encontró el texto de la licencia.")
            navigationController?.pushViewController(licenses, animated: true)
        case 2:
            navigationController?.pushViewController(makeDiagnostics(), animated: true)
        default:
            break
        }
    }
}

/// Ajustes > Diagnóstico: el texto se relee mientras está a la vista; "Copiar"
/// lo deja en el portapapeles para pegarlo en un reporte.
final class DiagnosticsViewController: UIViewController {
    static let refreshInterval: TimeInterval = 2

    private let report: () -> String
    private let copy: (String) -> Void
    private let clock: Clock
    private var timer: Cancellable?
    let textView = UITextView()

    init(report: @escaping () -> String, copy: @escaping (String) -> Void, clock: Clock = DispatchClock(queue: .main)) {
        self.report = report
        self.copy = copy
        self.clock = clock
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    deinit {
        timer?.cancel()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Diagnóstico"
        view.backgroundColor = Theme.background
        textView.translatesAutoresizingMaskIntoConstraints = false
        textView.isEditable = false
        textView.backgroundColor = Theme.background
        textView.textColor = Theme.text
        textView.font = UIFont(name: "Menlo", size: 13) ?? UIFont.systemFont(ofSize: 13)
        view.addSubview(textView)
        NSLayoutConstraint.activate([
            textView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            textView.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            textView.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 12),
            textView.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -12)
        ])
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "Copiar", style: .plain, target: self, action: #selector(copyTapped))
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        refresh()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        timer?.cancel()
        timer = nil
    }

    private func refresh() {
        textView.text = report()
        timer?.cancel()
        timer = clock.schedule(after: DiagnosticsViewController.refreshInterval) { [weak self] in
            self?.refresh()
        }
    }

    @objc func copyTapped() {
        copy(textView.text ?? "")
    }
}

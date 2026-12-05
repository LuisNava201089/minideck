import UIKit

/// Lista de equipos: tocar elige, (i) edita, deslizar borra, + agrega.
/// Agregar = código de 6 dígitos de `npm run pair`; "Avanzado" permite pegar el token.
/// El token nunca se muestra.
final class DevicesViewController: UITableViewController {

    /// true si cambió el equipo elegido o se editó/borró ese equipo.
    var onChange: ((Bool) -> Void)?

    private let store: DeviceStore
    private let tokens: TokenStore

    private struct Draft {
        var name: String
        var host: String
        var port: String
        var token: String
    }

    private let pairing: DevicePairing

    init(store: DeviceStore, tokens: TokenStore, makePairingClient: (() -> PairingClient)? = nil) {
        self.store = store
        self.tokens = tokens
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0"
        self.pairing = DevicePairing(store: store, tokens: tokens, makeClient: makePairingClient ?? {
            PairingClient(queue: DispatchQueue(label: "cl.cognito.minideck.pairing"), version: version)
        })
        super.init(style: .plain)
    }

    deinit {
        pairing.cancel()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Equipos"
        tableView.backgroundColor = Theme.background
        tableView.separatorColor = Theme.bar
        tableView.tableFooterView = UIView()
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(close))
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .add, target: self, action: #selector(addDevice))
        updateFooter()
    }

    @objc private func close() {
        dismiss(animated: true, completion: nil)
    }

    /// + pide el código de `npm run pair`; el token a mano queda en "Avanzado".
    @objc private func addDevice() {
        presentPairForm(draft: nil, error: nil)
    }

    /// Se puede mandar un código: no hay otro envío en curso.
    var canSubmitPairing: Bool { return !pairing.isPairing }

    /// Manda el código, como el botón Emparejar del formulario.
    func submitPairing(name: String, host: String, port: String, code: String) {
        startPairing(PairDraft(name: name, host: host, port: port, code: code))
    }

    /// Token rechazado: el formulario de código con los datos del equipo.
    func pairAgain(_ device: Device) {
        presentPairForm(draft: PairDraft(name: device.name, host: device.host, port: String(device.port), code: ""),
                        error: "Emparejamiento rechazado. Corre npm run pair en el PC y escribe el código nuevo.")
    }

    private func updateFooter() {
        guard store.devices.isEmpty else {
            tableView.tableFooterView = UIView()
            return
        }
        let label = UILabel(frame: CGRect(x: 0, y: 0, width: tableView.bounds.width, height: 80))
        label.text = "Sin equipos. Toca + para agregar uno."
        label.textColor = Theme.secondaryText
        label.textAlignment = .center
        tableView.tableFooterView = label
    }

    // MARK: - Tabla

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        return store.devices.count
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "device")
            ?? UITableViewCell(style: .subtitle, reuseIdentifier: "device")
        let devices = store.devices
        guard indexPath.row < devices.count else { return cell }
        let device = devices[indexPath.row]
        let selected = device.id == store.selectedID
        cell.backgroundColor = Theme.background
        cell.textLabel?.textColor = Theme.text
        cell.detailTextLabel?.textColor = Theme.secondaryText
        cell.textLabel?.text = (selected ? "✓ " : "") + device.name
        cell.detailTextLabel?.text = "\(device.host):\(device.port)"
        cell.accessoryType = .detailButton
        cell.tintColor = Theme.accent
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        let devices = store.devices
        guard indexPath.row < devices.count else { return }
        let changed = store.selectedID != devices[indexPath.row].id
        store.selectedID = devices[indexPath.row].id
        tableView.reloadData()
        onChange?(changed)
        dismiss(animated: true, completion: nil)
    }

    override func tableView(_ tableView: UITableView, accessoryButtonTappedForRowWith indexPath: IndexPath) {
        let devices = store.devices
        guard indexPath.row < devices.count else { return }
        presentForm(editing: devices[indexPath.row], draft: nil, error: nil)
    }

    override func tableView(_ tableView: UITableView, commit editingStyle: UITableViewCell.EditingStyle, forRowAt indexPath: IndexPath) {
        guard editingStyle == .delete else { return }
        let devices = store.devices
        guard indexPath.row < devices.count else { return }
        let device = devices[indexPath.row]
        let wasSelected = device.id == store.selectedID
        tokens.deleteToken(for: device.id)
        store.remove(id: device.id)
        tableView.reloadData()
        updateFooter()
        onChange?(wasSelected)
    }

    // MARK: - Formulario

    private func presentForm(editing device: Device?, draft: Draft?, error: String?) {
        let isNew = device == nil
        let message = error ?? "El token se guarda en el Keychain y no se vuelve a mostrar."
        let alert = UIAlertController(title: isNew ? "Nuevo equipo" : "Editar equipo", message: message, preferredStyle: .alert)

        alert.addTextField { field in
            field.placeholder = "Nombre"
            field.text = draft?.name ?? device?.name
            field.autocapitalizationType = .sentences
        }
        alert.addTextField { field in
            field.placeholder = "IP del equipo"
            field.text = draft?.host ?? device?.host
            field.keyboardType = .numbersAndPunctuation
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
        }
        alert.addTextField { field in
            field.placeholder = "Puerto (\(DeviceStore.defaultPort))"
            field.text = draft?.port ?? String(device?.port ?? DeviceStore.defaultPort)
            field.keyboardType = .numberPad
        }
        alert.addTextField { field in
            field.placeholder = isNew ? "Token" : "Token (vacío = no cambia)"
            field.text = draft?.token
            field.isSecureTextEntry = true
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
        }

        alert.addAction(UIAlertAction(title: "Cancelar", style: .cancel, handler: nil))
        alert.addAction(UIAlertAction(title: "Guardar", style: .default) { [weak self, weak alert] _ in
            guard let self = self, let fields = alert?.textFields, fields.count == 4 else { return }
            let draft = Draft(name: fields[0].text ?? "",
                              host: fields[1].text ?? "",
                              port: fields[2].text ?? "",
                              token: fields[3].text ?? "")
            // Esperar a que el alert termine de cerrarse antes de mostrar otro.
            DispatchQueue.main.async {
                self.save(draft, editing: device)
            }
        })
        present(alert, animated: true, completion: nil)
    }

    private func save(_ draft: Draft, editing device: Device?) {
        let result = DeviceValidator.validate(name: draft.name, host: draft.host, port: draft.port,
                                              token: draft.token, isNew: device == nil)
        switch result {
        case .failure(let error):
            presentForm(editing: device, draft: draft, error: error.message)
        case .success(let valid):
            let id = device?.id ?? UUID()
            if !draft.token.isEmpty {
                guard tokens.setToken(draft.token, for: id) else {
                    presentForm(editing: device, draft: draft, error: "No se pudo guardar el token en el Keychain.")
                    return
                }
            }
            store.upsert(Device(id: id, name: valid.name, host: valid.host, port: valid.port))
            var affectsSelected = id == store.selectedID
            if store.selectedID == nil {
                store.selectedID = id
                affectsSelected = true
            }
            tableView.reloadData()
            updateFooter()
            onChange?(affectsSelected)
        }
    }

    // MARK: - Agregar equipo con código

    private struct PairDraft {
        var name: String
        var host: String
        var port: String
        var code: String
    }

    private func presentPairForm(draft: PairDraft?, error: String?) {
        let message = error ?? "Corre npm run pair en el PC y escribe el código de 6 dígitos que muestra."
        let alert = UIAlertController(title: "Agregar equipo", message: message, preferredStyle: .alert)

        alert.addTextField { field in
            field.placeholder = "Nombre"
            field.text = draft?.name
            field.autocapitalizationType = .sentences
        }
        alert.addTextField { field in
            field.placeholder = "IP del equipo"
            field.text = draft?.host
            field.keyboardType = .numbersAndPunctuation
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
        }
        alert.addTextField { field in
            field.placeholder = "Puerto (\(DeviceStore.defaultPort))"
            field.text = draft?.port ?? String(DeviceStore.defaultPort)
            field.keyboardType = .numberPad
        }
        alert.addTextField { field in
            field.placeholder = "Código de 6 dígitos"
            // A propósito vacío al reintentar: el código anterior ya no sirve.
            field.text = nil
            field.keyboardType = .numberPad
            field.autocorrectionType = .no
        }

        // Débil: el alert ya retiene sus acciones; capturarlo fuerte sería un ciclo.
        weak var weakAlert = alert
        func read() -> PairDraft? {
            guard let fields = weakAlert?.textFields, fields.count == 4 else { return nil }
            return PairDraft(name: fields[0].text ?? "", host: fields[1].text ?? "",
                             port: fields[2].text ?? "", code: fields[3].text ?? "")
        }

        let pair = UIAlertAction(title: "Emparejar", style: .default) { [weak self] _ in
            guard let draft = read() else { return }
            DispatchQueue.main.async { self?.startPairing(draft) }
        }
        alert.addAction(pair)
        alert.addAction(UIAlertAction(title: "Avanzado: pegar token", style: .default) { [weak self] _ in
            let typed = read()
            let draft = Draft(name: typed?.name ?? "", host: typed?.host ?? "",
                              port: typed?.port ?? String(DeviceStore.defaultPort), token: "")
            DispatchQueue.main.async { self?.presentForm(editing: nil, draft: draft, error: nil) }
        })
        alert.addAction(UIAlertAction(title: "Cancelar", style: .cancel, handler: nil))
        alert.preferredAction = pair
        // Con un envío en curso no se manda otro código (cada código malo suma un fallo).
        pair.isEnabled = canSubmitPairing
        present(alert, animated: true, completion: nil)
    }

    private func startPairing(_ draft: PairDraft) {
        // Un solo envío a la vez; nunca se reintenta solo.
        guard canSubmitPairing else { return }
        let result = DeviceValidator.validatePairing(name: draft.name, host: draft.host,
                                                     port: draft.port, code: draft.code)
        let valid: DeviceValidator.Valid
        switch result {
        case .failure(let error):
            presentPairForm(draft: draft, error: error.message)
            return
        case .success(let value):
            valid = value
        }

        let progress = UIAlertController(title: "Emparejando…", message: "Conectando con \(valid.name)", preferredStyle: .alert)
        progress.addAction(UIAlertAction(title: "Cancelar", style: .cancel) { [weak self] _ in
            self?.pairing.cancel()
        })
        present(progress, animated: true, completion: nil)

        pairing.pair(valid, code: draft.code) { [weak self, weak progress] outcome in
            let finish = {
                guard let self = self else { return }
                switch outcome {
                case .success:
                    self.tableView.reloadData()
                    self.updateFooter()
                    // Queda elegido: la Botonera conecta con hello y el token nuevo.
                    self.onChange?(true)
                case .failure(let failure):
                    self.presentPairForm(draft: draft, error: failure.message)
                }
            }
            if let progress = progress, progress.presentingViewController != nil {
                progress.dismiss(animated: true, completion: finish)
            } else {
                finish()
            }
        }
    }
}

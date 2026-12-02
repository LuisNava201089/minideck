import UIKit

/// Lista de equipos: tocar elige, (i) edita, deslizar borra, + agrega.
/// El token se pide en un campo oculto y nunca se vuelve a mostrar.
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

    init(store: DeviceStore, tokens: TokenStore) {
        self.store = store
        self.tokens = tokens
        super.init(style: .plain)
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

    @objc private func addDevice() {
        presentForm(editing: nil, draft: nil, error: nil)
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
}

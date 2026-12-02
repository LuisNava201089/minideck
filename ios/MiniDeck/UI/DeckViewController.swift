import UIKit

/// Pestaña "Botonera": equipo elegido, estado de la conexión, brillo y grilla de botones.
final class DeckViewController: UIViewController, UICollectionViewDataSource, UICollectionViewDelegateFlowLayout, DeckConnectionDelegate {

    private let store: DeviceStore
    private let tokens: TokenStore
    private let brightness: BrightnessController
    private let connection: DeckConnection

    private var buttons: [DeckButton] = []
    private var observers: [NSObjectProtocol] = []

    private let deviceButton = UIButton(type: .system)
    private let statusDot = UIView()
    private let statusLabel = UILabel()
    private let retryButton = UIButton(type: .system)
    private let dimButton = UIButton(type: .system)
    private let messageLabel = UILabel()
    private let emptyLabel = UILabel()
    private let collectionView = UICollectionView(frame: .zero, collectionViewLayout: UICollectionViewFlowLayout())

    init(store: DeviceStore, tokens: TokenStore, brightness: BrightnessController = BrightnessController(screen: UIScreen.main)) {
        self.store = store
        self.tokens = tokens
        self.brightness = brightness
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0"
        self.connection = DeckConnection(
            queue: DispatchQueue(label: "cl.cognito.minideck.connection"),
            version: version,
            tokenProvider: { [weak tokens] id in tokens?.token(for: id) })
        super.init(nibName: nil, bundle: nil)
        connection.delegate = self
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        brightness.restore()
    }

    // MARK: - Ciclo de vida

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background
        buildLayout()

        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.brightness.restore()
            self?.updateDimButton()
            self?.connection.enterBackground()
        })
        observers.append(center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.connection.enterForeground()
        })
        observers.append(center.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] _ in
            self?.brightness.restore()
        })

        render(.idle)
        reloadTarget(force: false)
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        brightness.restore()
        updateDimButton()
    }

    // MARK: - Layout

    private func buildLayout() {
        deviceButton.setTitleColor(Theme.accent, for: .normal)
        deviceButton.titleLabel?.font = UIFont.systemFont(ofSize: 20, weight: .semibold)
        deviceButton.addTarget(self, action: #selector(showDevices), for: .touchUpInside)
        deviceButton.setContentHuggingPriority(.required, for: .horizontal)

        statusDot.layer.cornerRadius = 6
        statusDot.widthAnchor.constraint(equalToConstant: 12).isActive = true
        statusDot.heightAnchor.constraint(equalToConstant: 12).isActive = true

        statusLabel.textColor = Theme.text
        statusLabel.font = UIFont.systemFont(ofSize: 16, weight: .regular)
        statusLabel.numberOfLines = 2
        statusLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
        statusLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        retryButton.setTitle("Reintentar", for: .normal)
        retryButton.setTitleColor(Theme.accent, for: .normal)
        retryButton.titleLabel?.font = UIFont.systemFont(ofSize: 18, weight: .semibold)
        retryButton.addTarget(self, action: #selector(retry), for: .touchUpInside)
        retryButton.isHidden = true
        retryButton.setContentHuggingPriority(.required, for: .horizontal)

        dimButton.setTitleColor(Theme.accent, for: .normal)
        dimButton.titleLabel?.font = UIFont.systemFont(ofSize: 18, weight: .medium)
        dimButton.addTarget(self, action: #selector(cycleBrightness), for: .touchUpInside)
        dimButton.setContentHuggingPriority(.required, for: .horizontal)
        updateDimButton()

        let topBar = UIStackView(arrangedSubviews: [deviceButton, statusDot, statusLabel, retryButton, dimButton])
        topBar.translatesAutoresizingMaskIntoConstraints = false
        topBar.axis = .horizontal
        topBar.alignment = .center
        topBar.spacing = 14
        view.addSubview(topBar)

        messageLabel.translatesAutoresizingMaskIntoConstraints = false
        messageLabel.textColor = Theme.secondaryText
        messageLabel.font = UIFont.systemFont(ofSize: 14)
        view.addSubview(messageLabel)

        collectionView.translatesAutoresizingMaskIntoConstraints = false
        collectionView.backgroundColor = .clear
        collectionView.dataSource = self
        collectionView.delegate = self
        collectionView.register(ButtonCell.self, forCellWithReuseIdentifier: ButtonCell.reuseID)
        collectionView.alwaysBounceVertical = true
        view.addSubview(collectionView)

        emptyLabel.translatesAutoresizingMaskIntoConstraints = false
        emptyLabel.textColor = Theme.secondaryText
        emptyLabel.font = UIFont.systemFont(ofSize: 20)
        emptyLabel.textAlignment = .center
        emptyLabel.numberOfLines = 0
        view.addSubview(emptyLabel)

        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            topBar.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
            topBar.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 20),
            topBar.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -20),
            topBar.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),

            messageLabel.topAnchor.constraint(equalTo: topBar.bottomAnchor, constant: 4),
            messageLabel.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 20),
            messageLabel.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -20),

            collectionView.topAnchor.constraint(equalTo: messageLabel.bottomAnchor, constant: 8),
            collectionView.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
            collectionView.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
            collectionView.bottomAnchor.constraint(equalTo: guide.bottomAnchor),

            emptyLabel.centerXAnchor.constraint(equalTo: collectionView.centerXAnchor),
            emptyLabel.centerYAnchor.constraint(equalTo: collectionView.centerYAnchor),
            emptyLabel.widthAnchor.constraint(lessThanOrEqualTo: collectionView.widthAnchor, constant: -80)
        ])
    }

    // MARK: - Equipo

    private func reloadTarget(force: Bool) {
        let device = store.selectedDevice
        deviceButton.setTitle(device.map { "\($0.name) ▾" } ?? "Equipo ▾", for: .normal)
        let target = device.flatMap { d -> ConnectionTarget? in
            guard let port = UInt16(exactly: d.port) else { return nil }
            return ConnectionTarget(deviceID: d.id, host: d.host, port: port)
        }
        if force || target == nil {
            buttons = []
            collectionView.reloadData()
        }
        updateEmptyLabel()
        connection.setTarget(target, forceRestart: force)
    }

    @objc private func showDevices() {
        let list = DevicesViewController(store: store, tokens: tokens)
        list.onChange = { [weak self] affectsSelected in
            if affectsSelected {
                self?.reloadTarget(force: true)
            }
        }
        let nav = UINavigationController(rootViewController: list)
        nav.modalPresentationStyle = .formSheet
        nav.navigationBar.barStyle = .black
        nav.navigationBar.tintColor = Theme.accent
        present(nav, animated: true, completion: nil)
    }

    @objc private func retry() {
        messageLabel.text = nil
        connection.retryManually()
    }

    @objc private func cycleBrightness() {
        brightness.cycle()
        updateDimButton()
    }

    private func updateDimButton() {
        dimButton.setTitle(brightness.level.title, for: .normal)
    }

    private func updateEmptyLabel() {
        if store.selectedDevice == nil {
            emptyLabel.text = "Sin equipo. Toca “Equipo” para agregar uno."
        } else if buttons.isEmpty {
            emptyLabel.text = "Sin botones todavía."
        } else {
            emptyLabel.text = nil
        }
        emptyLabel.isHidden = emptyLabel.text == nil
    }

    // MARK: - Estado

    private func render(_ state: ConnectionState) {
        let text: String
        let color: UIColor
        var showRetry = false
        switch state {
        case .idle:
            text = "Sin equipo"
            color = Theme.secondaryText
        case .missingToken:
            text = "Falta el token: edita el equipo"
            color = Theme.warning
        case .connecting:
            text = "Conectando…"
            color = Theme.warning
        case .handshaking:
            text = "Autenticando…"
            color = Theme.warning
        case .connected(let host):
            text = host.isEmpty ? "Conectado" : "Conectado a \(host)"
            color = Theme.ok
        case .waitingRetry(let seconds, let reason):
            text = "Desconectado: \(reason). Reintento en \(seconds) s"
            color = Theme.error
        case .disconnected(let reason):
            text = "Desconectado: \(reason)"
            color = Theme.error
            showRetry = true
        case .paused:
            text = "En pausa"
            color = Theme.secondaryText
        case .authRejected:
            text = "Token rechazado. Edita el equipo o reintenta."
            color = Theme.error
            showRetry = true
        }
        statusLabel.text = text
        statusDot.backgroundColor = color
        retryButton.isHidden = !showRetry
    }

    // MARK: - DeckConnectionDelegate (hilo principal)

    func connection(_ connection: DeckConnection, didChange state: ConnectionState) {
        render(state)
    }

    func connection(_ connection: DeckConnection, didReceive buttons: [DeckButton]) {
        self.buttons = buttons
        collectionView.reloadData()
        updateEmptyLabel()
    }

    func connection(_ connection: DeckConnection, press id: String, finished outcome: PressOutcome) {
        let ok = outcome == .ok
        for indexPath in collectionView.indexPathsForVisibleItems where indexPath.item < buttons.count && buttons[indexPath.item].id == id {
            (collectionView.cellForItem(at: indexPath) as? ButtonCell)?.flash(ok: ok)
        }
        if case .failed(let reason) = outcome {
            let label = buttons.first { $0.id == id }?.label ?? id
            messageLabel.text = "\(label): \(reason)"
        } else {
            messageLabel.text = nil
        }
    }

    // MARK: - Grilla

    func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
        return buttons.count
    }

    func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
        let cell = collectionView.dequeueReusableCell(withReuseIdentifier: ButtonCell.reuseID, for: indexPath)
        if let buttonCell = cell as? ButtonCell {
            buttonCell.configure(with: buttons[indexPath.item])
        }
        return cell
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
        collectionView.deselectItem(at: indexPath, animated: false)
        guard indexPath.item < buttons.count else { return }
        (collectionView.cellForItem(at: indexPath) as? ButtonCell)?.showPending()
        connection.press(id: buttons[indexPath.item].id)
    }

    private let spacing: CGFloat = 14

    func collectionView(_ collectionView: UICollectionView, layout collectionViewLayout: UICollectionViewLayout, sizeForItemAt indexPath: IndexPath) -> CGSize {
        let available = collectionView.bounds.width - spacing * 2
        let columns = max(2, Int(available / 180))
        let width = floor((available - spacing * CGFloat(columns - 1)) / CGFloat(columns))
        return CGSize(width: max(width, 60), height: max(width * 0.7, 60))
    }

    func collectionView(_ collectionView: UICollectionView, layout collectionViewLayout: UICollectionViewLayout, insetForSectionAt section: Int) -> UIEdgeInsets {
        return UIEdgeInsets(top: spacing, left: spacing, bottom: spacing, right: spacing)
    }

    func collectionView(_ collectionView: UICollectionView, layout collectionViewLayout: UICollectionViewLayout, minimumLineSpacingForSectionAt section: Int) -> CGFloat {
        return spacing
    }

    func collectionView(_ collectionView: UICollectionView, layout collectionViewLayout: UICollectionViewLayout, minimumInteritemSpacingForSectionAt section: Int) -> CGFloat {
        return spacing
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        collectionView.collectionViewLayout.invalidateLayout()
    }
}

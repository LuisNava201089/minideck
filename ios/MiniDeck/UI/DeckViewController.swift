import UIKit

/// Pestaña "Botonera": equipo elegido, estado de la conexión, brillo y grilla de botones.
final class DeckViewController: UIViewController, UICollectionViewDataSource, UICollectionViewDelegateFlowLayout, DeckConnectionDelegate {

    private let store: DeviceStore
    private let tokens: TokenStore
    private let brightness: BrightnessController
    private let connection: DeckConnection

    private(set) var navigator = DeckNavigator()
    /// Multi en curso: id → texto de avance. Vive aquí porque las celdas se reciclan.
    private(set) var runningMultis: [String: String] = [:]
    // ESQUELETO (sesión 4)
    private(set) var runningFractions: [String: CGFloat] = [:]

    func availability(of button: DeckButton) -> (online: Bool, obsDown: Bool) {
        return (true, false)
    }
    private var buttons: [DeckButton] { return navigator.visible }
    /// Último obsState del servidor; nil sin conexión o si el servidor no manda.
    private(set) var obsState: ObsState?
    /// Último micState; nil sin conexión o si no se sabe.
    private(set) var micMuted: Bool?
    private var serverConnected = false
    private var observers: [NSObjectProtocol] = []

    private let deviceButton = UIButton(type: .system)
    private let statusDot = UIView()
    let statusLabel = UILabel()
    let retryButton = UIButton(type: .system)
    /// Token rechazado: lleva a emparejar de nuevo (no se ofrece reintentar).
    let pairButton = UIButton(type: .system)
    /// Quién abre el emparejamiento; sin él, la Botonera presenta Equipos.
    var onPairRequest: (() -> Void)?
    /// El engranaje: lo asigna el contenedor.
    var onOpenSettings: (() -> Void)?
    let settingsButton = IconButton(icon: "settings", color: Theme.accent)
    /// Contadores del Diagnóstico (toques y conexión).
    private let stats: AppStats
    /// Un botón quedó presionado y todavía no se soltó ni se canceló.
    private var touchPending = false
    private let dimButton = UIButton(type: .system)
    private let messageLabel = UILabel()
    private let emptyLabel = UILabel()
    /// Aviso chico en los perfiles con botones de OBS.
    let obsLabel = UILabel()
    let collectionView = UICollectionView(frame: .zero, collectionViewLayout: UICollectionViewFlowLayout())
    let profileControl = UISegmentedControl()
    let profileScroll = UIScrollView()
    let backButton = UIButton(type: .system)
    let folderLabel = UILabel()
    let folderBar = UIStackView()

    /// `connection`: la que comparte con la vista Pantalla. Sin ella crea una propia.
    init(store: DeviceStore, tokens: TokenStore, brightness: BrightnessController = BrightnessController(screen: UIScreen.main),
         connection: DeckConnection? = nil, stats: AppStats = AppStats()) {
        self.store = store
        self.tokens = tokens
        self.brightness = brightness
        self.stats = stats
        self.connection = connection ?? DeckConnection.forApp(tokens: tokens)
        super.init(nibName: nil, bundle: nil)
        self.connection.delegate = self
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

        // El segundo plano de la conexión y del vídeo lo maneja AppDelegate; aquí solo el brillo.
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.brightness.restore()
            self?.updateDimButton()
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

        pairButton.setTitle("Emparejar", for: .normal)
        pairButton.setTitleColor(Theme.accent, for: .normal)
        pairButton.titleLabel?.font = UIFont.systemFont(ofSize: 18, weight: .semibold)
        pairButton.addTarget(self, action: #selector(pairAgain), for: .touchUpInside)
        pairButton.isHidden = true
        pairButton.setContentHuggingPriority(.required, for: .horizontal)

        dimButton.setTitleColor(Theme.accent, for: .normal)
        dimButton.titleLabel?.font = UIFont.systemFont(ofSize: 18, weight: .medium)
        dimButton.addTarget(self, action: #selector(cycleBrightness), for: .touchUpInside)
        dimButton.setContentHuggingPriority(.required, for: .horizontal)
        updateDimButton()

        settingsButton.accessibilityLabel = "Ajustes"
        settingsButton.addTarget(self, action: #selector(openSettings), for: .touchUpInside)

        let topBar = UIStackView(arrangedSubviews: [deviceButton, statusDot, statusLabel, retryButton, pairButton,
                                                    dimButton, settingsButton])
        topBar.translatesAutoresizingMaskIntoConstraints = false
        topBar.axis = .horizontal
        topBar.alignment = .center
        topBar.spacing = 14
        view.addSubview(topBar)

        messageLabel.textColor = Theme.secondaryText
        messageLabel.font = UIFont.systemFont(ofSize: 14)

        profileControl.translatesAutoresizingMaskIntoConstraints = false
        profileControl.tintColor = Theme.accent
        profileControl.apportionsSegmentWidthsByContent = true
        profileControl.setTitleTextAttributes([.font: UIFont.systemFont(ofSize: 17, weight: .medium)], for: .normal)
        profileControl.addTarget(self, action: #selector(profileChanged), for: .valueChanged)
        profileScroll.showsHorizontalScrollIndicator = false
        profileScroll.addSubview(profileControl)
        profileScroll.isHidden = true

        backButton.setTitle("‹ Volver", for: .normal)
        backButton.setTitleColor(Theme.accent, for: .normal)
        backButton.titleLabel?.font = UIFont.systemFont(ofSize: 20, weight: .semibold)
        backButton.addTarget(self, action: #selector(goBack), for: .touchUpInside)
        backButton.setContentHuggingPriority(.required, for: .horizontal)
        folderLabel.textColor = Theme.text
        folderLabel.font = UIFont.systemFont(ofSize: 20, weight: .semibold)
        folderBar.addArrangedSubview(backButton)
        folderBar.addArrangedSubview(folderLabel)
        folderBar.axis = .horizontal
        folderBar.spacing = 16
        folderBar.isHidden = true

        obsLabel.text = "● OBS desconectado"
        obsLabel.textColor = Theme.warning
        obsLabel.font = UIFont.systemFont(ofSize: 14, weight: .medium)
        obsLabel.isHidden = true

        // En un stack: lo que está oculto no deja hueco.
        let header = UIStackView(arrangedSubviews: [profileScroll, folderBar, obsLabel, messageLabel])
        header.translatesAutoresizingMaskIntoConstraints = false
        header.axis = .vertical
        header.spacing = 8
        view.addSubview(header)

        collectionView.translatesAutoresizingMaskIntoConstraints = false
        collectionView.backgroundColor = .clear
        collectionView.dataSource = self
        collectionView.delegate = self
        collectionView.register(ButtonCell.self, forCellWithReuseIdentifier: ButtonCell.reuseID)
        collectionView.alwaysBounceVertical = true
        // El presionado se ve al instante; el paginado solo gana si el dedo se
        // mueve en horizontal más allá del umbral del sistema.
        collectionView.delaysContentTouches = false
        view.addSubview(collectionView)

        emptyLabel.translatesAutoresizingMaskIntoConstraints = false
        emptyLabel.textColor = Theme.secondaryText
        emptyLabel.font = UIFont.systemFont(ofSize: 20)
        emptyLabel.textAlignment = .center
        emptyLabel.numberOfLines = 0
        view.addSubview(emptyLabel)

        // 999: al ocultarse, el stack lo aplasta sin conflicto de restricciones.
        let profileHeight = profileScroll.heightAnchor.constraint(equalToConstant: 40)
        profileHeight.priority = UILayoutPriority(999)

        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            topBar.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
            topBar.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 20),
            topBar.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -20),
            topBar.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),

            header.topAnchor.constraint(equalTo: topBar.bottomAnchor, constant: 8),
            header.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 20),
            header.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -20),

            profileHeight,
            profileControl.topAnchor.constraint(equalTo: profileScroll.contentLayoutGuide.topAnchor),
            profileControl.bottomAnchor.constraint(equalTo: profileScroll.contentLayoutGuide.bottomAnchor),
            profileControl.leadingAnchor.constraint(equalTo: profileScroll.contentLayoutGuide.leadingAnchor),
            profileControl.trailingAnchor.constraint(equalTo: profileScroll.contentLayoutGuide.trailingAnchor),
            profileControl.heightAnchor.constraint(equalTo: profileScroll.frameLayoutGuide.heightAnchor),

            collectionView.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 8),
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
            navigator.reset()
            runningMultis = [:]
        }
        refreshDeck()
        connection.setTarget(target, forceRestart: force)
    }

    @objc private func showDevices() {
        presentDevices(pairing: nil)
    }

    /// Equipos en una hoja. Con `pairing`, abre enseguida el formulario de código
    /// con los datos de ese equipo (token rechazado).
    private func presentDevices(pairing device: Device?) {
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
        present(nav, animated: true) { [weak list] in
            if let device = device { list?.pairAgain(device) }
        }
    }

    @objc private func retry() {
        messageLabel.text = nil
        connection.retryManually()
    }

    /// Token rechazado: a emparejar de nuevo. Nunca reintenta con el token viejo.
    @objc private func pairAgain() {
        if let handler = onPairRequest {
            handler()
            return
        }
        presentDevices(pairing: store.selectedDevice)
    }

    @objc private func openSettings() {
        onOpenSettings?()
    }

    @objc private func cycleBrightness() {
        brightness.cycle()
        updateDimButton()
    }

    /// También la llama el contenedor después de restaurar el brillo.
    func updateDimButton() {
        dimButton.setTitle(brightness.level.title, for: .normal)
    }

    private func updateEmptyLabel() {
        if store.selectedDevice == nil {
            emptyLabel.text = "Sin equipo. Toca “Equipo” para agregar uno."
        } else if buttons.isEmpty {
            emptyLabel.text = navigator.folderTitle == nil ? "Sin botones todavía." : "Carpeta vacía."
        } else {
            emptyLabel.text = nil
        }
        emptyLabel.isHidden = emptyLabel.text == nil
    }

    // MARK: - Perfiles y carpetas

    private func refreshDeck() {
        let names = navigator.profiles.map { $0.name }
        let shown = (0..<profileControl.numberOfSegments).map { profileControl.titleForSegment(at: $0) ?? "" }
        if names != shown {
            profileControl.removeAllSegments()
            for (index, name) in names.enumerated() {
                profileControl.insertSegment(withTitle: name, at: index, animated: false)
            }
        }
        profileControl.selectedSegmentIndex = names.isEmpty ? UISegmentedControl.noSegment : navigator.profileIndex
        profileScroll.isHidden = names.count < 2
        folderBar.isHidden = navigator.folderTitle == nil
        folderLabel.text = navigator.folderTitle
        collectionView.reloadData()
        updateEmptyLabel()
        updateObsLabel()
    }

    // MARK: - OBS

    /// Solo con el servidor conectado y OBS conectado del otro lado.
    private var liveObs: ObsState? {
        guard serverConnected, let obs = obsState, obs.connected else { return nil }
        return obs
    }

    private func updateObsLabel() {
        obsLabel.isHidden = !(serverConnected && navigator.profileUsesObs && liveObs == nil)
    }

    /// Repinta los botones sin recargar la grilla (no corta destellos ni avances).
    private func applyObs() {
        updateObsLabel()
        for case let cell as ButtonCell in collectionView.visibleCells {
            cell.updateObs(liveObs)
            cell.updateMic(muted: micMuted)
        }
    }

    /// Muestra otro grupo de botones desde arriba.
    private func showNewGroup() {
        messageLabel.text = nil
        refreshDeck()
        collectionView.setContentOffset(.zero, animated: false)
    }

    @objc func profileChanged() {
        guard navigator.selectProfile(at: profileControl.selectedSegmentIndex) else { return }
        if let device = store.selectedID, let profile = navigator.profileID {
            store.setLastProfile(profile, for: device)
        }
        showNewGroup()
    }

    @objc func goBack() {
        navigator.back()
        showNewGroup()
    }

    // MARK: - Estado

    private func render(_ state: ConnectionState) {
        let text: String
        let color: UIColor
        var showRetry = false
        var showPair = false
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
            // Sin Reintentar: cada intento con el token rechazado suma un fallo
            // en el servidor, y a los 5 bloquea la IP del iPad.
            text = "Emparejamiento rechazado: vuelve a emparejar"
            color = Theme.error
            showPair = true
        }
        statusLabel.text = text
        statusDot.backgroundColor = color
        retryButton.isHidden = !showRetry
        pairButton.isHidden = !showPair
    }

    // MARK: - DeckConnectionDelegate (hilo principal)

    func connection(_ connection: DeckConnection, didChange state: ConnectionState) {
        stats.record(state)
        render(state)
        if case .connected = state {
            serverConnected = true
        } else {
            // Sin conexión no se sabe nada de OBS: ningún botón muestra estado viejo.
            serverConnected = false
            obsState = nil
            micMuted = nil
        }
        applyObs()
    }

    func connection(_ connection: DeckConnection, didReceive obs: ObsState) {
        obsState = obs
        // Si cambia la lista estando dentro de la carpeta de escenas, se rehace entera.
        if navigator.updateScenes(obs.scenes) {
            refreshDeck()
        }
        applyObs()
    }

    func connection(_ connection: DeckConnection, didReceiveMicMuted muted: Bool?) {
        micMuted = muted
        applyObs()
    }

    func connection(_ connection: DeckConnection, didReceive profiles: [DeckProfile]) {
        let remembered = store.selectedID.flatMap { store.lastProfile(for: $0) }
        navigator.update(profiles, preferred: remembered)
        refreshDeck()
    }

    func connection(_ connection: DeckConnection, press id: String, step: Int, of total: Int) {
        guard runningMultis[id] != nil else { return }
        let text = "paso \(step)/\(total)"
        runningMultis[id] = text
        visibleCell(for: id)?.showProgress(text)
    }

    func connection(_ connection: DeckConnection, press id: String, finished outcome: PressOutcome) {
        runningMultis[id] = nil
        visibleCell(for: id)?.flash(ok: outcome == .ok)
        if case .failed(let reason) = outcome {
            // Puede haber cambiado de perfil o de carpeta mientras corría.
            let label = navigator.button(id: id)?.label ?? id
            messageLabel.text = "\(label): \(reason)"
        } else {
            messageLabel.text = nil
        }
    }

    // MARK: - Grilla

    private func visibleCell(for id: String) -> ButtonCell? {
        let path = collectionView.indexPathsForVisibleItems.first { $0.item < buttons.count && buttons[$0.item].id == id }
        return path.flatMap { collectionView.cellForItem(at: $0) as? ButtonCell }
    }

    func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
        return buttons.count
    }

    func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
        let cell = collectionView.dequeueReusableCell(withReuseIdentifier: ButtonCell.reuseID, for: indexPath)
        if let buttonCell = cell as? ButtonCell {
            let button = buttons[indexPath.item]
            buttonCell.configure(with: button, progress: runningMultis[button.id], obs: liveObs, micMuted: micMuted)
        }
        return cell
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
        collectionView.deselectItem(at: indexPath, animated: false)
        guard indexPath.item < buttons.count else { return }
        touchPending = false
        stats.tapDelivered()
        let button = buttons[indexPath.item]
        if button.opensGroup {
            if navigator.enter(folder: button.id) { showNewGroup() }
            return
        }
        let cell = collectionView.cellForItem(at: indexPath) as? ButtonCell
        if button.isMulti {
            // Un segundo toque mientras corre no manda nada.
            guard runningMultis[button.id] == nil else { return }
            runningMultis[button.id] = "iniciando…"
            cell?.showProgress("iniciando…")
        } else {
            cell?.showPending()
        }
        connection.press(id: button.id)
    }

    // MARK: - Toques y paginado (Diagnóstico)

    /// Un botón quedó presionado: si el paginado arranca antes de soltarlo, el
    /// toque se cancela y se cuenta.
    func collectionView(_ collectionView: UICollectionView, didHighlightItemAt indexPath: IndexPath) {
        touchPending = true
    }

    /// La grilla empezó a moverse en vertical: ese toque ya no es de un botón.
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        if scrollView === collectionView { touchPending = false }
    }

    /// Lo llama el contenedor cuando empieza a deslizar entre vistas.
    func pagingDidBegin() {
        guard touchPending else { return }
        touchPending = false
        stats.tapCancelled()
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

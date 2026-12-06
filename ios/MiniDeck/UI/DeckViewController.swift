import UIKit

/// Pestaña "Botonera": equipo elegido, estado de la conexión, brillo y grilla de botones.
final class DeckViewController: UIViewController, UICollectionViewDataSource, UICollectionViewDelegateFlowLayout, DeckConnectionDelegate {

    private let store: DeviceStore
    private let tokens: TokenStore
    private let brightness: BrightnessController
    private let connection: DeckConnection
    /// Imágenes reales de los botones; sin ella, solo los íconos del set.
    private let icons: IconImageStore?

    private(set) var navigator = DeckNavigator()
    /// Multi en curso: id → texto de avance. Vive aquí porque las celdas se reciclan.
    private(set) var runningMultis: [String: String] = [:]
    /// Multi en curso: id → avance (0…1) para la barra de la celda.
    private(set) var runningFractions: [String: CGFloat] = [:]
    private var buttons: [DeckButton] { return navigator.visible }
    /// Último obsState del servidor; nil sin conexión o si el servidor no manda.
    private(set) var obsState: ObsState?
    /// Último micState; nil sin conexión o si no se sabe.
    private(set) var micMuted: Bool?
    private var serverConnected = false
    private var observers: [NSObjectProtocol] = []
    private var laidOutGridSize = CGSize.zero

    private let deviceButton = UIButton(type: .system)
    /// Equipo y estado de la conexión, juntos en una píldora.
    private let statusPill = UIView()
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
    /// Perfiles como píldoras (botones en cápsula) dentro de una fila que se desliza.
    let profileStack = UIStackView()
    private(set) var profileButtons: [ProfilePillButton] = []
    let profileScroll = UIScrollView()

    /// El perfil elegido; `UISegmentedControl.noSegment` (-1) si no hay.
    var selectedProfileIndex: Int {
        return profileButtons.firstIndex(where: { $0.isSelected }) ?? -1
    }
    let backButton = UIButton(type: .system)
    let folderLabel = UILabel()
    let folderBar = UIStackView()

    /// `connection`: la que comparte con la vista Pantalla. Sin ella crea una propia.
    init(store: DeviceStore, tokens: TokenStore, brightness: BrightnessController = BrightnessController(screen: UIScreen.main),
         connection: DeckConnection? = nil, stats: AppStats = AppStats(), icons: IconImageStore? = nil) {
        self.icons = icons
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

        // El segundo plano de la conexión y del video lo maneja AppDelegate; aquí solo el brillo.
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
        deviceButton.setTitleColor(Theme.text, for: .normal)
        deviceButton.titleLabel?.font = Theme.font(Theme.FontSize.body, weight: .semibold)
        deviceButton.addTarget(self, action: #selector(showDevices), for: .touchUpInside)
        deviceButton.setContentHuggingPriority(.required, for: .horizontal)
        // Si falta lugar se acorta el nombre del equipo, nunca el estado.
        deviceButton.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        deviceButton.titleLabel?.lineBreakMode = .byTruncatingTail

        statusDot.layer.cornerRadius = 5
        statusDot.widthAnchor.constraint(equalToConstant: 10).isActive = true
        statusDot.heightAnchor.constraint(equalToConstant: 10).isActive = true

        statusLabel.textColor = Theme.secondaryText
        statusLabel.font = Theme.font(Theme.FontSize.callout)
        // El estado se lee entero siempre ("Conectado" completo): una línea y no se comprime.
        statusLabel.numberOfLines = 1
        statusLabel.setContentHuggingPriority(.required, for: .horizontal)
        statusLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

        retryButton.setTitle("Reintentar", for: .normal)
        retryButton.setTitleColor(Theme.accent, for: .normal)
        retryButton.titleLabel?.font = Theme.font(Theme.FontSize.body, weight: .semibold)
        retryButton.addTarget(self, action: #selector(retry), for: .touchUpInside)
        retryButton.isHidden = true
        retryButton.setContentHuggingPriority(.required, for: .horizontal)

        pairButton.setTitle("Emparejar", for: .normal)
        pairButton.setTitleColor(Theme.accent, for: .normal)
        pairButton.titleLabel?.font = Theme.font(Theme.FontSize.body, weight: .semibold)
        pairButton.addTarget(self, action: #selector(pairAgain), for: .touchUpInside)
        pairButton.isHidden = true
        pairButton.setContentHuggingPriority(.required, for: .horizontal)

        dimButton.setTitleColor(Theme.text, for: .normal)
        dimButton.titleLabel?.font = Theme.font(Theme.FontSize.callout, weight: .semibold)
        dimButton.backgroundColor = Theme.surface
        dimButton.layer.cornerRadius = Theme.minTouch / 2
        dimButton.layer.borderWidth = 1
        dimButton.layer.borderColor = Theme.border.cgColor
        dimButton.contentEdgeInsets = UIEdgeInsets(top: 0, left: 16, bottom: 0, right: 16)
        dimButton.heightAnchor.constraint(equalToConstant: Theme.minTouch).isActive = true
        dimButton.addTarget(self, action: #selector(cycleBrightness), for: .touchUpInside)
        dimButton.setContentHuggingPriority(.required, for: .horizontal)
        updateDimButton()

        settingsButton.accessibilityLabel = "Ajustes"
        settingsButton.addTarget(self, action: #selector(openSettings), for: .touchUpInside)

        // Píldora: equipo · punto · estado.
        let pillStack = UIStackView(arrangedSubviews: [deviceButton, statusDot, statusLabel])
        pillStack.translatesAutoresizingMaskIntoConstraints = false
        pillStack.axis = .horizontal
        pillStack.alignment = .center
        pillStack.spacing = 10
        statusPill.backgroundColor = Theme.surface
        statusPill.layer.cornerRadius = Theme.minTouch / 2
        statusPill.layer.borderWidth = 1
        statusPill.layer.borderColor = Theme.border.cgColor
        statusPill.addSubview(pillStack)
        NSLayoutConstraint.activate([
            statusPill.heightAnchor.constraint(equalToConstant: Theme.minTouch),
            pillStack.leadingAnchor.constraint(equalTo: statusPill.leadingAnchor, constant: 16),
            pillStack.trailingAnchor.constraint(equalTo: statusPill.trailingAnchor, constant: -18),
            pillStack.topAnchor.constraint(equalTo: statusPill.topAnchor),
            pillStack.bottomAnchor.constraint(equalTo: statusPill.bottomAnchor)
        ])
        statusPill.setContentHuggingPriority(.defaultHigh, for: .horizontal)
        let spacer = UIView()
        spacer.setContentHuggingPriority(UILayoutPriority(1), for: .horizontal)
        spacer.setContentCompressionResistancePriority(UILayoutPriority(1), for: .horizontal)

        let topBar = UIStackView(arrangedSubviews: [statusPill, retryButton, pairButton, spacer,
                                                    dimButton, settingsButton])
        topBar.translatesAutoresizingMaskIntoConstraints = false
        topBar.axis = .horizontal
        topBar.alignment = .center
        topBar.spacing = 14
        view.addSubview(topBar)

        messageLabel.textColor = Theme.auxText
        messageLabel.font = Theme.font(Theme.FontSize.caption)

        profileStack.translatesAutoresizingMaskIntoConstraints = false
        profileStack.axis = .horizontal
        profileStack.alignment = .fill
        profileStack.distribution = .fill
        profileStack.spacing = 10
        profileScroll.showsHorizontalScrollIndicator = false
        profileScroll.addSubview(profileStack)
        profileScroll.isHidden = true

        backButton.setTitle("‹ Volver", for: .normal)
        backButton.setTitleColor(Theme.accent, for: .normal)
        backButton.titleLabel?.font = Theme.font(Theme.FontSize.body, weight: .semibold)
        backButton.addTarget(self, action: #selector(goBack), for: .touchUpInside)
        backButton.setContentHuggingPriority(.required, for: .horizontal)
        folderLabel.textColor = Theme.text
        folderLabel.font = Theme.font(Theme.FontSize.title, weight: .semibold)
        folderBar.addArrangedSubview(backButton)
        folderBar.addArrangedSubview(folderLabel)
        folderBar.axis = .horizontal
        folderBar.spacing = 16
        folderBar.isHidden = true

        obsLabel.text = "● OBS desconectado"
        obsLabel.textColor = Theme.warning
        obsLabel.font = Theme.font(Theme.FontSize.caption, weight: .medium)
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
        emptyLabel.font = Theme.font(Theme.FontSize.body)
        emptyLabel.textAlignment = .center
        emptyLabel.numberOfLines = 0
        view.addSubview(emptyLabel)

        // 999: al ocultarse, el stack lo aplasta sin conflicto de restricciones.
        let profileHeight = profileScroll.heightAnchor.constraint(equalToConstant: ProfilePillButton.height)
        profileHeight.priority = UILayoutPriority(999)

        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            topBar.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
            topBar.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 20),
            topBar.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -20),
            topBar.heightAnchor.constraint(greaterThanOrEqualToConstant: Theme.minTouch),

            header.topAnchor.constraint(equalTo: topBar.bottomAnchor, constant: 8),
            header.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 20),
            header.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -20),

            profileHeight,
            profileStack.topAnchor.constraint(equalTo: profileScroll.contentLayoutGuide.topAnchor),
            profileStack.bottomAnchor.constraint(equalTo: profileScroll.contentLayoutGuide.bottomAnchor),
            profileStack.leadingAnchor.constraint(equalTo: profileScroll.contentLayoutGuide.leadingAnchor),
            profileStack.trailingAnchor.constraint(equalTo: profileScroll.contentLayoutGuide.trailingAnchor),
            profileStack.heightAnchor.constraint(equalTo: profileScroll.frameLayoutGuide.heightAnchor),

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
            runningFractions = [:]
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
        let shown = profileButtons.map { $0.title(for: .normal) ?? "" }
        if names != shown {
            profileButtons.forEach { $0.removeFromSuperview() }
            profileButtons = names.enumerated().map { index, name in
                let button = ProfilePillButton(title: name, index: index)
                button.addTarget(self, action: #selector(profilePillTapped(_:)), for: .touchUpInside)
                profileStack.addArrangedSubview(button)
                return button
            }
        }
        for (index, button) in profileButtons.enumerated() {
            button.isSelected = index == navigator.profileIndex
        }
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

    /// Si el botón se puede usar ahora: el servidor conectado y, si depende de
    /// OBS, OBS conectado del otro lado.
    func availability(of button: DeckButton) -> (online: Bool, obsDown: Bool) {
        return (serverConnected, serverConnected && liveObs == nil && button.usesObs)
    }

    private func updateObsLabel() {
        obsLabel.isHidden = !(serverConnected && navigator.profileUsesObs && liveObs == nil)
    }

    /// Repinta los botones sin recargar la grilla (no corta destellos ni avances).
    private func applyObs() {
        updateObsLabel()
        for path in collectionView.indexPathsForVisibleItems where path.item < buttons.count {
            guard let cell = collectionView.cellForItem(at: path) as? ButtonCell else { continue }
            let state = availability(of: buttons[path.item])
            cell.updateAvailability(online: state.online, obsDown: state.obsDown)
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

    @objc func profilePillTapped(_ sender: UIButton) {
        guard navigator.selectProfile(at: sender.tag) else { return }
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
        case .connected:
            // El equipo ya está en la píldora y el host en Métricas: el estado va corto y entero.
            text = "Conectado"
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
        let text = "Paso \(step) de \(total)"
        runningMultis[id] = text
        runningFractions[id] = total > 0 ? CGFloat(step) / CGFloat(total) : nil
        visibleCell(for: id)?.showProgress(text, fraction: runningFractions[id])
    }

    func connection(_ connection: DeckConnection, press id: String, finished outcome: PressOutcome) {
        runningMultis[id] = nil
        runningFractions[id] = nil
        var shortReason: String?
        if case .failed(let reason) = outcome { shortReason = reason }
        visibleCell(for: id)?.flash(ok: outcome == .ok, reason: shortReason)
        if case .failed(let reason) = outcome {
            // Puede haber cambiado de perfil o de carpeta mientras corría.
            let label = navigator.button(id: id)?.label ?? id
            messageLabel.text = "\(label): \(reason)"
        } else {
            messageLabel.text = nil
        }
    }

    /// Llegó (o se cargó del disco) la imagen `hash`: se pone en las celdas a la
    /// vista que la usan, sin recargarlas (no corta un destello ni un avance).
    func iconImageReady(_ hash: String) {
        guard let image = icons?.image(for: hash) else { return }
        for path in collectionView.indexPathsForVisibleItems where path.item < buttons.count {
            guard buttons[path.item].iconImage == hash,
                  let cell = collectionView.cellForItem(at: path) as? ButtonCell else { continue }
            cell.setIconImage(image)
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
            let state = availability(of: button)
            buttonCell.configure(with: button, progress: runningMultis[button.id], obs: liveObs, micMuted: micMuted,
                                 online: state.online, obsDown: state.obsDown, fraction: runningFractions[button.id],
                                 image: icons?.image(for: button.iconImage))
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
            runningFractions[button.id] = 0
            cell?.showProgress("iniciando…", fraction: 0)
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
    /// Grilla de 5 × 3 (plan, sección 1); con más botones, se desplaza en vertical.
    static let columns = 5
    static let rows = 3

    func collectionView(_ collectionView: UICollectionView, layout collectionViewLayout: UICollectionViewLayout, sizeForItemAt indexPath: IndexPath) -> CGSize {
        let columns = CGFloat(DeckViewController.columns)
        let rows = CGFloat(DeckViewController.rows)
        let width = floor((collectionView.bounds.width - spacing * 2 - spacing * (columns - 1)) / columns)
        let fit = floor((collectionView.bounds.height - spacing * 2 - spacing * (rows - 1)) / rows)
        // Sin alto todavía (antes del primer layout) se usa el ancho.
        let height = fit > 0 ? min(fit, width) : width
        return CGSize(width: max(width, Theme.minTouch), height: max(height, Theme.minTouch))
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

    /// El alto de la grilla cambia con la cabecera (perfiles, carpeta, avisos).
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if collectionView.bounds.size != laidOutGridSize {
            laidOutGridSize = collectionView.bounds.size
            collectionView.collectionViewLayout.invalidateLayout()
        }
    }
}

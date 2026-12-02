import UIKit

/// Pestaña "Pantalla": espejo (solo ver) de un monitor del equipo.
///
/// La imagen ocupa todo el espacio con su aspecto correcto. Abajo, una barra
/// con el selector de monitor y los botones, y una línea chica de diagnóstico.
/// Al salir de la pestaña o ir a background el espejo se detiene.
final class ScreenViewController: UIViewController, DeckScreenDelegate {

    enum Mode: Equatable {
        case stopped
        /// Pidiendo o recibiendo cuadros.
        case running
        /// Detenido en el servidor, con la última imagen a la vista.
        case paused
    }

    static let idleText = "Toca Iniciar para ver la pantalla del equipo"
    static let fpsInterval: TimeInterval = 0.5

    private let connection: DeckConnection
    private let decoder: ScreenDecoder
    private let diagnostics: () -> String
    private let clock: Clock

    private(set) var mode: Mode = .stopped
    private(set) var monitors: [ScreenMonitor] = []
    private var connected = false
    private var refreshing = false
    private var visible = false
    /// Respuestas `active:false` que se esperan por stops propios: no son un corte del servidor.
    private var pendingStopReplies = 0
    private var meter = FpsMeter()
    private var diagnosticsTimer: Cancellable?
    private var fpsTimer: Cancellable?
    private var observers: [NSObjectProtocol] = []

    let imageView = UIImageView()
    let fpsLabel = UILabel()
    let messageLabel = UILabel()
    let monitorControl = UISegmentedControl()
    let refreshButton = UIButton(type: .system)
    let startButton = UIButton(type: .system)
    let pauseButton = UIButton(type: .system)
    let stopButton = UIButton(type: .system)
    let diagnosticsLabel = UILabel()

    init(connection: DeckConnection,
         diagnostics: @escaping () -> String,
         clock: Clock = DispatchClock(queue: .main),
         decoder: ScreenDecoder = ScreenDecoder()) {
        self.connection = connection
        self.diagnostics = diagnostics
        self.clock = clock
        self.decoder = decoder
        super.init(nibName: nil, bundle: nil)
        connection.screenDelegate = self
        decoder.onImage = { [weak self] image in self?.show(image) }
        // Corre en la cola de la conexión: ahí solo se deja el JPEG en la casilla del decodificador.
        connection.setScreenFrameHandler { [weak decoder] jpeg in decoder?.submit(jpeg) }
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    // MARK: - Ciclo de vida

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background
        buildLayout()
        observers.append(NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.halt()
        })
        messageLabel.text = ScreenViewController.idleText
        updateControls()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        visible = true
        refreshDiagnostics()
        refreshFps()
        if connected, monitors.isEmpty {
            connection.requestMonitors(refresh: false)
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        visible = false
        diagnosticsTimer?.cancel()
        diagnosticsTimer = nil
        fpsTimer?.cancel()
        fpsTimer = nil
        halt()
    }

    // MARK: - Layout

    private func buildLayout() {
        imageView.translatesAutoresizingMaskIntoConstraints = false
        imageView.contentMode = .scaleAspectFit
        imageView.backgroundColor = .black
        imageView.clipsToBounds = true
        view.addSubview(imageView)

        messageLabel.translatesAutoresizingMaskIntoConstraints = false
        messageLabel.textColor = Theme.secondaryText
        messageLabel.font = UIFont.systemFont(ofSize: 20)
        messageLabel.textAlignment = .center
        messageLabel.numberOfLines = 0
        view.addSubview(messageLabel)

        fpsLabel.translatesAutoresizingMaskIntoConstraints = false
        fpsLabel.textColor = Theme.text
        fpsLabel.backgroundColor = UIColor(white: 0, alpha: 0.55)
        fpsLabel.font = UIFont.monospacedDigitSystemFont(ofSize: 13, weight: .medium)
        fpsLabel.textAlignment = .center
        fpsLabel.isHidden = true
        view.addSubview(fpsLabel)

        monitorControl.tintColor = Theme.accent
        monitorControl.apportionsSegmentWidthsByContent = true
        monitorControl.setTitleTextAttributes([.font: UIFont.systemFont(ofSize: 15, weight: .medium)], for: .normal)
        monitorControl.addTarget(self, action: #selector(monitorChanged), for: .valueChanged)
        monitorControl.isHidden = true

        style(refreshButton, title: "Actualizar monitores", action: #selector(refreshTapped))
        style(startButton, title: "Iniciar", action: #selector(startTapped))
        style(pauseButton, title: "Pausar", action: #selector(pauseTapped))
        style(stopButton, title: "Detener", action: #selector(stopTapped))

        let spacer = UIView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        let bar = UIStackView(arrangedSubviews: [monitorControl, refreshButton, spacer, startButton, pauseButton, stopButton])
        bar.translatesAutoresizingMaskIntoConstraints = false
        bar.axis = .horizontal
        bar.alignment = .center
        bar.spacing = 18
        view.addSubview(bar)

        diagnosticsLabel.translatesAutoresizingMaskIntoConstraints = false
        diagnosticsLabel.textColor = Theme.secondaryText
        diagnosticsLabel.font = UIFont.systemFont(ofSize: 11, weight: .regular)
        diagnosticsLabel.textAlignment = .center
        view.addSubview(diagnosticsLabel)

        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            imageView.topAnchor.constraint(equalTo: guide.topAnchor),
            imageView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            imageView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            imageView.bottomAnchor.constraint(equalTo: bar.topAnchor, constant: -4),

            messageLabel.centerXAnchor.constraint(equalTo: imageView.centerXAnchor),
            messageLabel.centerYAnchor.constraint(equalTo: imageView.centerYAnchor),
            messageLabel.widthAnchor.constraint(lessThanOrEqualTo: imageView.widthAnchor, constant: -80),

            fpsLabel.topAnchor.constraint(equalTo: imageView.topAnchor, constant: 8),
            fpsLabel.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -8),
            fpsLabel.widthAnchor.constraint(greaterThanOrEqualToConstant: 64),
            fpsLabel.heightAnchor.constraint(equalToConstant: 22),

            bar.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            bar.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            bar.heightAnchor.constraint(equalToConstant: 40),
            bar.bottomAnchor.constraint(equalTo: diagnosticsLabel.topAnchor, constant: -2),

            diagnosticsLabel.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            diagnosticsLabel.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            diagnosticsLabel.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -4),
            diagnosticsLabel.heightAnchor.constraint(equalToConstant: 14)
        ])
    }

    private func style(_ button: UIButton, title: String, action: Selector) {
        button.setTitle(title, for: .normal)
        button.setTitleColor(Theme.accent, for: .normal)
        button.setTitleColor(Theme.secondaryText, for: .disabled)
        button.titleLabel?.font = UIFont.systemFont(ofSize: 18, weight: .semibold)
        button.addTarget(self, action: action, for: .touchUpInside)
        button.setContentHuggingPriority(.required, for: .horizontal)
    }

    // MARK: - Acciones

    /// El monitor elegido en el selector; sin lista todavía, el primero.
    var selectedMonitor: Int {
        let segment = monitorControl.selectedSegmentIndex
        guard segment >= 0, segment < monitors.count else { return monitors.first?.index ?? 0 }
        return monitors[segment].index
    }

    @objc func startTapped() {
        guard connected, mode != .running else { return }
        mode = .running
        meter.reset()
        if imageView.image == nil {
            messageLabel.text = "Iniciando…"
        }
        connection.startScreen(monitor: selectedMonitor)
        updateControls()
    }

    /// Deja de recibir pero conserva la última imagen.
    @objc func pauseTapped() {
        guard mode == .running else { return }
        sendStop()
        mode = .paused
        decoder.reset()
        updateControls()
    }

    @objc func stopTapped() {
        halt()
    }

    @objc func monitorChanged() {
        switch mode {
        case .running:
            // Cambio en caliente: el servidor baja del monitor anterior y sube al nuevo.
            decoder.reset()
            meter.reset()
            connection.startScreen(monitor: selectedMonitor)
        case .paused:
            // La imagen en pantalla es del otro monitor.
            halt()
        case .stopped:
            break
        }
    }

    @objc func refreshTapped() {
        guard connected, !refreshing else { return }
        refreshing = true
        connection.requestMonitors(refresh: true)
        updateControls()
    }

    private func sendStop() {
        guard connected else { return }
        pendingStopReplies += 1
        connection.stopScreen()
    }

    /// Detiene y limpia. Manda `stop` solo si el servidor todavía está mandando.
    private func halt(message: String = ScreenViewController.idleText) {
        if mode == .running {
            sendStop()
        }
        mode = .stopped
        decoder.reset()
        meter.reset()
        imageView.image = nil
        messageLabel.text = message
        updateControls()
    }

    private func show(_ image: UIImage) {
        // Una imagen que terminó de decodificarse después de pausar o detener.
        guard mode == .running else { return }
        imageView.image = image
        meter.tick(at: clock.now)
        if messageLabel.text != nil {
            messageLabel.text = nil
            updateControls()
        }
    }

    private func updateControls() {
        startButton.isEnabled = connected && mode != .running
        pauseButton.isEnabled = mode == .running
        stopButton.isEnabled = mode != .stopped
        refreshButton.isEnabled = connected && !refreshing
        refreshButton.setTitle(refreshing ? "Buscando…" : "Actualizar monitores", for: .normal)
        monitorControl.isHidden = monitors.count < 2
        messageLabel.isHidden = messageLabel.text == nil
        updateFpsLabel()
    }

    // MARK: - Diagnóstico y fps

    private func updateFpsLabel() {
        fpsLabel.isHidden = mode != .running
        fpsLabel.text = "\(Int(meter.value(at: clock.now).rounded())) fps"
    }

    private func refreshFps() {
        updateFpsLabel()
        fpsTimer?.cancel()
        fpsTimer = clock.schedule(after: ScreenViewController.fpsInterval) { [weak self] in
            self?.refreshFps()
        }
    }

    private func refreshDiagnostics() {
        diagnosticsLabel.text = "\(ScreenViewController.versionText()) · \(diagnostics())"
        diagnosticsTimer?.cancel()
        diagnosticsTimer = clock.schedule(after: IdleDiagnostics.refreshInterval) { [weak self] in
            self?.refreshDiagnostics()
        }
    }

    private static func versionText() -> String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "MiniDeck v\(version) (\(build))"
    }

    // MARK: - DeckScreenDelegate (hilo principal)

    func connection(_ connection: DeckConnection, screenDidChange state: ConnectionState) {
        let nowConnected: Bool
        if case .connected = state { nowConnected = true } else { nowConnected = false }
        guard nowConnected != connected else { return }
        connected = nowConnected
        pendingStopReplies = 0
        refreshing = false
        if connected {
            if visible {
                connection.requestMonitors(refresh: false)
            }
            updateControls()
        } else {
            // La conexión ya no existe: no hay a quién mandarle stop.
            let wasActive = mode != .stopped
            mode = .stopped
            halt(message: wasActive ? "Se perdió la conexión con el equipo" : ScreenViewController.idleText)
        }
    }

    func connection(_ connection: DeckConnection, didReceive monitors: [ScreenMonitor], error: String?) {
        refreshing = false
        if let error = error {
            if mode == .stopped {
                messageLabel.text = Messages.screenErrorText(error)
            }
            updateControls()
            return
        }
        let previous = selectedMonitor
        self.monitors = monitors
        monitorControl.removeAllSegments()
        for (position, monitor) in monitors.enumerated() {
            let size = monitor.width > 0 && monitor.height > 0 ? " \(monitor.width)×\(monitor.height)" : ""
            monitorControl.insertSegment(withTitle: monitor.name + size, at: position, animated: false)
        }
        if !monitors.isEmpty {
            monitorControl.selectedSegmentIndex = monitors.firstIndex(where: { $0.index == previous }) ?? 0
        }
        updateControls()
    }

    func connection(_ connection: DeckConnection, didReceive screen: ScreenState) {
        guard !screen.active else { return }
        // La respuesta a un stop propio no trae error.
        if screen.error == nil, pendingStopReplies > 0 {
            pendingStopReplies -= 1
            return
        }
        // El servidor cortó el espejo: ya no manda nada, no hace falta stop.
        guard mode == .running else { return }
        mode = .stopped
        halt(message: screen.error == nil ? ScreenViewController.idleText : Messages.screenErrorText(screen.error))
    }
}

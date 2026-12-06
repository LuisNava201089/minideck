import UIKit

/// Pestaña "Pantalla": espejo (solo ver) de un monitor del equipo.
///
/// Es solo una vista: el espejo, sus cuadros y su estado son de ScreenSession,
/// que vive en AppDelegate. Al aparecer se engancha y recibe el último cuadro;
/// al desaparecer (o si se destruye) se desengancha sin detener nada.
///
/// Vista normal: la imagen ocupa todo el espacio con su aspecto correcto y
/// abajo hay una barra con el selector de monitor, los botones y una línea
/// chica de diagnóstico.
///
/// Pantalla completa (entra sola al Iniciar): se ocultan la barra inferior,
/// la de estado y los controles; la imagen llega a los cuatro bordes. Un toque
/// con tres dedos muestra u oculta los controles, que se esconden solos a los
/// pocos segundos. Los toques de uno y dos dedos no se usan: quedan para el
/// control de mouse.
final class ScreenViewController: UIViewController, ScreenSessionObserver, UIGestureRecognizerDelegate {

    static let idleText = ScreenSession.idleText
    static let fpsInterval: TimeInterval = 0.5
    /// Cuánto quedan a la vista los controles en pantalla completa.
    static let controlsTimeout: TimeInterval = 4

    let session: ScreenSession
    private let diagnostics: () -> String
    private let clock: Clock

    private(set) var isFullScreen = false
    /// En pantalla completa, si la barra de controles está a la vista.
    private(set) var controlsVisible = true

    private var renderedMonitorsVersion = -1
    private var diagnosticsTimer: Cancellable?
    private var fpsTimer: Cancellable?
    private var hideControlsTimer: Cancellable?
    private var windowedConstraints: [NSLayoutConstraint] = []
    private var fullScreenConstraints: [NSLayoutConstraint] = []

    let imageView = UIImageView()
    let videoView = ScreenVideoView()
    let fpsLabel = UILabel()
    let noticeLabel = UILabel()
    let messageLabel = UILabel()
    let controlsView = UIView()
    let monitorControl = UISegmentedControl()
    let refreshButton = UIButton(type: .system)
    let fullScreenButton = UIButton(type: .system)
    let startButton = UIButton(type: .system)
    let pauseButton = UIButton(type: .system)
    let stopButton = UIButton(type: .system)
    let diagnosticsLabel = UILabel()
    private(set) var threeFingerTap: UITapGestureRecognizer?
    // ESQUELETO (sesión 4)
    private(set) var singleTap: UITapGestureRecognizer?

    @objc func singleTapped() {}

    func shouldHandleSingleTap(touchIn view: UIView) -> Bool {
        return false
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRequireFailureOf otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        return false
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        return false
    }
    /// Enganchada a la sesión: su página está (al menos en parte) a la vista.
    private(set) var isAttached = false

    /// El contenedor que tiene la barra inferior (el primero hacia arriba).
    private var bottomBarHost: BottomBarHosting? {
        var current = parent
        while let candidate = current {
            if let host = candidate as? BottomBarHosting { return host }
            current = candidate.parent
        }
        return nil
    }

    init(session: ScreenSession,
         diagnostics: @escaping () -> String,
         clock: Clock = DispatchClock(queue: .main)) {
        self.session = session
        self.diagnostics = diagnostics
        self.clock = clock
        super.init(nibName: nil, bundle: nil)
        // La vista llega hasta abajo también con la barra inferior:
        // así, al ocultarla, la imagen puede ocupar ese lugar.
        extendedLayoutIncludesOpaqueBars = true
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    deinit {
        diagnosticsTimer?.cancel()
        fpsTimer?.cancel()
        hideControlsTimer?.cancel()
    }

    /// Estado del espejo (de la sesión).
    var mode: ScreenSession.Mode {
        return session.mode
    }

    override var prefersStatusBarHidden: Bool {
        return isFullScreen
    }

    // MARK: - Ciclo de vida

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background
        buildLayout()
        messageLabel.text = session.message
        updateControls()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        refreshDiagnostics()
        refreshFps()
        bottomBarHost?.setBottomBarHidden(isFullScreen)
        session.attach(self)
        isAttached = true
        if isFullScreen, controlsVisible {
            revealControls(autoHide: mode == .running)
        }
    }

    /// Salir de la vista no detiene nada: solo deja de dibujar.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        session.detach(self)
        isAttached = false
        diagnosticsTimer?.cancel()
        diagnosticsTimer = nil
        fpsTimer?.cancel()
        fpsTimer = nil
        hideControlsTimer?.cancel()
        hideControlsTimer = nil
        // La barra inferior vuelve en las otras vistas; al volver se oculta otra vez.
        bottomBarHost?.setBottomBarHidden(false)
    }

    // MARK: - Layout

    private func buildLayout() {
        imageView.translatesAutoresizingMaskIntoConstraints = false
        imageView.contentMode = .scaleAspectFit
        imageView.backgroundColor = .black
        imageView.clipsToBounds = true
        view.addSubview(imageView)

        // El vídeo H.264 va encima del JPEG, en el mismo lugar.
        videoView.translatesAutoresizingMaskIntoConstraints = false
        videoView.isHidden = true
        view.addSubview(videoView)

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

        noticeLabel.translatesAutoresizingMaskIntoConstraints = false
        noticeLabel.textColor = Theme.warning
        noticeLabel.backgroundColor = UIColor(white: 0, alpha: 0.7)
        noticeLabel.font = UIFont.systemFont(ofSize: 14, weight: .medium)
        noticeLabel.textAlignment = .center
        noticeLabel.numberOfLines = 2
        noticeLabel.isHidden = true
        view.addSubview(noticeLabel)

        monitorControl.tintColor = Theme.accent
        monitorControl.apportionsSegmentWidthsByContent = true
        monitorControl.setTitleTextAttributes([.font: UIFont.systemFont(ofSize: 15, weight: .medium)], for: .normal)
        monitorControl.addTarget(self, action: #selector(monitorChanged), for: .valueChanged)
        monitorControl.isHidden = true

        style(refreshButton, title: "Actualizar monitores", action: #selector(refreshTapped))
        style(fullScreenButton, title: "Pantalla completa", action: #selector(fullScreenTapped))
        style(startButton, title: "Iniciar", action: #selector(startTapped))
        style(pauseButton, title: "Pausar", action: #selector(pauseTapped))
        style(stopButton, title: "Detener", action: #selector(stopTapped))

        // Barra y diagnóstico van juntos: en pantalla completa se muestran y ocultan a la vez.
        controlsView.translatesAutoresizingMaskIntoConstraints = false
        controlsView.backgroundColor = Theme.background
        view.addSubview(controlsView)

        let spacer = UIView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        let bar = UIStackView(arrangedSubviews: [monitorControl, refreshButton, spacer,
                                                 fullScreenButton, startButton, pauseButton, stopButton])
        bar.translatesAutoresizingMaskIntoConstraints = false
        bar.axis = .horizontal
        bar.alignment = .center
        bar.spacing = 18
        controlsView.addSubview(bar)

        diagnosticsLabel.translatesAutoresizingMaskIntoConstraints = false
        diagnosticsLabel.textColor = Theme.secondaryText
        diagnosticsLabel.font = UIFont.systemFont(ofSize: 11, weight: .regular)
        diagnosticsLabel.textAlignment = .center
        controlsView.addSubview(diagnosticsLabel)

        // Tres dedos: uno y dos quedan libres para el control de mouse.
        let tap = UITapGestureRecognizer(target: self, action: #selector(threeFingerTapped))
        tap.numberOfTouchesRequired = 3
        tap.numberOfTapsRequired = 1
        view.addGestureRecognizer(tap)
        threeFingerTap = tap

        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            imageView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            imageView.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            videoView.topAnchor.constraint(equalTo: imageView.topAnchor),
            videoView.bottomAnchor.constraint(equalTo: imageView.bottomAnchor),
            videoView.leadingAnchor.constraint(equalTo: imageView.leadingAnchor),
            videoView.trailingAnchor.constraint(equalTo: imageView.trailingAnchor),

            messageLabel.centerXAnchor.constraint(equalTo: imageView.centerXAnchor),
            messageLabel.centerYAnchor.constraint(equalTo: imageView.centerYAnchor),
            messageLabel.widthAnchor.constraint(lessThanOrEqualTo: imageView.widthAnchor, constant: -80),

            fpsLabel.topAnchor.constraint(equalTo: imageView.topAnchor, constant: 8),
            fpsLabel.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -8),
            fpsLabel.widthAnchor.constraint(greaterThanOrEqualToConstant: 64),
            fpsLabel.heightAnchor.constraint(equalToConstant: 22),

            noticeLabel.topAnchor.constraint(equalTo: imageView.topAnchor, constant: 8),
            noticeLabel.centerXAnchor.constraint(equalTo: imageView.centerXAnchor),
            noticeLabel.widthAnchor.constraint(lessThanOrEqualTo: imageView.widthAnchor, constant: -360),

            controlsView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            controlsView.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            bar.topAnchor.constraint(equalTo: controlsView.topAnchor, constant: 4),
            bar.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            bar.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            bar.heightAnchor.constraint(equalToConstant: 40),
            bar.bottomAnchor.constraint(equalTo: diagnosticsLabel.topAnchor, constant: -2),

            diagnosticsLabel.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            diagnosticsLabel.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            diagnosticsLabel.bottomAnchor.constraint(equalTo: controlsView.bottomAnchor, constant: -4),
            diagnosticsLabel.heightAnchor.constraint(equalToConstant: 14)
        ])

        // Vista normal: la imagen termina donde empiezan los controles, y estos
        // quedan sobre la barra inferior.
        windowedConstraints = [
            imageView.topAnchor.constraint(equalTo: guide.topAnchor),
            imageView.bottomAnchor.constraint(equalTo: controlsView.topAnchor),
            controlsView.bottomAnchor.constraint(equalTo: guide.bottomAnchor)
        ]
        // Pantalla completa: la imagen llega a los cuatro bordes y los controles
        // (cuando se muestran) van encima, abajo.
        fullScreenConstraints = [
            imageView.topAnchor.constraint(equalTo: view.topAnchor),
            imageView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            controlsView.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ]
        NSLayoutConstraint.activate(windowedConstraints)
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

    /// El monitor elegido (de la sesión).
    var selectedMonitor: Int {
        return session.selectedMonitor
    }

    @objc func startTapped() {
        if mode != .running, monitorControl.selectedSegmentIndex >= 0 {
            session.selectMonitor(position: monitorControl.selectedSegmentIndex)
        }
        guard session.start() else { return }
        setFullScreen(true)
        // Al reanudar desde pausa ya estaba en pantalla completa: la cuenta para ocultar empieza de nuevo.
        revealControls()
    }

    /// Deja de recibir pero conserva la última imagen.
    @objc func pauseTapped() {
        guard session.pause() else { return }
        // En pausa los controles quedan a la vista: si no, solo se vería una imagen quieta.
        if isFullScreen { revealControls(autoHide: false) }
        updateControls()
    }

    @objc func stopTapped() {
        session.stop()
    }

    @objc func monitorChanged() {
        session.selectMonitor(position: monitorControl.selectedSegmentIndex)
    }

    @objc func refreshTapped() {
        guard session.refreshMonitors() else { return }
        if isFullScreen { revealControls(autoHide: mode == .running) }
        updateControls()
    }

    /// Entra o sale de pantalla completa sin detener el espejo.
    @objc func fullScreenTapped() {
        guard mode != .stopped else { return }
        setFullScreen(!isFullScreen)
        updateControls()
    }

    /// Tres dedos: muestra u oculta los controles en pantalla completa.
    @objc func threeFingerTapped() {
        guard isFullScreen else { return }
        if controlsVisible {
            hideControls()
        } else {
            revealControls(autoHide: mode == .running)
        }
    }

    // MARK: - Pantalla completa

    private func setFullScreen(_ on: Bool) {
        guard on != isFullScreen else { return }
        isFullScreen = on
        // Primero se sueltan las de un modo y después se activan las del otro:
        // juntas se contradicen.
        NSLayoutConstraint.deactivate(on ? windowedConstraints : fullScreenConstraints)
        NSLayoutConstraint.activate(on ? fullScreenConstraints : windowedConstraints)
        controlsView.backgroundColor = on ? UIColor(white: 0, alpha: 0.78) : Theme.background
        bottomBarHost?.setBottomBarHidden(on)
        setNeedsStatusBarAppearanceUpdate()
        if on {
            revealControls(autoHide: mode == .running)
        } else {
            hideControlsTimer?.cancel()
            hideControlsTimer = nil
            controlsVisible = true
        }
        view.setNeedsLayout()
    }

    /// Muestra los controles en pantalla completa; con `autoHide` se esconden solos.
    private func revealControls(autoHide: Bool = true) {
        controlsVisible = true
        hideControlsTimer?.cancel()
        hideControlsTimer = nil
        if autoHide {
            hideControlsTimer = clock.schedule(after: ScreenViewController.controlsTimeout) { [weak self] in
                self?.hideControls()
            }
        }
        updateControls()
    }

    private func hideControls() {
        hideControlsTimer?.cancel()
        hideControlsTimer = nil
        guard isFullScreen else { return }
        controlsVisible = false
        updateControls()
    }

    // MARK: - ScreenSessionObserver

    func screenSessionDidChange(_ session: ScreenSession) {
        guard isViewLoaded else { return }
        if session.monitorsVersion != renderedMonitorsVersion {
            renderedMonitorsVersion = session.monitorsVersion
            monitorControl.removeAllSegments()
            for (position, monitor) in session.monitors.enumerated() {
                let size = monitor.width > 0 && monitor.height > 0 ? " \(monitor.width)×\(monitor.height)" : ""
                monitorControl.insertSegment(withTitle: monitor.name + size, at: position, animated: false)
            }
        }
        if !session.monitors.isEmpty, monitorControl.selectedSegmentIndex != session.selectedPosition {
            monitorControl.selectedSegmentIndex = session.selectedPosition
        }
        messageLabel.text = session.message
        // Suspendido (segundo plano) no hay vídeo: se sale de pantalla completa.
        if mode == .suspended { setFullScreen(false) }
        updateControls()
    }

    func screenSession(_ session: ScreenSession, show frame: ScreenFrame) {
        guard isViewLoaded else { return }
        switch frame {
        case .jpeg(let image):
            imageView.image = image
            videoView.isHidden = true
        case .video(let video):
            videoView.show(video.image)
            videoView.isHidden = false
        }
    }

    /// El espejo se detuvo: se limpia y se vuelve a la vista normal.
    func screenSessionDidHalt(_ session: ScreenSession) {
        guard isViewLoaded else { return }
        imageView.image = nil
        videoView.clear()
        videoView.isHidden = true
        setFullScreen(false)
    }

    func screenSessionWantsControls(_ session: ScreenSession) {
        if isFullScreen { revealControls() }
    }

    private func updateControls() {
        let connected = session.connected
        startButton.isEnabled = connected && (mode == .stopped || mode == .paused)
        pauseButton.isEnabled = mode == .running
        stopButton.isEnabled = mode != .stopped
        refreshButton.isEnabled = connected && !session.refreshing
        refreshButton.setTitle(session.refreshing ? "Buscando…" : "Actualizar monitores", for: .normal)
        fullScreenButton.isEnabled = mode != .stopped
        fullScreenButton.setTitle(isFullScreen ? "Salir de pantalla completa" : "Pantalla completa", for: .normal)
        monitorControl.isHidden = session.monitors.count < 2
        messageLabel.isHidden = messageLabel.text == nil
        let overlaysVisible = !isFullScreen || controlsVisible
        controlsView.isHidden = !overlaysVisible
        noticeLabel.text = session.notice.map { "  \($0)  " }
        noticeLabel.isHidden = session.notice == nil || mode == .stopped || !overlaysVisible
        updateFpsLabel()
    }

    // MARK: - Diagnóstico e indicador

    /// Texto del indicador: formato, tamaño, fps reales y latencia aproximada.
    func indicatorText() -> String {
        return session.indicatorText()
    }

    private func updateFpsLabel() {
        fpsLabel.isHidden = mode != .running || (isFullScreen && !controlsVisible)
        fpsLabel.text = indicatorText()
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
}

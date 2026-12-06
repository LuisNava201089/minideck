import UIKit

/// Pestaña "Pantalla": espejo (solo ver) de un monitor del equipo.
///
/// Es solo una vista: el espejo, sus cuadros y su estado son de ScreenSession,
/// que vive en AppDelegate. Al aparecer se engancha y recibe el último cuadro;
/// al desaparecer (o si se destruye) se desengancha sin detener nada.
///
/// Vista normal: la imagen ocupa toda la página con su aspecto correcto; los
/// controles (selector de monitor, botones y una línea chica de diagnóstico)
/// flotan en una cápsula abajo, encima de la imagen. Los datos técnicos van en
/// una píldora arriba a la derecha.
///
/// Pantalla completa (entra sola al Iniciar): se ocultan la barra inferior y la
/// de estado; la imagen llega a los cuatro bordes. Un toque (un dedo) o un toque
/// con tres dedos muestra u oculta la cápsula, que se esconde sola a los 3 s.
final class ScreenViewController: UIViewController, ScreenSessionObserver, UIGestureRecognizerDelegate {

    static let idleText = ScreenSession.idleText
    static let fpsInterval: TimeInterval = 0.5
    /// Cuánto quedan a la vista los controles en pantalla completa.
    static let controlsTimeout: TimeInterval = 3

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
    /// Píldora técnica: formato, tamaño, fps y retraso.
    let fpsLabel: UILabel = PillLabel()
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
    /// Un dedo, un toque: muestra u oculta la cápsula en pantalla completa.
    private(set) var singleTap: UITapGestureRecognizer?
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

        // El video H.264 va encima del JPEG, en el mismo lugar.
        videoView.translatesAutoresizingMaskIntoConstraints = false
        videoView.isHidden = true
        view.addSubview(videoView)

        messageLabel.translatesAutoresizingMaskIntoConstraints = false
        messageLabel.textColor = Theme.secondaryText
        messageLabel.font = Theme.font(Theme.FontSize.body)
        messageLabel.textAlignment = .center
        messageLabel.numberOfLines = 0
        view.addSubview(messageLabel)

        fpsLabel.translatesAutoresizingMaskIntoConstraints = false
        fpsLabel.textColor = Theme.text
        fpsLabel.backgroundColor = Theme.surface.withAlphaComponent(0.85)
        fpsLabel.font = UIFont.monospacedDigitSystemFont(ofSize: Theme.FontSize.caption, weight: .medium)
        fpsLabel.textAlignment = .center
        fpsLabel.isHidden = true
        view.addSubview(fpsLabel)

        noticeLabel.translatesAutoresizingMaskIntoConstraints = false
        noticeLabel.textColor = Theme.warning
        noticeLabel.backgroundColor = UIColor(white: 0, alpha: 0.7)
        noticeLabel.font = Theme.font(Theme.FontSize.caption, weight: .medium)
        noticeLabel.layer.cornerRadius = 8
        noticeLabel.clipsToBounds = true
        noticeLabel.textAlignment = .center
        noticeLabel.numberOfLines = 2
        noticeLabel.isHidden = true
        view.addSubview(noticeLabel)

        monitorControl.tintColor = Theme.accent
        monitorControl.apportionsSegmentWidthsByContent = true
        monitorControl.setTitleTextAttributes([.font: Theme.font(Theme.FontSize.callout, weight: .medium)], for: .normal)
        monitorControl.addTarget(self, action: #selector(monitorChanged), for: .valueChanged)
        monitorControl.isHidden = true

        style(refreshButton, title: "Actualizar monitores", action: #selector(refreshTapped))
        style(fullScreenButton, title: "Pantalla completa", action: #selector(fullScreenTapped))
        style(startButton, title: "Iniciar", action: #selector(startTapped))
        style(pauseButton, title: "Pausar", action: #selector(pauseTapped))
        style(stopButton, title: "Detener", action: #selector(stopTapped))

        // La cápsula flota sobre la imagen; botones y diagnóstico se muestran y
        // ocultan juntos.
        controlsView.translatesAutoresizingMaskIntoConstraints = false
        controlsView.backgroundColor = Theme.surface.withAlphaComponent(0.92)
        controlsView.layer.borderWidth = 1
        controlsView.layer.borderColor = Theme.border.cgColor
        controlsView.clipsToBounds = true
        view.addSubview(controlsView)

        let bar = UIStackView(arrangedSubviews: [monitorControl, refreshButton,
                                                 fullScreenButton, startButton, pauseButton, stopButton])
        bar.translatesAutoresizingMaskIntoConstraints = false
        bar.axis = .horizontal
        bar.alignment = .center
        bar.spacing = 18
        controlsView.addSubview(bar)

        diagnosticsLabel.translatesAutoresizingMaskIntoConstraints = false
        diagnosticsLabel.textColor = Theme.auxText
        diagnosticsLabel.font = UIFont.systemFont(ofSize: 11, weight: .regular)
        diagnosticsLabel.textAlignment = .center
        // El ancho de la cápsula lo dan los botones; la línea se acorta si no cabe.
        diagnosticsLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        diagnosticsLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
        controlsView.addSubview(diagnosticsLabel)

        // Tres dedos: muestra u oculta la cápsula (se conserva tal cual).
        let tap = UITapGestureRecognizer(target: self, action: #selector(threeFingerTapped))
        tap.numberOfTouchesRequired = 3
        tap.numberOfTapsRequired = 1
        view.addGestureRecognizer(tap)
        threeFingerTap = tap

        // Un dedo: lo mismo. Espera a que falle el de tres dedos, nunca frena al
        // paginado del contenedor y no recibe los toques de la cápsula.
        let single = UITapGestureRecognizer(target: self, action: #selector(singleTapped))
        single.numberOfTouchesRequired = 1
        single.numberOfTapsRequired = 1
        single.cancelsTouchesInView = false
        single.delaysTouchesBegan = false
        single.delegate = self
        single.require(toFail: tap)
        view.addGestureRecognizer(single)
        singleTap = single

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

            fpsLabel.topAnchor.constraint(equalTo: imageView.topAnchor, constant: 12),
            fpsLabel.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -12),
            fpsLabel.heightAnchor.constraint(equalToConstant: 26),

            noticeLabel.topAnchor.constraint(equalTo: imageView.topAnchor, constant: 12),
            noticeLabel.centerXAnchor.constraint(equalTo: imageView.centerXAnchor),
            noticeLabel.widthAnchor.constraint(lessThanOrEqualTo: imageView.widthAnchor, constant: -360),

            // La cápsula: centrada, tan ancha como sus botones, nunca más que la vista.
            controlsView.centerXAnchor.constraint(equalTo: guide.centerXAnchor),
            controlsView.widthAnchor.constraint(lessThanOrEqualTo: guide.widthAnchor, constant: -32),

            bar.topAnchor.constraint(equalTo: controlsView.topAnchor, constant: 8),
            bar.leadingAnchor.constraint(equalTo: controlsView.leadingAnchor, constant: 28),
            bar.trailingAnchor.constraint(equalTo: controlsView.trailingAnchor, constant: -28),
            bar.heightAnchor.constraint(equalToConstant: Theme.minTouch),
            bar.bottomAnchor.constraint(equalTo: diagnosticsLabel.topAnchor, constant: -2),

            diagnosticsLabel.leadingAnchor.constraint(equalTo: controlsView.leadingAnchor, constant: 28),
            diagnosticsLabel.trailingAnchor.constraint(equalTo: controlsView.trailingAnchor, constant: -28),
            diagnosticsLabel.bottomAnchor.constraint(equalTo: controlsView.bottomAnchor, constant: -10),
            diagnosticsLabel.heightAnchor.constraint(equalToConstant: 14)
        ])

        // Vista normal: la imagen ocupa la página y la cápsula flota encima,
        // sobre la barra inferior.
        windowedConstraints = [
            imageView.topAnchor.constraint(equalTo: guide.topAnchor),
            imageView.bottomAnchor.constraint(equalTo: guide.bottomAnchor),
            controlsView.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -16)
        ]
        // Pantalla completa: la imagen llega a los cuatro bordes y la cápsula
        // (cuando se muestra) va encima, abajo.
        fullScreenConstraints = [
            imageView.topAnchor.constraint(equalTo: view.topAnchor),
            imageView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            controlsView.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -24)
        ]
        NSLayoutConstraint.activate(windowedConstraints)
    }

    private func style(_ button: UIButton, title: String, action: Selector) {
        button.setTitle(title, for: .normal)
        button.setTitleColor(Theme.accent, for: .normal)
        button.setTitleColor(Theme.secondaryText, for: .disabled)
        button.titleLabel?.font = Theme.font(Theme.FontSize.body, weight: .semibold)
        button.addTarget(self, action: action, for: .touchUpInside)
        button.setContentHuggingPriority(.required, for: .horizontal)
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: Theme.minTouch).isActive = true
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        controlsView.layer.cornerRadius = controlsView.bounds.height / 2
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
        toggleControls()
    }

    /// Un dedo: igual que tres dedos.
    @objc func singleTapped() {
        toggleControls()
    }

    private func toggleControls() {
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
        // Suspendido (segundo plano) no hay video: se sale de pantalla completa.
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
        diagnosticsLabel.text = diagnostics()
        diagnosticsTimer?.cancel()
        diagnosticsTimer = clock.schedule(after: IdleDiagnostics.refreshInterval) { [weak self] in
            self?.refreshDiagnostics()
        }
    }

    // MARK: - Toque único (UIGestureRecognizerDelegate)

    /// Un toque sobre la cápsula es de sus botones, no del gesto.
    func shouldHandleSingleTap(touchIn touched: UIView) -> Bool {
        if touched is UIControl { return false }
        return !touched.isDescendant(of: controlsView)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard gestureRecognizer === singleTap, let touched = touch.view else { return true }
        return shouldHandleSingleTap(touchIn: touched)
    }

    /// El toque simple espera a que falle el de tres dedos.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRequireFailureOf otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        return gestureRecognizer === singleTap && otherGestureRecognizer === threeFingerTap
    }

    /// Nunca frena al paginado: si el dedo se mueve, el toque falla y el deslizar sigue.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        return gestureRecognizer === singleTap && otherGestureRecognizer is UIPanGestureRecognizer
    }
}

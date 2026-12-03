import UIKit

/// Pestaña "Pantalla": espejo (solo ver) de un monitor del equipo.
///
/// Vista normal: la imagen ocupa todo el espacio con su aspecto correcto y
/// abajo hay una barra con el selector de monitor, los botones y una línea
/// chica de diagnóstico.
///
/// Pantalla completa (entra sola al Iniciar): se ocultan la barra de pestañas,
/// la de estado y los controles; la imagen llega a los cuatro bordes. Un toque
/// con tres dedos muestra u oculta los controles, que se esconden solos a los
/// pocos segundos. Los toques de uno y dos dedos no se usan: quedan para el
/// control de mouse.
///
/// El vídeo se pide en H.264; si el iPad no puede decodificarlo se baja de
/// tamaño y, por último, a JPEG (ver ScreenVideoLadder). Al salir de la
/// pestaña o ir a background el espejo se detiene.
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
    /// Cuánto quedan a la vista los controles en pantalla completa.
    static let controlsTimeout: TimeInterval = 4
    /// Latencias fuera de este rango son un reloj mal estimado, no un dato.
    static let maxLatencyMs: Double = 5000

    private let connection: DeckConnection
    private let decoder: ScreenDecoder
    private let pipeline: ScreenVideoPipeline
    private let diagnostics: () -> String
    private let clock: Clock

    private(set) var mode: Mode = .stopped
    private(set) var monitors: [ScreenMonitor] = []
    private(set) var isFullScreen = false
    /// En pantalla completa, si la barra de controles está a la vista.
    private(set) var controlsVisible = true
    /// Qué se le pide al servidor; baja cuando el decodificador falla.
    private(set) var ladder = ScreenVideoLadder()
    /// Aviso de respaldo (se bajó de tamaño o a JPEG, y por qué).
    private(set) var notice: String?
    /// Formato y tamaño de lo que se está mostrando; nil hasta el primer cuadro.
    private(set) var shownCodec: ScreenCodec?
    private(set) var shownSize: (width: Int, height: Int)?
    /// Latencia estimada del vídeo, suavizada; nil si todavía no se puede estimar.
    private(set) var latencyMs: Double?

    private var connected = false
    private var refreshing = false
    private var visible = false
    /// Respuestas `active:false` que se esperan por stops propios: no son un corte del servidor.
    private var pendingStopReplies = 0
    private var meter = FpsMeter()
    /// Reloj del servidor menos el local, en ms.
    private var clockOffsetMs: Double?
    private var diagnosticsTimer: Cancellable?
    private var fpsTimer: Cancellable?
    private var hideControlsTimer: Cancellable?
    private var observers: [NSObjectProtocol] = []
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

    init(connection: DeckConnection,
         diagnostics: @escaping () -> String,
         clock: Clock = DispatchClock(queue: .main),
         decoder: ScreenDecoder = ScreenDecoder(),
         pipeline: ScreenVideoPipeline = ScreenVideoPipeline()) {
        self.connection = connection
        self.diagnostics = diagnostics
        self.clock = clock
        self.decoder = decoder
        self.pipeline = pipeline
        super.init(nibName: nil, bundle: nil)
        // La vista llega hasta abajo también con la barra de pestañas opaca:
        // así, al ocultarla, la imagen puede ocupar ese lugar.
        extendedLayoutIncludesOpaqueBars = true
        connection.screenDelegate = self
        decoder.onImage = { [weak self] image in self?.show(image) }
        pipeline.onFrame = { [weak self] frame in self?.show(frame) }
        pipeline.onFailure = { [weak self] failure in self?.videoFailed(failure) }
        // Corren en la cola de la conexión: ahí solo se deja el dato en manos del decodificador.
        connection.setScreenFrameHandler { [weak decoder] jpeg in decoder?.submit(jpeg) }
        connection.setScreenVideoHandler { [weak pipeline] payload in pipeline?.submit(payload) }
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    override var prefersStatusBarHidden: Bool {
        return isFullScreen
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
        // quedan sobre la barra de pestañas.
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
        if shownCodec == nil {
            messageLabel.text = "Iniciando…"
        }
        requestStart()
        setFullScreen(true)
        // Al reanudar desde pausa ya estaba en pantalla completa: la cuenta para ocultar empieza de nuevo.
        revealControls()
    }

    /// Deja de recibir pero conserva la última imagen.
    @objc func pauseTapped() {
        guard mode == .running else { return }
        sendStop()
        mode = .paused
        decoder.reset()
        pipeline.reset()
        // En pausa los controles quedan a la vista: si no, solo se vería una imagen quieta.
        if isFullScreen { revealControls(autoHide: false) }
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
            pipeline.reset()
            meter.reset()
            latencyMs = nil
            requestStart()
            if isFullScreen { revealControls() }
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

    /// Pide el espejo con el formato que toca según la escalera de respaldo.
    private func requestStart() {
        switch ladder.current {
        case .h264(let width, let height):
            connection.startScreen(monitor: selectedMonitor, video: ScreenVideoRequest(width: width, height: height))
        case .jpeg:
            connection.startScreen(monitor: selectedMonitor)
        }
    }

    private func sendStop() {
        guard connected else { return }
        pendingStopReplies += 1
        connection.stopScreen()
    }

    /// Detiene y limpia, y vuelve a la vista normal. Manda `stop` solo si el servidor todavía está mandando.
    private func halt(message: String = ScreenViewController.idleText) {
        if mode == .running {
            sendStop()
        }
        mode = .stopped
        decoder.reset()
        pipeline.reset()
        meter.reset()
        imageView.image = nil
        videoView.clear()
        videoView.isHidden = true
        shownCodec = nil
        shownSize = nil
        latencyMs = nil
        notice = nil
        messageLabel.text = message
        setFullScreen(false)
        updateControls()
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
        tabBarController?.tabBar.isHidden = on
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

    // MARK: - Cuadros

    /// Un JPEG decodificado.
    private func show(_ image: UIImage) {
        // Una imagen que terminó de decodificarse después de pausar o detener.
        guard mode == .running else { return }
        imageView.image = image
        videoView.isHidden = true
        shownCodec = .jpeg
        shownSize = (Int(image.size.width * image.scale), Int(image.size.height * image.scale))
        latencyMs = nil
        frameShown()
    }

    /// Un cuadro de vídeo decodificado.
    private func show(_ frame: ScreenVideoFrame) {
        guard mode == .running else { return }
        videoView.show(frame.image)
        videoView.isHidden = false
        shownCodec = .h264
        shownSize = (frame.width, frame.height)
        ladder.frameDecoded()
        updateLatency(serverTime: frame.serverTime)
        frameShown()
    }

    private func frameShown() {
        meter.tick(at: clock.now)
        if messageLabel.text != nil {
            messageLabel.text = nil
            updateControls()
        }
    }

    /// Latencia aproximada: desde que el servidor tuvo el cuadro codificado
    /// hasta que se muestra aquí. No incluye la captura ni la codificación.
    private func updateLatency(serverTime: UInt32) {
        guard let offset = clockOffsetMs else { return }
        let sample = clock.now * 1000 + offset - Double(serverTime)
        guard sample >= 0, sample <= ScreenViewController.maxLatencyMs else { return }
        if let previous = latencyMs {
            latencyMs = previous * 0.9 + sample * 0.1
        } else {
            latencyMs = sample
        }
    }

    /// El decodificador de vídeo falló: resync y, si repite, un escalón menos.
    private func videoFailed(_ failure: ScreenVideoFailure) {
        guard mode == .running else { return }
        switch ladder.failed() {
        case .resync:
            connection.resyncScreen()
        case .restart(let step):
            pipeline.reset()
            latencyMs = nil
            switch step {
            case .h264(let width, let height):
                notice = "El iPad no pudo con el vídeo (\(failure.text)): se bajó a \(width)×\(height)"
            case .jpeg:
                notice = "El iPad no pudo decodificar H.264 (\(failure.text)): se usa JPEG"
            }
            requestStart()
            // El aviso tiene que verse aunque los controles estén ocultos.
            if isFullScreen { revealControls() }
            updateControls()
        }
    }

    private func updateControls() {
        startButton.isEnabled = connected && mode != .running
        pauseButton.isEnabled = mode == .running
        stopButton.isEnabled = mode != .stopped
        refreshButton.isEnabled = connected && !refreshing
        refreshButton.setTitle(refreshing ? "Buscando…" : "Actualizar monitores", for: .normal)
        fullScreenButton.isEnabled = mode != .stopped
        fullScreenButton.setTitle(isFullScreen ? "Salir de pantalla completa" : "Pantalla completa", for: .normal)
        monitorControl.isHidden = monitors.count < 2
        messageLabel.isHidden = messageLabel.text == nil
        let overlaysVisible = !isFullScreen || controlsVisible
        controlsView.isHidden = !overlaysVisible
        noticeLabel.text = notice.map { "  \($0)  " }
        noticeLabel.isHidden = notice == nil || mode == .stopped || !overlaysVisible
        updateFpsLabel()
    }

    // MARK: - Diagnóstico e indicador

    /// Texto del indicador: formato, tamaño, fps reales y latencia aproximada.
    func indicatorText() -> String {
        var parts: [String] = []
        if let codec = shownCodec {
            var format = codec == .h264 ? "H.264" : "JPEG"
            if let size = shownSize { format += " \(size.width)×\(size.height)" }
            parts.append(format)
        }
        parts.append("\(Int(meter.value(at: clock.now).rounded())) fps")
        if shownCodec == .h264, let latency = latencyMs {
            parts.append("~\(Int(latency.rounded())) ms")
        }
        return "  " + parts.joined(separator: " · ") + "  "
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

    // MARK: - DeckScreenDelegate (hilo principal)

    func connection(_ connection: DeckConnection, screenDidChange state: ConnectionState) {
        let nowConnected: Bool
        if case .connected = state { nowConnected = true } else { nowConnected = false }
        guard nowConnected != connected else { return }
        connected = nowConnected
        pendingStopReplies = 0
        refreshing = false
        clockOffsetMs = nil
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
        if screen.active {
            // Se pidió H.264 y el equipo manda JPEG: se dice por qué.
            if mode == .running, let fallback = screen.fallback {
                pipeline.reset()
                notice = Messages.screenFallbackText(fallback)
                if isFullScreen { revealControls() }
                updateControls()
            }
            return
        }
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

    func connection(_ connection: DeckConnection, didEstimateServerClockOffset offsetMs: Double) {
        clockOffsetMs = offsetMs
    }
}

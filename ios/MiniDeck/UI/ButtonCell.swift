import UIKit

enum HexColor {
    /// "#RRGGBB" → UIColor. Cualquier otra cosa → nil.
    static func parse(_ text: String) -> UIColor? {
        guard text.count == 7, text.hasPrefix("#") else { return nil }
        guard let value = UInt32(text.dropFirst(), radix: 16) else { return nil }
        return UIColor(red: CGFloat((value >> 16) & 0xFF) / 255,
                       green: CGFloat((value >> 8) & 0xFF) / 255,
                       blue: CGFloat(value & 0xFF) / 255,
                       alpha: 1)
    }

    /// Texto negro sobre fondos claros, blanco sobre oscuros.
    static func textColor(on color: UIColor) -> UIColor {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard color.getRed(&r, green: &g, blue: &b, alpha: &a) else { return .white }
        let luminance = 0.299 * r + 0.587 * g + 0.114 * b
        return luminance > 0.6 ? .black : .white
    }
}

/// Botón de la Botonera, estilo B (plan, sección 1): fondo = su color al 22 %
/// sobre el fondo, borde al 38 %, ícono de 52 pt en el color pleno arriba a la
/// izquierda, etiqueta blanca abajo (máximo 2 líneas) e insignia arriba a la derecha.
///
/// Estados: normal, presionado (se aclara), en curso (texto + barra), listo
/// (check ~1 s), error (motivo corto), sin conexión (apagado), carpeta, al aire
/// o marcado (OBS), muteado y OBS apagado (apagado + insignia).
final class ButtonCell: UICollectionViewCell {
    static let reuseID = "ButtonCell"
    static let obsDownBadge = "OBS apagado"
    /// Opacidad de un botón que no se puede usar ahora (sin conexión, OBS apagado).
    static let disabledAlpha: CGFloat = 0.4
    /// Cuánto queda a la vista el motivo de un error.
    static let errorReasonSeconds: TimeInterval = 2.5
    private static let inset: CGFloat = 14

    let titleLabel = UILabel()
    /// El ícono: solo trazo, en el color del botón (CAShapeLayer).
    let iconLayer = CAShapeLayer()
    /// Se aclara mientras el dedo está encima.
    let pressOverlay = UIView()
    /// Avance de la multi en curso (0…1); nil sin barra.
    private(set) var progressFraction: CGFloat?

    private let detailLabel = PillLabel()
    /// Oscurecido de "enviando" y destello de resultado.
    private let overlay = UIView()
    private let checkLabel = UILabel()
    private let progressTrack = UIView()
    private let progressFill = UIView()
    /// Lo que dice la insignia sin una multi en curso.
    private var idleDetail: String?
    private var button: DeckButton?
    private var look = ObsLook.plain
    private var online = true
    private var obsDown = false
    /// Hay un avance de multi en pantalla: el estado de OBS no pisa ese texto.
    private var showingProgress = false
    /// Sube con cada destello: un motivo de error viejo no borra uno nuevo.
    private var flashToken = 0

    var detailText: String? {
        return detailLabel.isHidden ? nil : detailLabel.text
    }

    /// Imagen real del botón (prioridad sobre el ícono del set).
    let iconImageView = UIImageView()

    var showsIconImage: Bool {
        return !iconImageView.isHidden && iconImageView.image != nil
    }

    /// Color con el que se dibuja la etiqueta ahora.
    var titleColor: UIColor? {
        guard let text = titleLabel.attributedText, text.length > 0 else { return nil }
        return text.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? UIColor
    }

    /// Blanca si llega a 4,5:1 (WCAG AA) sobre `background`; si no, la oscura (#0D1015).
    static func labelColor(on background: UIColor) -> UIColor {
        return Theme.contrastRatio(.white, background) >= Theme.minContrast ? .white : Theme.darkLabel
    }

    /// Cuánto aclara el presionado (velo blanco).
    static let pressedAmount: CGFloat = 0.14

    /// Fondo opaco del botón según su estado (sin el presionado).
    private var fillColor = Theme.background

    /// El fondo que hay detrás de la etiqueta ahora: el del estado, aclarado si está presionado.
    private var labelBackground: UIColor {
        return isHighlighted ? Theme.blend(.white, over: fillColor, amount: ButtonCell.pressedAmount) : fillColor
    }

    /// La imagen real; nil vuelve al ícono del set.
    func setIconImage(_ image: UIImage?) {
        iconImageView.image = image
        iconImageView.isHidden = image == nil
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        iconLayer.isHidden = image != nil
        CATransaction.commit()
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        contentView.layer.cornerRadius = Theme.radius
        contentView.clipsToBounds = true

        iconLayer.fillColor = nil
        iconLayer.lineCap = .round
        iconLayer.lineJoin = .round
        iconLayer.lineWidth = 2 * Theme.buttonIconSide / 24
        contentView.layer.addSublayer(iconLayer)

        iconImageView.contentMode = .scaleAspectFit
        iconImageView.clipsToBounds = true
        iconImageView.layer.cornerRadius = 8
        iconImageView.isHidden = true
        iconImageView.isAccessibilityElement = false
        contentView.addSubview(iconImageView)

        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.font = Theme.font(Theme.FontSize.body, weight: .semibold)
        titleLabel.textColor = .white
        titleLabel.numberOfLines = 2
        titleLabel.lineBreakMode = .byTruncatingTail
        titleLabel.adjustsFontSizeToFitWidth = true
        titleLabel.minimumScaleFactor = 0.75
        contentView.addSubview(titleLabel)

        detailLabel.translatesAutoresizingMaskIntoConstraints = false
        detailLabel.font = Theme.font(Theme.FontSize.caption, weight: .semibold)
        detailLabel.textColor = Theme.text
        detailLabel.backgroundColor = UIColor(white: 0, alpha: 0.35)
        detailLabel.lineBreakMode = .byTruncatingTail
        detailLabel.isHidden = true
        contentView.addSubview(detailLabel)

        progressTrack.translatesAutoresizingMaskIntoConstraints = false
        progressTrack.backgroundColor = UIColor(white: 1, alpha: 0.18)
        progressTrack.layer.cornerRadius = 2
        progressTrack.clipsToBounds = true
        progressTrack.isHidden = true
        progressFill.backgroundColor = .white
        progressTrack.addSubview(progressFill)
        contentView.addSubview(progressTrack)

        for layerView in [overlay, pressOverlay] {
            layerView.translatesAutoresizingMaskIntoConstraints = false
            layerView.alpha = 0
            layerView.isUserInteractionEnabled = false
            // Debajo de los textos: el avance se lee encima del oscurecido.
            contentView.insertSubview(layerView, belowSubview: titleLabel)
        }
        pressOverlay.backgroundColor = .white

        checkLabel.translatesAutoresizingMaskIntoConstraints = false
        checkLabel.text = "✓"
        checkLabel.textColor = .white
        checkLabel.font = Theme.font(Theme.FontSize.figureMedium, weight: .bold)
        checkLabel.isHidden = true
        overlay.addSubview(checkLabel)

        let inset = ButtonCell.inset
        NSLayoutConstraint.activate([
            titleLabel.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: inset),
            titleLabel.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -inset),
            titleLabel.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -(inset + 6)),
            titleLabel.topAnchor.constraint(greaterThanOrEqualTo: contentView.topAnchor,
                                            constant: inset + Theme.buttonIconSide + 4),

            detailLabel.topAnchor.constraint(equalTo: contentView.topAnchor, constant: inset),
            detailLabel.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -10),
            detailLabel.leadingAnchor.constraint(greaterThanOrEqualTo: contentView.leadingAnchor,
                                                 constant: inset + Theme.buttonIconSide + 6),
            detailLabel.heightAnchor.constraint(equalToConstant: 22),

            progressTrack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: inset),
            progressTrack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -inset),
            progressTrack.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -8),
            progressTrack.heightAnchor.constraint(equalToConstant: 4),

            checkLabel.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
            checkLabel.centerYAnchor.constraint(equalTo: overlay.centerYAnchor)
        ])
        for layerView in [overlay, pressOverlay] {
            NSLayoutConstraint.activate([
                layerView.topAnchor.constraint(equalTo: contentView.topAnchor),
                layerView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor),
                layerView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
                layerView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor)
            ])
        }
        layoutIcon()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        layoutIcon()
        let fraction = min(max(progressFraction ?? 0, 0), 1)
        progressFill.frame = CGRect(x: 0, y: 0, width: progressTrack.bounds.width * fraction,
                                    height: progressTrack.bounds.height)
    }

    private func layoutIcon() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        iconLayer.frame = CGRect(x: ButtonCell.inset, y: ButtonCell.inset,
                                 width: Theme.buttonIconSide, height: Theme.buttonIconSide)
        CATransaction.commit()
        iconImageView.frame = iconLayer.frame
    }

    override var isHighlighted: Bool {
        didSet {
            pressOverlay.alpha = isHighlighted ? ButtonCell.pressedAmount : 0
            // El fondo real cambia: la etiqueta se recalcula con él.
            if oldValue != isHighlighted { setTitle() }
        }
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        overlay.layer.removeAllAnimations()
        overlay.alpha = 0
        checkLabel.isHidden = true
        pressOverlay.alpha = 0
        showingProgress = false
        progressFraction = nil
        progressTrack.isHidden = true
        look = .plain
        online = true
        obsDown = false
        flashToken += 1
        button = nil
        iconLayer.path = nil
        setIconImage(nil)
    }

    /// `progress` no nil: hay una multi corriendo en este botón. `obs`: estado
    /// de OBS para los botones que lo reflejan (nil = desconocido). `online`: el
    /// servidor está conectado. `obsDown`: el servidor está pero OBS no.
    func configure(with button: DeckButton, progress: String? = nil, obs: ObsState? = nil, micMuted: Bool? = nil,
                   online: Bool = true, obsDown: Bool = false, fraction: CGFloat? = nil, image: UIImage? = nil) {
        self.button = button
        self.online = online
        self.obsDown = obsDown
        accessibilityLabel = button.label
        look = button.mic ? ObsLook.mic(muted: micMuted) : ObsLook.make(button.obs, state: obs)
        drawIcon(named: button.icon)
        // Prioridad: imagen real > ícono del set > genérico.
        setIconImage(image)
        applyLook()
        showingProgress = false
        showIdle()
        if let progress = progress {
            showProgress(progress, fraction: fraction)
        }
    }

    /// Servidor u OBS cambiaron: apaga o enciende sin recargar la celda.
    func updateAvailability(online: Bool, obsDown: Bool) {
        guard online != self.online || obsDown != self.obsDown else { return }
        self.online = online
        self.obsDown = obsDown
        applyLook()
        if !showingProgress { showIdle() }
    }

    /// Estado de OBS nuevo. No toca el oscurecido ni el destello de una pulsación.
    func updateObs(_ obs: ObsState?) {
        guard let button = button, button.obs != nil else { return }
        show(ObsLook.make(button.obs, state: obs))
    }

    /// Estado del micrófono nuevo; solo cambia los botones de micrófono.
    func updateMic(muted: Bool?) {
        guard let button = button, button.mic else { return }
        show(ObsLook.mic(muted: muted))
    }

    private func show(_ next: ObsLook) {
        guard next != look else { return }
        look = next
        applyLook()
        if !showingProgress { showIdle() }
    }

    /// El ícono del welcome; sin nombre o con uno desconocido, el genérico.
    private func drawIcon(named name: String?) {
        let path = Icons.path(named: name)
        let scale = Theme.buttonIconSide / 24
        path.apply(CGAffineTransform(scaleX: scale, y: scale))
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        iconLayer.path = path.cgPath
        iconLayer.isHidden = iconImageView.image != nil
        CATransaction.commit()
    }

    /// Este botón depende de OBS y OBS está apagado.
    private var showsObsDown: Bool {
        guard obsDown, let button = button else { return false }
        if button.obs != nil { return true }
        if case .obsScenes = button.kind { return true }
        return false
    }

    /// Fondo, borde, ícono, opacidad e insignia según el botón y su estado.
    private func applyLook() {
        guard let button = button else { return }
        let base = HexColor.parse(button.color) ?? Theme.accent
        let border: UIColor
        if look.live {
            fillColor = Theme.live
            border = Theme.live
        } else {
            fillColor = Theme.blend(base, over: Theme.background, amount: Theme.buttonFillAmount)
            border = Theme.blend(base, over: Theme.background, amount: Theme.buttonBorderAmount)
        }
        contentView.backgroundColor = fillColor
        contentView.layer.borderWidth = look.marked ? 4 : 1.5
        contentView.layer.borderColor = look.marked ? UIColor.white.cgColor : border.cgColor
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        iconLayer.strokeColor = (look.live ? UIColor.white : base).cgColor
        CATransaction.commit()
        contentView.alpha = online && !showsObsDown ? 1 : ButtonCell.disabledAlpha

        switch button.kind {
        case .folder:
            idleDetail = "Carpeta ›"
        case .obsScenes:
            idleDetail = showsObsDown ? ButtonCell.obsDownBadge : "Escenas ›"
        default:
            idleDetail = showsObsDown ? ButtonCell.obsDownBadge : look.badge
        }
        accessibilityValue = idleDetail
        // El fondo pudo cambiar (al aire o no): la etiqueta se recalcula.
        setTitle()
    }

    /// Título blanco, u oscuro si el blanco no llega a 4,5:1 sobre el fondo real;
    /// tachado si el micro está muteado.
    private func setTitle() {
        let text = button?.label ?? ""
        let color = ButtonCell.labelColor(on: labelBackground)
        var attributes: [NSAttributedString.Key: Any] = [.foregroundColor: color]
        if look.struck {
            attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            attributes[.strikethroughColor] = color
            // Sin esto, algunas versiones de UILabel no dibujan el tachado.
            attributes[.baselineOffset] = 0
        }
        titleLabel.attributedText = NSAttributedString(string: text, attributes: attributes)
    }

    private func showIdle() {
        showingProgress = false
        setProgress(nil)
        setTitle()
        setDetail(idleDetail)
    }

    private func setDetail(_ text: String?) {
        detailLabel.text = text
        detailLabel.isHidden = text == nil
    }

    private func setProgress(_ fraction: CGFloat?) {
        progressFraction = fraction
        progressTrack.isHidden = fraction == nil
        setNeedsLayout()
    }

    /// Multi en curso: "Paso N de M" en la insignia y la barra con `fraction`.
    func showProgress(_ text: String, fraction: CGFloat? = nil) {
        showPending()
        showingProgress = true
        setTitle()
        setDetail(text)
        setProgress(fraction)
    }

    func showPending() {
        overlay.layer.removeAllAnimations()
        checkLabel.isHidden = true
        overlay.backgroundColor = UIColor(white: 0, alpha: 1)
        overlay.alpha = 0.35
    }

    /// Resultado: verde con check ~1 s, o rojo con el motivo corto en la insignia.
    func flash(ok: Bool, reason: String? = nil) {
        showIdle()
        flashToken += 1
        let token = flashToken
        if !ok, let reason = reason, !reason.isEmpty {
            setDetail(reason)
            DispatchQueue.main.asyncAfter(deadline: .now() + ButtonCell.errorReasonSeconds) { [weak self] in
                guard let self = self, self.flashToken == token, !self.showingProgress else { return }
                self.setDetail(self.idleDetail)
            }
        }
        overlay.layer.removeAllAnimations()
        overlay.backgroundColor = ok ? Theme.ok : Theme.error
        checkLabel.isHidden = !ok
        overlay.alpha = 0.85
        UIView.animate(withDuration: 0.5, delay: 0.5, options: [.allowUserInteraction, .beginFromCurrentState], animations: {
            self.overlay.alpha = 0
        }, completion: nil)
    }
}

/// Etiqueta con relleno lateral y esquinas de píldora (insignias, datos técnicos).
final class PillLabel: UILabel {
    var padding = UIEdgeInsets(top: 2, left: 8, bottom: 2, right: 8)

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = true
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    override func drawText(in rect: CGRect) {
        super.drawText(in: rect.inset(by: padding))
    }

    override var intrinsicContentSize: CGSize {
        let size = super.intrinsicContentSize
        return CGSize(width: size.width + padding.left + padding.right,
                      height: size.height + padding.top + padding.bottom)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        layer.cornerRadius = bounds.height / 2
    }
}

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

final class ButtonCell: UICollectionViewCell {
    static let reuseID = "ButtonCell"

    let titleLabel = UILabel()
    // ESQUELETO (sesión 4)
    let iconLayer = CAShapeLayer()
    let pressOverlay = UIView()
    static let obsDownBadge = "OBS apagado"
    private(set) var progressFraction: CGFloat?
    private let detailLabel = UILabel()
    private let overlay = UIView()
    private var textColor: UIColor = .white
    /// Lo que dice la segunda línea sin una multi en curso.
    private var idleDetail: String?
    private var button: DeckButton?
    private var look = ObsLook.plain
    /// Hay un avance de multi en pantalla: el estado de OBS no pisa ese texto.
    private var showingProgress = false

    var detailText: String? {
        return detailLabel.isHidden ? nil : detailLabel.text
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        contentView.layer.cornerRadius = 14
        contentView.clipsToBounds = true

        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.font = UIFont.systemFont(ofSize: 22, weight: .semibold)
        titleLabel.textAlignment = .center
        titleLabel.numberOfLines = 3
        titleLabel.adjustsFontSizeToFitWidth = true
        titleLabel.minimumScaleFactor = 0.6

        detailLabel.font = UIFont.systemFont(ofSize: 15, weight: .medium)
        detailLabel.textAlignment = .center
        detailLabel.isHidden = true

        let texts = UIStackView(arrangedSubviews: [titleLabel, detailLabel])
        texts.translatesAutoresizingMaskIntoConstraints = false
        texts.axis = .vertical
        texts.spacing = 4
        contentView.addSubview(texts)

        overlay.translatesAutoresizingMaskIntoConstraints = false
        overlay.alpha = 0
        overlay.isUserInteractionEnabled = false
        // Debajo de los textos: el avance se lee encima del oscurecido.
        contentView.insertSubview(overlay, belowSubview: texts)

        NSLayoutConstraint.activate([
            texts.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 10),
            texts.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -10),
            texts.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            texts.topAnchor.constraint(greaterThanOrEqualTo: contentView.topAnchor, constant: 6),
            overlay.topAnchor.constraint(equalTo: contentView.topAnchor),
            overlay.bottomAnchor.constraint(equalTo: contentView.bottomAnchor),
            overlay.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
            overlay.trailingAnchor.constraint(equalTo: contentView.trailingAnchor)
        ])
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        overlay.layer.removeAllAnimations()
        overlay.alpha = 0
        showingProgress = false
        look = .plain
        contentView.layer.borderWidth = 0
    }

    /// `progress` no nil: hay una multi corriendo en este botón. `obs`: estado
    /// de OBS para los botones que lo reflejan (nil = desconocido).
    func configure(with button: DeckButton, progress: String? = nil, obs: ObsState? = nil, micMuted: Bool? = nil,
                   online: Bool = true, obsDown: Bool = false) {
        self.button = button
        accessibilityLabel = button.label
        look = button.mic ? ObsLook.mic(muted: micMuted) : ObsLook.make(button.obs, state: obs)
        applyLook()
        showingProgress = false
        showIdle()
        if let progress = progress {
            showProgress(progress)
        }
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

    /// Fondo, borde y segunda línea según el botón y su estado de OBS.
    private func applyLook() {
        guard let button = button else { return }
        let base = HexColor.parse(button.color) ?? Theme.bar
        let background = look.live ? Theme.live : base
        contentView.backgroundColor = background
        textColor = HexColor.textColor(on: background)
        contentView.layer.borderWidth = look.marked ? 4 : 0
        contentView.layer.borderColor = UIColor.white.cgColor
        switch button.kind {
        case .folder:
            idleDetail = "Carpeta ›"
        case .obsScenes:
            idleDetail = "Escenas ›"
        default:
            idleDetail = look.badge
        }
        accessibilityValue = look.badge
    }

    /// Título con el color vigente; tachado si el micro está muteado.
    private func setTitle(color: UIColor) {
        let text = button?.label ?? ""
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
        setTitle(color: textColor)
        detailLabel.textColor = textColor
        setDetail(idleDetail)
    }

    private func setDetail(_ text: String?) {
        detailLabel.text = text
        detailLabel.isHidden = text == nil
    }

    func showProgress(_ text: String, fraction: CGFloat? = nil) {
        showPending()
        showingProgress = true
        // Sobre el oscurecido, blanco se lee con cualquier color de botón.
        setTitle(color: .white)
        detailLabel.textColor = .white
        setDetail(text)
    }

    func showPending() {
        overlay.layer.removeAllAnimations()
        overlay.backgroundColor = UIColor(white: 0, alpha: 1)
        overlay.alpha = 0.35
    }

    func flash(ok: Bool, reason: String? = nil) {
        showIdle()
        overlay.layer.removeAllAnimations()
        overlay.backgroundColor = ok ? Theme.ok : Theme.error
        overlay.alpha = 0.85
        UIView.animate(withDuration: 0.6, delay: 0.3, options: [.allowUserInteraction, .beginFromCurrentState], animations: {
            self.overlay.alpha = 0
        }, completion: nil)
    }
}

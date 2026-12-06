import UIKit

/// Píldora de perfil: botón en cápsula (radio = alto / 2).
/// Elegida: rellena con el color de acento. Las demás: borde #252B35 y texto #A9B6C8.
final class ProfilePillButton: UIButton {

    /// Alto mínimo: el objetivo táctil.
    static let height: CGFloat = Theme.minTouch

    init(title: String, index: Int) {
        super.init(frame: .zero)
        tag = index
        setTitle(title, for: .normal)
        titleLabel?.font = Theme.font(Theme.FontSize.callout, weight: .semibold)
        contentEdgeInsets = UIEdgeInsets(top: 0, left: 20, bottom: 0, right: 20)
        layer.borderWidth = 1
        layer.masksToBounds = true
        heightAnchor.constraint(greaterThanOrEqualToConstant: ProfilePillButton.height).isActive = true
        applyStyle()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    override var isSelected: Bool {
        didSet { applyStyle() }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        layer.cornerRadius = bounds.height / 2
    }

    private func applyStyle() {
        if isSelected {
            backgroundColor = Theme.accent
            layer.borderColor = Theme.accent.cgColor
            setTitleColor(.white, for: .normal)
        } else {
            backgroundColor = .clear
            layer.borderColor = Theme.border.cgColor
            setTitleColor(Theme.secondaryText, for: .normal)
        }
    }
}

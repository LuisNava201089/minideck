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

    private let titleLabel = UILabel()
    private let overlay = UIView()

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
        contentView.addSubview(titleLabel)

        overlay.translatesAutoresizingMaskIntoConstraints = false
        overlay.alpha = 0
        overlay.isUserInteractionEnabled = false
        contentView.addSubview(overlay)

        NSLayoutConstraint.activate([
            titleLabel.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 10),
            titleLabel.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -10),
            titleLabel.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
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
    }

    func configure(with button: DeckButton) {
        let background = HexColor.parse(button.color) ?? Theme.bar
        contentView.backgroundColor = background
        titleLabel.textColor = HexColor.textColor(on: background)
        titleLabel.text = button.label
        accessibilityLabel = button.label
    }

    func showPending() {
        overlay.layer.removeAllAnimations()
        overlay.backgroundColor = UIColor(white: 0, alpha: 1)
        overlay.alpha = 0.35
    }

    func flash(ok: Bool) {
        overlay.layer.removeAllAnimations()
        overlay.backgroundColor = ok ? Theme.ok : Theme.error
        overlay.alpha = 0.85
        UIView.animate(withDuration: 0.6, delay: 0.3, options: [.allowUserInteraction, .beginFromCurrentState], animations: {
            self.overlay.alpha = 0
        }, completion: nil)
    }
}

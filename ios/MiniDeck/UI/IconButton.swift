import UIKit

/// Botón con un ícono del set (`Icons`), dibujado con `CAShapeLayer`: solo
/// trazo, en el color dado, extremos y uniones redondos. Objetivo táctil de 44 pt.
final class IconButton: UIButton {
    private let iconName: String
    private let side: CGFloat
    private let shape = CAShapeLayer()

    init(icon: String, color: UIColor, side: CGFloat = 26) {
        iconName = icon
        self.side = side
        super.init(frame: .zero)
        shape.fillColor = nil
        shape.strokeColor = color.cgColor
        shape.lineCap = .round
        shape.lineJoin = .round
        layer.addSublayer(shape)
        widthAnchor.constraint(equalToConstant: 44).isActive = true
        heightAnchor.constraint(equalToConstant: 44).isActive = true
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    override var isHighlighted: Bool {
        didSet { shape.opacity = isHighlighted ? 0.5 : 1 }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let scale = side / 24
        let path = Icons.path(named: iconName)
        path.apply(CGAffineTransform(scaleX: scale, y: scale))
        shape.path = path.cgPath
        shape.lineWidth = 2 * scale
        shape.frame = CGRect(x: (bounds.width - side) / 2, y: (bounds.height - side) / 2, width: side, height: side)
    }
}

import UIKit

/// Vista Métricas: por ahora solo el estado vacío (ícono, título y aviso).
final class MetricsViewController: UIViewController {
    static let emptyText = "Las métricas llegan en la próxima versión"

    let emptyLabel = UILabel()
    private let titleLabel = UILabel()
    private let iconView = UIView()
    private let iconLayer = CAShapeLayer()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background

        let side = Theme.buttonIconSide
        let path = Icons.path(named: "activity")
        path.apply(CGAffineTransform(scaleX: side / 24, y: side / 24))
        iconLayer.path = path.cgPath
        iconLayer.fillColor = nil
        iconLayer.strokeColor = Theme.auxText.cgColor
        iconLayer.lineWidth = 2 * side / 24
        iconLayer.lineCap = .round
        iconLayer.lineJoin = .round
        iconLayer.frame = CGRect(x: 0, y: 0, width: side, height: side)
        iconView.layer.addSublayer(iconLayer)
        iconView.translatesAutoresizingMaskIntoConstraints = false

        titleLabel.text = "Métricas"
        titleLabel.textColor = Theme.text
        titleLabel.font = Theme.font(Theme.FontSize.title, weight: .semibold)

        emptyLabel.text = MetricsViewController.emptyText
        emptyLabel.textColor = Theme.secondaryText
        emptyLabel.font = Theme.font(Theme.FontSize.body)
        emptyLabel.textAlignment = .center
        emptyLabel.numberOfLines = 0

        let stack = UIStackView(arrangedSubviews: [iconView, titleLabel, emptyLabel])
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 12
        stack.setCustomSpacing(20, after: iconView)
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            iconView.widthAnchor.constraint(equalToConstant: side),
            iconView.heightAnchor.constraint(equalToConstant: side),
            stack.centerXAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -80)
        ])
    }
}

import UIKit

/// Vista Métricas: por ahora solo el estado vacío.
final class MetricsViewController: UIViewController {
    static let emptyText = "Las métricas llegan en la próxima versión"

    let emptyLabel = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background
        emptyLabel.translatesAutoresizingMaskIntoConstraints = false
        emptyLabel.text = MetricsViewController.emptyText
        emptyLabel.textColor = Theme.secondaryText
        emptyLabel.font = UIFont.systemFont(ofSize: 20)
        emptyLabel.textAlignment = .center
        emptyLabel.numberOfLines = 0
        view.addSubview(emptyLabel)
        NSLayoutConstraint.activate([
            emptyLabel.centerXAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerXAnchor),
            emptyLabel.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
            emptyLabel.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -80)
        ])
    }
}

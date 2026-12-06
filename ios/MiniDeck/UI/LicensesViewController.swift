import UIKit

/// Licencias de terceros que viajan dentro de la app (recursos del bundle).
enum Licenses {
    /// icons/LICENSE del repo: ISC de Lucide y MIT de Feather.
    static let lucideResource = "LICENSE"

    static func lucide() -> String? {
        guard let url = Bundle(for: LicensesViewController.self).url(forResource: lucideResource, withExtension: nil) else {
            return nil
        }
        return try? String(contentsOf: url, encoding: .utf8)
    }
}

/// Ajustes → Licencias: el texto completo, solo lectura.
final class LicensesViewController: UIViewController {
    let textView = UITextView()
    private let text: String

    init(text: String) {
        self.text = text
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Licencias"
        view.backgroundColor = Theme.background
        textView.translatesAutoresizingMaskIntoConstraints = false
        textView.isEditable = false
        textView.backgroundColor = Theme.background
        textView.textColor = Theme.secondaryText
        textView.font = Theme.font(Theme.FontSize.caption)
        textView.text = "Íconos: Lucide (lucide.dev)\n\n" + text
        view.addSubview(textView)
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            textView.topAnchor.constraint(equalTo: guide.topAnchor),
            textView.bottomAnchor.constraint(equalTo: guide.bottomAnchor),
            textView.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 12),
            textView.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -12)
        ])
    }
}

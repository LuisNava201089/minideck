import UIKit

/// Lo que Pantalla le pide al contenedor: ocultar o mostrar la barra inferior
/// (se oculta en pantalla completa).
protocol BottomBarHosting: AnyObject {
    func setBottomBarHidden(_ hidden: Bool)
}

/// Barra inferior propia (un UIView, no UITabBar): un botón por vista, deslizar
/// izquierda/derecha para cambiar y un punto verde en Pantalla con el vídeo en vivo.
final class BottomBar: UIView {
    /// Alto sin el área segura de abajo.
    static let height: CGFloat = 56

    let buttons: [UIButton]
    /// Tocó el botón de esa posición.
    var onSelect: ((Int) -> Void)?
    /// Deslizó sobre la barra: true = hacia la vista siguiente.
    var onSwipe: ((Bool) -> Void)?

    var selectedIndex = 0 {
        didSet { updateSelection() }
    }

    var isLiveDotVisible: Bool {
        get { return !liveDot.isHidden }
        set { liveDot.isHidden = !newValue }
    }

    private let liveDot = UIView()

    init(titles: [String]) {
        buttons = titles.map { title in
            let button = UIButton(type: .system)
            button.setTitle(title, for: .normal)
            button.titleLabel?.font = UIFont.systemFont(ofSize: 17, weight: .semibold)
            return button
        }
        super.init(frame: .zero)
        backgroundColor = Theme.bar

        let stack = UIStackView(arrangedSubviews: buttons)
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.axis = .horizontal
        stack.distribution = .fillEqually
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor),
            stack.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor),
            stack.bottomAnchor.constraint(equalTo: safeAreaLayoutGuide.bottomAnchor),
            stack.heightAnchor.constraint(equalToConstant: BottomBar.height)
        ])

        for (index, button) in buttons.enumerated() {
            button.tag = index
            button.addTarget(self, action: #selector(tapped(_:)), for: .touchUpInside)
        }

        // El punto va junto al título de la segunda vista (Pantalla).
        liveDot.translatesAutoresizingMaskIntoConstraints = false
        liveDot.backgroundColor = Theme.ok
        liveDot.layer.cornerRadius = 4
        liveDot.isUserInteractionEnabled = false
        liveDot.isHidden = true
        if buttons.count > 1, let label = buttons[1].titleLabel {
            buttons[1].addSubview(liveDot)
            NSLayoutConstraint.activate([
                liveDot.widthAnchor.constraint(equalToConstant: 8),
                liveDot.heightAnchor.constraint(equalToConstant: 8),
                liveDot.leadingAnchor.constraint(equalTo: label.trailingAnchor, constant: 6),
                liveDot.centerYAnchor.constraint(equalTo: label.centerYAnchor)
            ])
        }

        for direction in [UISwipeGestureRecognizer.Direction.left, .right] {
            let swipe = UISwipeGestureRecognizer(target: self, action: #selector(swiped(_:)))
            swipe.direction = direction
            addGestureRecognizer(swipe)
        }
        updateSelection()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    @objc private func tapped(_ sender: UIButton) {
        onSelect?(sender.tag)
    }

    @objc private func swiped(_ recognizer: UISwipeGestureRecognizer) {
        // El dedo hacia la izquierda trae la vista de la derecha.
        onSwipe?(recognizer.direction == .left)
    }

    private func updateSelection() {
        for (index, button) in buttons.enumerated() {
            button.setTitleColor(index == selectedIndex ? Theme.accent : Theme.secondaryText, for: .normal)
        }
    }
}

import UIKit

/// Vista Métricas (opción A): Encabezado a todo el ancho y debajo las tarjetas
/// CPU, GPU, Memoria, Red, Discos y Espejo, de a tres por fila. Las tarjetas
/// sin ningún dato no aparecen (ver `MetricsCards`).
///
/// Avisa a la suscripción cuándo está a la vista: el contenedor le reenvía las
/// apariciones solo mientras la página se ve.
final class MetricsViewController: UIViewController {
    static let noDataText = "Sin datos del equipo"
    static let waitingText = "Esperando datos del equipo…"
    static let columns = 3

    private let subscription: MetricsSubscription?
    /// Tarjetas a la vista (las que tienen algún dato).
    private(set) var visibleCards: [MetricsCard] = []
    /// Aviso sin tarjetas ("Sin datos del equipo"); nil con datos.
    private(set) var statusText: String?

    let statusLabel = UILabel()
    let scrollView = UIScrollView()
    private let titleLabel = UILabel()
    private let iconView = UIView()
    private let iconLayer = CAShapeLayer()
    private let emptyStack = UIStackView()
    private let cardsStack = UIStackView()
    private var cardViews: [MetricsCard.Kind: MetricsCardView] = [:]
    private var laidOutKinds: [MetricsCard.Kind] = []

    init(subscription: MetricsSubscription? = nil) {
        self.subscription = subscription
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background
        buildLayout()
        subscription?.onDisplay = { [weak self] display in
            self?.render(display)
        }
        render(subscription?.display ?? .waiting)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        subscription?.setVisible(true)
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        subscription?.setVisible(false)
    }

    /// Lo que muestra la vista según la suscripción.
    func render(_ display: MetricsSubscription.Display) {
        switch display {
        case .waiting:
            show([], status: MetricsViewController.waitingText)
        case .noData:
            show([], status: MetricsViewController.noDataText)
        case .data(let metrics):
            show(MetricsCards.make(metrics), status: nil)
        }
    }

    // MARK: - Privado

    private func show(_ cards: [MetricsCard], status: String?) {
        visibleCards = cards
        statusText = status
        guard isViewLoaded else { return }
        statusLabel.text = status
        emptyStack.isHidden = status == nil
        scrollView.isHidden = status != nil
        let kinds = cards.map { $0.kind }
        if kinds != laidOutKinds {
            rebuild(cards)
        } else {
            for card in cards { cardViews[card.kind]?.update(card) }
        }
    }

    /// Rehace la grilla solo cuando cambia qué tarjetas hay (cada 2 s solo cambian los valores).
    private func rebuild(_ cards: [MetricsCard]) {
        cardsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        cardViews = [:]
        laidOutKinds = cards.map { $0.kind }
        var rest: [MetricsCardView] = []
        for card in cards {
            let cardView = MetricsCardView(card: card)
            cardViews[card.kind] = cardView
            if card.kind == .header {
                cardsStack.addArrangedSubview(cardView)
            } else {
                rest.append(cardView)
            }
        }
        var index = 0
        while index < rest.count {
            let slice = Array(rest[index..<min(index + MetricsViewController.columns, rest.count)])
            var row: [UIView] = slice
            // Los huecos mantienen el ancho de las tarjetas de la última fila.
            while row.count < MetricsViewController.columns { row.append(UIView()) }
            let line = UIStackView(arrangedSubviews: row)
            line.axis = .horizontal
            line.alignment = .fill
            line.distribution = .fillEqually
            line.spacing = 14
            cardsStack.addArrangedSubview(line)
            index += MetricsViewController.columns
        }
    }

    private func buildLayout() {
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.text = "Métricas"
        titleLabel.textColor = Theme.text
        titleLabel.font = Theme.font(Theme.FontSize.title, weight: .semibold)
        view.addSubview(titleLabel)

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

        statusLabel.textColor = Theme.secondaryText
        statusLabel.font = Theme.font(Theme.FontSize.body)
        statusLabel.textAlignment = .center
        statusLabel.numberOfLines = 0

        emptyStack.addArrangedSubview(iconView)
        emptyStack.addArrangedSubview(statusLabel)
        emptyStack.translatesAutoresizingMaskIntoConstraints = false
        emptyStack.axis = .vertical
        emptyStack.alignment = .center
        emptyStack.spacing = 16
        view.addSubview(emptyStack)

        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.alwaysBounceVertical = true
        scrollView.showsHorizontalScrollIndicator = false
        view.addSubview(scrollView)

        cardsStack.translatesAutoresizingMaskIntoConstraints = false
        cardsStack.axis = .vertical
        cardsStack.spacing = 14
        scrollView.addSubview(cardsStack)

        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            titleLabel.topAnchor.constraint(equalTo: guide.topAnchor, constant: 16),
            titleLabel.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 20),
            titleLabel.trailingAnchor.constraint(lessThanOrEqualTo: guide.trailingAnchor, constant: -20),

            iconView.widthAnchor.constraint(equalToConstant: side),
            iconView.heightAnchor.constraint(equalToConstant: side),
            emptyStack.centerXAnchor.constraint(equalTo: guide.centerXAnchor),
            emptyStack.centerYAnchor.constraint(equalTo: guide.centerYAnchor),
            emptyStack.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -80),

            scrollView.topAnchor.constraint(equalTo: titleLabel.bottomAnchor, constant: 14),
            scrollView.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: guide.bottomAnchor),

            cardsStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor),
            cardsStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -20),
            cardsStack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: 20),
            cardsStack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -20),
            cardsStack.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor, constant: -40)
        ])
    }
}

/// Una tarjeta: título (y subtítulo en el Encabezado) y filas nombre · valor.
final class MetricsCardView: UIView {
    let kind: MetricsCard.Kind
    private let titleLabel = UILabel()
    private let subtitleLabel = UILabel()
    private let rowsStack = UIStackView()
    private var rowLabels: [String] = []
    private var valueLabels: [UILabel] = []

    init(card: MetricsCard) {
        kind = card.kind
        super.init(frame: .zero)
        backgroundColor = Theme.surface
        layer.cornerRadius = Theme.radius
        layer.borderWidth = 1
        layer.borderColor = Theme.border.cgColor

        titleLabel.font = Theme.font(Theme.FontSize.callout, weight: .semibold)
        titleLabel.textColor = Theme.secondaryText
        titleLabel.setContentHuggingPriority(.required, for: .horizontal)
        subtitleLabel.font = Theme.font(Theme.FontSize.caption)
        subtitleLabel.textColor = Theme.auxText

        let header = UIStackView(arrangedSubviews: [titleLabel, subtitleLabel])
        header.axis = .horizontal
        header.alignment = .firstBaseline
        header.spacing = 10

        rowsStack.axis = .vertical
        rowsStack.spacing = 8

        let stack = UIStackView(arrangedSubviews: [header, rowsStack])
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.axis = .vertical
        stack.spacing = 12
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor, constant: 16),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 18),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -18),
            stack.bottomAnchor.constraint(lessThanOrEqualTo: bottomAnchor, constant: -16)
        ])
        update(card)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) no se usa: la UI es programática")
    }

    func update(_ card: MetricsCard) {
        titleLabel.text = card.title
        subtitleLabel.text = card.subtitle
        subtitleLabel.isHidden = card.subtitle == nil
        let labels = card.rows.map { $0.label }
        if labels != rowLabels {
            rebuildRows(card.rows)
        } else {
            for (label, row) in zip(valueLabels, card.rows) { label.text = row.value }
        }
    }

    private func rebuildRows(_ rows: [MetricsRow]) {
        rowsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        rowLabels = rows.map { $0.label }
        valueLabels = []
        for row in rows {
            let name = UILabel()
            name.text = row.label
            name.font = Theme.font(Theme.FontSize.caption)
            name.textColor = Theme.auxText
            name.setContentHuggingPriority(.required, for: .horizontal)
            name.setContentCompressionResistancePriority(.required, for: .horizontal)

            let value = UILabel()
            value.text = row.value
            value.textColor = Theme.text
            value.adjustsFontSizeToFitWidth = true
            value.minimumScaleFactor = 0.6
            value.lineBreakMode = .byTruncatingTail
            if kind == .header {
                // El nombre del equipo, grande y a la izquierda (la etiqueta sobra).
                name.isHidden = true
                value.font = Theme.font(Theme.FontSize.title, weight: .semibold)
                value.textAlignment = .left
            } else if row.label == "Uso" {
                value.font = Theme.font(Theme.FontSize.figureMedium, weight: .semibold)
                value.textAlignment = .right
            } else {
                value.font = Theme.font(Theme.FontSize.body, weight: .semibold)
                value.textAlignment = .right
            }

            let line = UIStackView(arrangedSubviews: [name, value])
            line.axis = .horizontal
            // Con la cifra grande, alineado por la línea de base la fila no
            // crece y la cifra se monta sobre la de arriba: va centrada.
            line.alignment = row.label == "Uso" && kind != .header ? .center : .firstBaseline
            line.spacing = 12
            rowsStack.addArrangedSubview(line)
            valueLabels.append(value)
        }
    }
}

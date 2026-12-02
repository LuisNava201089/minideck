import Foundation
import Network

enum TransportEvent {
    case ready
    case data(Data)
    /// Motivo legible para mostrar en la UI (sin IPs ni tokens).
    case closed(String)
}

/// Una conexión TCP. Todos los métodos y eventos ocurren en la cola de la conexión.
protocol Transport: AnyObject {
    var onEvent: ((TransportEvent) -> Void)? { get set }
    func start()
    func send(_ data: Data)
    func cancel()
}

final class NWTransport: Transport {
    var onEvent: ((TransportEvent) -> Void)?

    private let connection: NWConnection
    private let queue: DispatchQueue
    private var finished = false

    init(host: String, port: UInt16, queue: DispatchQueue) {
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        tcp.connectionTimeout = 5
        tcp.enableKeepalive = true
        tcp.keepaliveIdle = 10
        tcp.keepaliveInterval = 5
        tcp.keepaliveCount = 3
        let parameters = NWParameters(tls: nil, tcp: tcp)
        let nwPort = NWEndpoint.Port(rawValue: port) ?? NWEndpoint.Port(integerLiteral: 47800)
        self.connection = NWConnection(host: NWEndpoint.Host(host), port: nwPort, using: parameters)
        self.queue = queue
    }

    deinit {
        connection.stateUpdateHandler = nil
        connection.cancel()
    }

    func start() {
        connection.stateUpdateHandler = { [weak self] state in
            self?.handle(state)
        }
        connection.start(queue: queue)
    }

    func send(_ data: Data) {
        guard !finished else { return }
        connection.send(content: data, completion: .contentProcessed { [weak self] error in
            if let error = error {
                self?.finish(NWTransport.describe(error))
            }
        })
    }

    func cancel() {
        finished = true
        onEvent = nil
        connection.stateUpdateHandler = nil
        connection.cancel()
    }

    private func handle(_ state: NWConnection.State) {
        guard !finished else { return }
        switch state {
        case .ready:
            onEvent?(.ready)
            receive()
        case .waiting(let error):
            // NWConnection reintentaría sola; preferimos nuestro backoff.
            finish(NWTransport.describe(error))
        case .failed(let error):
            finish(NWTransport.describe(error))
        case .cancelled:
            finish("Conexión cerrada")
        default:
            break
        }
    }

    private func receive() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, isComplete, error in
            guard let self = self, !self.finished else { return }
            if let data = data, !data.isEmpty {
                self.onEvent?(.data(data))
            }
            // Procesar los datos puede haber cerrado la conexión (auth_failed, cambio de equipo).
            if self.finished { return }
            if let error = error {
                self.finish(NWTransport.describe(error))
            } else if isComplete {
                self.finish("El servidor cerró la conexión")
            } else {
                self.receive()
            }
        }
    }

    private func finish(_ reason: String) {
        guard !finished else { return }
        let callback = onEvent
        cancel()
        callback?(.closed(reason))
    }

    static func describe(_ error: NWError) -> String {
        switch error {
        case .posix(let code):
            switch code {
            case .ECONNREFUSED: return "Conexión rechazada (¿servidor apagado o puerto equivocado?)"
            case .ETIMEDOUT: return "Tiempo de conexión agotado"
            case .EHOSTUNREACH, .ENETUNREACH, .EHOSTDOWN, .ENETDOWN: return "Equipo inalcanzable en la red"
            case .ECONNRESET, .EPIPE: return "El servidor cortó la conexión"
            case .ECONNABORTED: return "Conexión abortada"
            default: return "Error de red (\(code.rawValue))"
            }
        case .dns:
            return "No se pudo resolver el nombre del equipo"
        default:
            return "Error de red"
        }
    }
}

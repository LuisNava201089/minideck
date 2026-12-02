import Foundation

enum PairingError: Error, Equatable {
    /// `auth_failed`: código equivocado, vencido, anulado o ya usado.
    case wrongCode
    /// `auth_failed` con `detail: pairing_off`.
    case notInPairingMode
    /// El PC no contestó a tiempo.
    case timeout
    /// Se cortó la conexión antes de la respuesta (motivo legible, sin IPs ni tokens).
    case network(String)
    /// El PC contestó algo que no es una respuesta de emparejamiento válida.
    case badResponse

    var message: String {
        switch self {
        case .wrongCode: return "Código incorrecto o vencido"
        case .notInPairingMode: return "El PC no está en modo emparejamiento: corre npm run pair"
        case .timeout: return "El PC no respondió a tiempo"
        case .network(let reason): return reason
        case .badResponse: return "Respuesta inválida del PC"
        }
    }
}

/// Un intento de emparejamiento: conecta, manda `pair` y espera `paired`.
///
/// Un solo intento por instancia. Al terminar (bien o mal) corta la conexión;
/// el `hello` lo hace después `DeckConnection` en una conexión nueva.
/// Todo el estado vive en `queue`; `completion` se entrega con `deliver`
/// (en la app: hilo principal) y como mucho una vez.
final class PairingClient {

    private let queue: DispatchQueue
    private let clock: Clock
    private let version: String
    private let timeout: TimeInterval
    private let makeTransport: (String, UInt16, DispatchQueue) -> Transport
    private let deliver: (@escaping () -> Void) -> Void

    // Solo en `queue`.
    private var transport: Transport?
    private var timer: Cancellable?
    /// Retiene el éxito hasta que pase `reopenDelay` desde el cierre.
    private var successTimer: Cancellable?
    private var parser = FrameParser()
    private var completion: ((Result<String, PairingError>) -> Void)?
    private var started = false
    /// Un solo `pair` por conexión: un segundo el servidor lo cuenta como fallo.
    private var sentPair = false

    init(queue: DispatchQueue,
         clock: Clock? = nil,
         version: String,
         timeout: TimeInterval = 8,
         makeTransport: ((String, UInt16, DispatchQueue) -> Transport)? = nil,
         deliver: ((@escaping () -> Void) -> Void)? = nil) {
        self.queue = queue
        self.clock = clock ?? DispatchClock(queue: queue)
        self.version = version
        self.timeout = timeout
        self.makeTransport = makeTransport ?? { host, port, q in NWTransport(host: host, port: port, queue: q) }
        self.deliver = deliver ?? { DispatchQueue.main.async(execute: $0) }
    }

    deinit {
        transport?.onEvent = nil
        transport?.cancel()
        timer?.cancel()
        successTimer?.cancel()
    }

    /// Devuelve el token si el código es correcto. Una segunda llamada se ignora.
    func start(host: String, port: UInt16, code: String, completion: @escaping (Result<String, PairingError>) -> Void) {
        queue.async { [weak self] in
            self?.doStart(host: host, port: port, code: code, completion: completion)
        }
    }

    /// Cancela sin llamar a `completion`.
    func cancel() {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.completion = nil
            self.successTimer?.cancel(); self.successTimer = nil
            self.teardown()
        }
    }

    private func doStart(host: String, port: UInt16, code: String, completion: @escaping (Result<String, PairingError>) -> Void) {
        guard !started else { return }
        started = true
        guard let frame = try? FrameCodec.encode(json: Messages.pair(code: code, version: version)) else {
            deliver { completion(.failure(.badResponse)) }
            return
        }
        self.completion = completion
        let transport = makeTransport(host, port, queue)
        self.transport = transport
        transport.onEvent = { [weak self] event in
            self?.handle(event, pairFrame: frame)
        }
        timer = clock.schedule(after: timeout) { [weak self] in
            self?.finish(.failure(.timeout))
        }
        transport.start()
    }

    private func handle(_ event: TransportEvent, pairFrame: Data) {
        guard completion != nil else { return }
        switch event {
        case .ready:
            guard !sentPair else { return }
            sentPair = true
            transport?.send(pairFrame)
        case .data(let data):
            parser.push(data)
            while completion != nil {
                let payload: Data?
                do {
                    payload = try parser.next()
                } catch {
                    finish(.failure(.badResponse))
                    return
                }
                guard let frame = payload else { return }
                guard let message = try? Messages.decode(frame) else {
                    finish(.failure(.badResponse))
                    return
                }
                handle(message)
            }
        case .closed(let reason):
            finish(.failure(.network(reason)))
        }
    }

    private func handle(_ message: ServerMessage) {
        switch message {
        case .paired(let token, _):
            finish(token.isEmpty ? .failure(.badResponse) : .success(token))
        case .error(let code, let detail):
            if code == "auth_failed" && detail == "pairing_off" {
                finish(.failure(.notInPairingMode))
            } else if code == "auth_failed" {
                finish(.failure(.wrongCode))
            } else {
                finish(.failure(.badResponse))
            }
        default:
            finish(.failure(.badResponse))
        }
    }

    private func finish(_ result: Result<String, PairingError>) {
        guard let completion = completion else { return }
        self.completion = nil
        teardown()
        guard case .success = result else {
            deliver { completion(result) }
            return
        }
        // Tras un éxito la Botonera abre otra conexión enseguida.
        successTimer = clock.schedule(after: DeckConnection.Timing().reopenDelay) { [weak self] in
            guard let self = self else { return }
            self.successTimer = nil
            self.deliver { completion(result) }
        }
    }

    private func teardown() {
        timer?.cancel(); timer = nil
        transport?.onEvent = nil
        transport?.cancel()
        transport = nil
    }
}

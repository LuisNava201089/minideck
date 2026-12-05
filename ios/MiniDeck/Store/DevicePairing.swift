import Foundation

extension DeviceValidator {
    /// Exactamente 6 dígitos ASCII (lo que muestra `npm run pair`).
    static func isPairCode(_ code: String) -> Bool {
        let scalars = code.unicodeScalars
        return scalars.count == 6 && scalars.allSatisfy { $0.value >= 48 && $0.value <= 57 }
    }

    /// Formulario "Agregar equipo": nombre, IP, puerto y código.
    static func validatePairing(name: String, host: String, port: String, code: String) -> Result<Valid, ValidationError> {
        let base = validate(name: name, host: host, port: port, token: "", isNew: false)
        guard case .success = base else { return base }
        guard isPairCode(code.trimmingCharacters(in: .whitespaces)) else {
            return .failure(ValidationError(message: "El código son los 6 dígitos que muestra npm run pair."))
        }
        return base
    }
}

/// Alta de un equipo por código: empareja, guarda el token en el Keychain y
/// el equipo en la lista, y lo deja elegido para que la Botonera conecte.
/// Si el emparejamiento falla no se guarda nada. Se usa desde el hilo principal.
final class DevicePairing {

    enum Failure: Error, Equatable {
        case pairing(PairingError)
        case keychain

        var message: String {
            switch self {
            case .pairing(let error): return error.message
            case .keychain: return "No se pudo guardar el token en el Keychain."
            }
        }
    }

    private let store: DeviceStore
    private let tokens: TokenStore
    private let makeClient: () -> PairingClient
    private var client: PairingClient?

    init(store: DeviceStore, tokens: TokenStore, makeClient: @escaping () -> PairingClient) {
        self.store = store
        self.tokens = tokens
        self.makeClient = makeClient
    }

    /// Hay un envío en curso.
    var isPairing: Bool { return client != nil }

    /// `valid` viene de `DeviceValidator.validatePairing`. Un código malo suma
    /// un fallo en el servidor (5 bloquean la IP 60 s): con un envío en curso
    /// se ignora el nuevo (false) y nunca se reintenta solo.
    @discardableResult
    func pair(_ valid: DeviceValidator.Valid, code: String,
              completion: @escaping (Result<Device, Failure>) -> Void) -> Bool {
        guard client == nil else { return false }
        let client = makeClient()
        self.client = client
        let cleanCode = code.trimmingCharacters(in: .whitespaces)
        client.start(host: valid.host, port: UInt16(valid.port), code: cleanCode) { [weak self] result in
            guard let self = self, self.client === client else { return }
            self.client = nil
            switch result {
            case .failure(let error):
                completion(.failure(.pairing(error)))
            case .success(let token):
                let device = Device(id: UUID(), name: valid.name, host: valid.host, port: valid.port)
                guard self.tokens.setToken(token, for: device.id) else {
                    completion(.failure(.keychain))
                    return
                }
                self.store.upsert(device)
                self.store.selectedID = device.id
                completion(.success(device))
            }
        }
        return true
    }

    /// Cancela el intento en curso sin llamar a su `completion`.
    func cancel() {
        client?.cancel()
        client = nil
    }
}

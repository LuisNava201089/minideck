import Foundation

struct DeckButton: Equatable {
    let id: String
    let label: String
    let color: String
}

enum ServerMessage: Equatable {
    case welcome(host: String, buttons: [DeckButton])
    case result(id: String?, ok: Bool, error: String?)
    case pong
    /// `detail` aclara algunos errores (p. ej. `pairing_off`).
    case error(String, detail: String?)
    /// Respuesta a `pair`: el token para guardar en el Keychain. Nunca se loguea.
    case paired(token: String, host: String)
    case unknown(String)
}

enum MessageError: Error {
    case notObject
    case missingType
}

/// Mensajes JSON del protocolo (ver server/README.md).
enum Messages {
    static let clientName = "ipad"

    /// Contiene el token: nunca se loguea ni se guarda fuera de la conexión.
    static func hello(token: String, version: String) -> [String: Any] {
        return ["type": "hello", "token": token, "client": clientName, "version": version]
    }

    static func press(id: String) -> [String: Any] {
        return ["type": "press", "id": id]
    }

    /// Emparejamiento con el código de 6 dígitos que muestra `npm run pair`.
    static func pair(code: String, version: String) -> [String: Any] {
        return ["type": "pair", "code": code, "client": clientName, "version": version]
    }

    static let ping: [String: Any] = ["type": "ping"]

    static func decode(_ payload: Data) throws -> ServerMessage {
        let object = try JSONSerialization.jsonObject(with: payload, options: [])
        guard let dict = object as? [String: Any] else { throw MessageError.notObject }
        guard let type = dict["type"] as? String else { throw MessageError.missingType }

        switch type {
        case "welcome":
            let host = dict["host"] as? String ?? ""
            let raw = dict["buttons"] as? [Any] ?? []
            let buttons = raw.compactMap { item -> DeckButton? in
                guard let b = item as? [String: Any],
                      let id = b["id"] as? String,
                      let label = b["label"] as? String else { return nil }
                return DeckButton(id: id, label: label, color: b["color"] as? String ?? "")
            }
            return .welcome(host: host, buttons: buttons)
        case "result":
            return .result(id: dict["id"] as? String,
                           ok: dict["ok"] as? Bool ?? false,
                           error: dict["error"] as? String)
        case "pong":
            return .pong
        case "error":
            return .error(dict["error"] as? String ?? "", detail: dict["detail"] as? String)
        case "paired":
            return .paired(token: dict["token"] as? String ?? "", host: dict["host"] as? String ?? "")
        default:
            return .unknown(type)
        }
    }

    /// Texto legible para los errores de `press`.
    static func pressErrorText(_ code: String?) -> String {
        switch code {
        case "unknown_button": return "Botón desconocido"
        case "shell_disabled": return "Shell deshabilitado en el servidor"
        case "bad_action": return "Acción inválida"
        case "action_failed": return "La acción falló"
        case "bad_request": return "Petición inválida"
        default: return "Error"
        }
    }
}

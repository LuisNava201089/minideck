import Foundation

struct DeckButton: Equatable {
    enum Kind: Equatable {
        case action
        /// Abre un sub-grupo; no se manda ningún press.
        case folder([DeckButton])
        /// Ejecuta `steps` acciones y avisa el avance.
        case multi(steps: Int)
    }

    let id: String
    let label: String
    let color: String
    let kind: Kind

    init(id: String, label: String, color: String, kind: Kind = .action) {
        self.id = id
        self.label = label
        self.color = color
        self.kind = kind
    }

    var isMulti: Bool {
        if case .multi = kind { return true }
        return false
    }
}

struct DeckProfile: Equatable {
    let id: String
    let name: String
    let buttons: [DeckButton]
}

enum ServerMessage: Equatable {
    case welcome(host: String, profiles: [DeckProfile])
    /// Avance de una multi. `waitMs` es la espera que empieza ahora en el servidor.
    case progress(id: String, step: Int, total: Int, waitMs: Int)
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
    /// Mismos límites que valida el servidor; aquí evitan recursiones y plazos absurdos.
    static let maxFolderDepth = 3
    static let maxWaitMs = 10_000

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
            return .welcome(host: host, profiles: profiles(in: dict))
        case "progress":
            guard let id = dict["id"] as? String,
                  let step = dict["step"] as? Int,
                  let total = dict["total"] as? Int else { return .unknown(type) }
            let wait = dict["waitMs"] as? Int ?? 0
            return .progress(id: id, step: step, total: total, waitMs: min(max(wait, 0), maxWaitMs))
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

    /// Los perfiles del welcome. Un servidor anterior solo manda `buttons`: forman "General".
    private static func profiles(in dict: [String: Any]) -> [DeckProfile] {
        let list = (dict["profiles"] as? [Any] ?? []).compactMap { item -> DeckProfile? in
            guard let p = item as? [String: Any],
                  let id = p["id"] as? String,
                  let name = p["name"] as? String else { return nil }
            return DeckProfile(id: id, name: name, buttons: buttons(p["buttons"], depth: 0))
        }
        if !list.isEmpty { return list }
        return [DeckProfile(id: "general", name: "General", buttons: buttons(dict["buttons"], depth: 0))]
    }

    private static func buttons(_ raw: Any?, depth: Int) -> [DeckButton] {
        return (raw as? [Any] ?? []).compactMap { item -> DeckButton? in
            guard let b = item as? [String: Any],
                  let id = b["id"] as? String,
                  let label = b["label"] as? String else { return nil }
            let kind: DeckButton.Kind
            switch b["type"] as? String {
            case "folder":
                guard depth < maxFolderDepth else { return nil }
                kind = .folder(buttons(b["buttons"], depth: depth + 1))
            case "multi":
                kind = .multi(steps: b["steps"] as? Int ?? 0)
            default:
                kind = .action
            }
            return DeckButton(id: id, label: label, color: b["color"] as? String ?? "", kind: kind)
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
        case "not_found": return "No se encontró el programa en el equipo"
        case "admin_unsupported": return "Ese equipo no permite abrir como administrador"
        case "busy": return "Ocupado: ya hay una multi-acción en curso"
        case "cancelled": return "Cancelada"
        default: return "Error"
        }
    }
}

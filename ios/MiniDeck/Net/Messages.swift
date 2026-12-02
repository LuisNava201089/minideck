import Foundation

/// Qué parte del estado de OBS refleja un botón.
enum ObsBinding: Equatable {
    case stream
    case record
    case pause
    case scene(String)
    /// Clave del input en `ObsState.muted`.
    case mute(String)
}

struct DeckButton: Equatable {
    enum Kind: Equatable {
        case action
        /// Abre un sub-grupo; no se manda ningún press.
        case folder([DeckButton])
        /// Ejecuta `steps` acciones y avisa el avance.
        case multi(steps: Int)
        /// Carpeta que se llena con las escenas de OBS (obsState.scenes).
        case obsScenes
    }

    let id: String
    let label: String
    let color: String
    let kind: Kind
    let obs: ObsBinding?
    /// Refleja el mute del micrófono del equipo (micState).
    let mic: Bool

    init(id: String, label: String, color: String, kind: Kind = .action, obs: ObsBinding? = nil, mic: Bool = false) {
        self.id = id
        self.label = label
        self.color = color
        self.kind = kind
        self.obs = obs
        self.mic = mic
    }

    var isMulti: Bool {
        if case .multi = kind { return true }
        return false
    }

    /// Carpeta normal o de escenas: tocarla abre un grupo, no manda nada.
    var opensGroup: Bool {
        switch kind {
        case .folder, .obsScenes: return true
        default: return false
        }
    }

    /// true si el botón (o algo dentro de su carpeta) tiene que ver con OBS.
    var usesObs: Bool {
        if obs != nil { return true }
        switch kind {
        case .obsScenes: return true
        case .folder(let children): return children.contains { $0.usesObs }
        default: return false
        }
    }
}

/// Estado de OBS que manda el servidor (mensaje obsState).
struct ObsState: Equatable {
    var connected: Bool
    var streaming: Bool
    var recording: Bool
    var paused: Bool
    var scene: String?
    var scenes: [String]
    var muted: [String: Bool]

    static let offline = ObsState(connected: false, streaming: false, recording: false, paused: false,
                                  scene: nil, scenes: [], muted: [:])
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
    /// En una escena de una carpeta obs-scenes, `id` es `Messages.sceneKey`.
    case result(id: String?, ok: Bool, error: String?)
    case obsState(ObsState)
    /// Mute del micrófono del equipo; nil = no se sabe.
    case micState(muted: Bool?)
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
    /// Mismos topes que el servidor para obsState.
    static let maxObsScenes = 100
    static let maxObsName = 256
    /// Separa carpeta y escena en la clave de una escena. Los ids del servidor
    /// son [a-z0-9_-], así que nunca lo contienen.
    static let sceneSeparator: Character = "\u{1F}"

    /// Id local de la escena `scene` dentro de la carpeta `folder`.
    static func sceneKey(folder: String, scene: String) -> String {
        return folder + String(sceneSeparator) + scene
    }

    /// (carpeta, escena) si `id` es una clave de escena.
    static func splitSceneKey(_ id: String) -> (folder: String, scene: String)? {
        guard let index = id.firstIndex(of: sceneSeparator) else { return nil }
        return (String(id[..<index]), String(id[id.index(after: index)...]))
    }

    /// Contiene el token: nunca se loguea ni se guarda fuera de la conexión.
    static func hello(token: String, version: String) -> [String: Any] {
        return ["type": "hello", "token": token, "client": clientName, "version": version]
    }

    /// Una clave de escena se manda como { press, id: carpeta, scene }.
    static func press(id: String) -> [String: Any] {
        if let key = splitSceneKey(id) {
            return ["type": "press", "id": key.folder, "scene": key.scene]
        }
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
            var id = dict["id"] as? String
            if let folder = id, let scene = dict["scene"] as? String {
                id = sceneKey(folder: folder, scene: scene)
            }
            return .result(id: id,
                           ok: dict["ok"] as? Bool ?? false,
                           error: dict["error"] as? String)
        case "obsState":
            return .obsState(obsState(in: dict))
        case "micState":
            return .micState(muted: strictBool(dict["muted"]))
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

    /// Campos que faltan o vienen mal se toman como "apagado"; nunca falla.
    private static func obsState(in dict: [String: Any]) -> ObsState {
        let flag = { (key: String) -> Bool in strictBool(dict[key]) ?? false }
        let scenes = (dict["scenes"] as? [Any] ?? [])
            .compactMap { $0 as? String }
            .filter { !$0.isEmpty && $0.count <= maxObsName }
        var muted: [String: Bool] = [:]
        for (key, value) in dict["muted"] as? [String: Any] ?? [:] where key.count <= maxObsName {
            if let on = strictBool(value), muted.count < maxObsScenes { muted[key] = on }
        }
        let scene = (dict["scene"] as? String).flatMap { $0.count <= maxObsName ? $0 : nil }
        return ObsState(connected: flag("connected"), streaming: flag("streaming"), recording: flag("recording"),
                        paused: flag("paused"), scene: scene, scenes: Array(scenes.prefix(maxObsScenes)),
                        muted: muted)
    }

    /// Solo true/false de JSON. JSONSerialization deja que un número 1 pase
    /// como Bool con `as? Bool`; aquí un número no cuenta como encendido.
    static func strictBool(_ value: Any?) -> Bool? {
        guard let number = value as? NSNumber,
              CFGetTypeID(number as CFTypeRef) == CFBooleanGetTypeID() else { return nil }
        return number.boolValue
    }

    private static func obsBinding(_ b: [String: Any]) -> ObsBinding? {
        switch b["obs"] as? String {
        case "stream": return .stream
        case "record": return .record
        case "pause": return .pause
        case "scene": return (b["scene"] as? String).map { .scene($0) }
        case "mute": return (b["input"] as? String).map { .mute($0) }
        default: return nil
        }
    }

    private static func buttons(_ raw: Any?, depth: Int) -> [DeckButton] {
        return (raw as? [Any] ?? []).compactMap { item -> DeckButton? in
            guard let b = item as? [String: Any],
                  let id = b["id"] as? String,
                  let label = b["label"] as? String else { return nil }
            let kind: DeckButton.Kind
            switch b["type"] as? String {
            case "folder" where b["source"] as? String == "obs-scenes":
                guard depth < maxFolderDepth else { return nil }
                kind = .obsScenes
            case "folder":
                guard depth < maxFolderDepth else { return nil }
                kind = .folder(buttons(b["buttons"], depth: depth + 1))
            case "multi":
                kind = .multi(steps: b["steps"] as? Int ?? 0)
            default:
                kind = .action
            }
            return DeckButton(id: id, label: label, color: b["color"] as? String ?? "", kind: kind, obs: obsBinding(b),
                              mic: strictBool(b["mic"]) ?? false)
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
        case "busy": return "Ocupado: espera a que termine lo anterior"
        case "obs_off": return "OBS no está configurado en el equipo"
        case "obs_disconnected": return "OBS desconectado"
        case "obs_timeout": return "OBS no respondió"
        case "obs_failed": return "OBS rechazó la acción"
        case "scene_not_found": return "Esa escena ya no existe en OBS"
        case "input_not_found": return "No se encontró el micrófono en OBS"
        case "not_recording": return "No se está grabando"
        case "cancelled": return "Cancelada"
        case "no_mic": return "El equipo no tiene micrófono"
        case "mic_failed": return "No se pudo cambiar el micrófono"
        case "mic_timeout": return "El micrófono no respondió"
        case "mic_unsupported": return "Ese equipo no permite silenciar el micrófono"
        default: return "Error"
        }
    }
}

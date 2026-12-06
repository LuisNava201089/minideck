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
    /// Nombre del ícono (ver `Icons.path(named:)`); nil con un servidor anterior.
    let icon: String?
    /// sha256 de la imagen real del botón (`iconImage`); nil sin imagen o con un hash mal formado.
    let iconImage: String?

    init(id: String, label: String, color: String, kind: Kind = .action, obs: ObsBinding? = nil, mic: Bool = false,
         icon: String? = nil, iconImage: String? = nil) {
        self.id = id
        self.label = label
        self.color = color
        self.kind = kind
        self.obs = obs
        self.mic = mic
        self.icon = icon
        self.iconImage = iconImage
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

/// Un monitor del equipo que se puede espejar (mensaje screenList).
struct ScreenMonitor: Equatable {
    /// El índice que se manda en `screen start`.
    let index: Int
    let name: String
    let width: Int
    let height: Int
}

/// Cómo viaja la imagen del espejo.
enum ScreenCodec: String, Equatable {
    case jpeg
    case h264
}

/// Lo que se pide con `screen start` para recibir H.264: la caja máxima de la
/// imagen (el servidor respeta el aspecto del monitor) y, si se quiere, los fps.
struct ScreenVideoRequest: Equatable {
    let width: Int
    let height: Int
    var fps: Int?

    init(width: Int, height: Int, fps: Int? = nil) {
        self.width = width
        self.height = height
        self.fps = fps
    }
}

/// Estado del espejo de pantalla para esta conexión (mensaje screenState).
struct ScreenState: Equatable {
    var active: Bool
    var monitor: Int?
    /// Tamaño de la imagen que llega; 0 hasta el primer cuadro.
    var width: Int
    var height: Int
    var fps: Int
    /// Código de error del servidor (o local, como `offline`).
    var error: String?
    /// Un servidor anterior no lo manda: JPEG.
    var codec: ScreenCodec = .jpeg
    /// kbit/s del H.264; 0 con JPEG.
    var bitrate: Int = 0
    /// Se pidió H.264 y el servidor manda JPEG: el motivo (`h264_unavailable`, `h264_stalled`).
    var fallback: String?

    static func inactive(error: String? = nil) -> ScreenState {
        return ScreenState(active: false, monitor: nil, width: 0, height: 0, fps: 0, error: error)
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
    /// En una escena de una carpeta obs-scenes, `id` es `Messages.sceneKey`.
    case result(id: String?, ok: Bool, error: String?)
    case obsState(ObsState)
    /// Mute del micrófono del equipo; nil = no se sabe.
    case micState(muted: Bool?)
    /// Monitores disponibles; `error` si no se pudieron listar.
    case screenList(monitors: [ScreenMonitor], error: String?)
    case screenState(ScreenState)
    /// `serverTime`: reloj del servidor en ms (el mismo de los frames de video); nil con un servidor anterior.
    case pong(serverTime: Int?)
    /// `detail` aclara algunos errores (p. ej. `pairing_off`).
    case error(String, detail: String?)
    /// Respuesta a `pair`: el token para guardar en el Keychain. Nunca se loguea.
    case paired(token: String, host: String)
    /// Respuesta a un pedido de imagen: `png` sin validar, o `error`. `hash` nil si venía mal formado.
    case iconImage(hash: String?, png: Data?, error: String?)
    case metrics(HostMetrics)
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
    /// Topes para lo que llega en screenList / screenState.
    static let maxMonitors = 16
    static let maxMonitorName = 64
    static let maxScreenSide = 16_384
    static let maxBitrateKbps = 1_000_000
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

    /// Tope del base64 de una imagen: 256 KB de PNG son ~342 KB en base64.
    static let maxIconBase64 = 360_000

    static func iconImage(hash: String) -> [String: Any] {
        return ["type": "iconImage", "hash": hash]
    }

    static let metricsSubscribe: [String: Any] = ["type": "metrics_subscribe"]
    static let metricsUnsubscribe: [String: Any] = ["type": "metrics_unsubscribe"]

    /// Pide el espejo de un monitor. Sin `video` llega en JPEG, y fps y calidad
    /// los decide el servidor; con `video`, en H.264 dentro de esa caja.
    static func screenStart(monitor: Int, video: ScreenVideoRequest? = nil) -> [String: Any] {
        var message: [String: Any] = ["type": "screen", "action": "start", "monitor": monitor]
        if let video = video {
            message["codec"] = ScreenCodec.h264.rawValue
            message["width"] = video.width
            message["height"] = video.height
            if let fps = video.fps { message["fps"] = fps }
        }
        return message
    }

    /// El decodificador perdió el hilo: el servidor no manda nada más hasta el próximo keyframe.
    static let screenResync: [String: Any] = ["type": "screen", "action": "resync"]

    static let screenStop: [String: Any] = ["type": "screen", "action": "stop"]

    /// `refresh`: el servidor vuelve a sondear los monitores (tarda ~1 s por monitor).
    static func screenList(refresh: Bool) -> [String: Any] {
        return ["type": "screen", "action": "list", "refresh": refresh]
    }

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
        case "screenList":
            return .screenList(monitors: monitors(in: dict), error: dict["error"] as? String)
        case "screenState":
            return .screenState(screenState(in: dict))
        case "pong":
            return .pong(serverTime: int(dict["t"], in: 0...Int(UInt32.max)))
        case "error":
            return .error(dict["error"] as? String ?? "", detail: dict["detail"] as? String)
        case "paired":
            return .paired(token: dict["token"] as? String ?? "", host: dict["host"] as? String ?? "")
        case "iconImage":
            return iconImageResponse(in: dict)
        case "metrics":
            return .metrics(HostMetrics.parse(dict))
        default:
            return .unknown(type)
        }
    }

    /// Respuesta a `iconImage`. El base64 se decodifica solo si cabe en el tope
    /// (una respuesta gigante se rechaza sin tocarlo); el PNG se valida después,
    /// fuera de la conexión. Un hash mal formado llega como nil.
    private static func iconImageResponse(in dict: [String: Any]) -> ServerMessage {
        let hash = (dict["hash"] as? String).flatMap { IconHash.isValid($0) ? $0 : nil }
        if let error = dict["error"] as? String {
            return .iconImage(hash: hash, png: nil, error: String(error.prefix(32)))
        }
        guard let base64 = dict["png"] as? String else {
            return .iconImage(hash: hash, png: nil, error: "bad_response")
        }
        guard base64.utf8.count <= maxIconBase64 else {
            return .iconImage(hash: hash, png: nil, error: "too_large")
        }
        guard let png = Data(base64Encoded: base64) else {
            return .iconImage(hash: hash, png: nil, error: "bad_png")
        }
        return .iconImage(hash: hash, png: png, error: nil)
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

    /// Entero de JSON dentro de un rango; un Bool o un decimal no cuentan.
    private static func int(_ value: Any?, in range: ClosedRange<Int>) -> Int? {
        guard let number = value as? NSNumber, strictBool(value) == nil,
              let exact = Int(exactly: number.doubleValue), range.contains(exact) else { return nil }
        return exact
    }

    /// Monitores con índice repetido, fuera de rango o sin nombre se descartan.
    private static func monitors(in dict: [String: Any]) -> [ScreenMonitor] {
        var seen = Set<Int>()
        var list: [ScreenMonitor] = []
        for item in dict["monitors"] as? [Any] ?? [] {
            guard list.count < maxMonitors,
                  let m = item as? [String: Any],
                  let index = int(m["index"], in: 0...(maxMonitors - 1)),
                  let name = m["name"] as? String, !name.isEmpty,
                  seen.insert(index).inserted else { continue }
            list.append(ScreenMonitor(index: index, name: String(name.prefix(maxMonitorName)),
                                      width: int(m["width"], in: 0...maxScreenSide) ?? 0,
                                      height: int(m["height"], in: 0...maxScreenSide) ?? 0))
        }
        return list
    }

    /// Campos que faltan o vienen mal se toman como "apagado"; nunca falla.
    private static func screenState(in dict: [String: Any]) -> ScreenState {
        return ScreenState(active: strictBool(dict["active"]) ?? false,
                           monitor: int(dict["monitor"], in: 0...(maxMonitors - 1)),
                           width: int(dict["width"], in: 0...maxScreenSide) ?? 0,
                           height: int(dict["height"], in: 0...maxScreenSide) ?? 0,
                           fps: int(dict["fps"], in: 0...240) ?? 0,
                           error: dict["error"] as? String,
                           codec: (dict["codec"] as? String).flatMap { ScreenCodec(rawValue: $0) } ?? .jpeg,
                           bitrate: int(dict["bitrate"], in: 0...maxBitrateKbps) ?? 0,
                           fallback: (dict["fallback"] as? String).map { String($0.prefix(maxMonitorName)) })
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
                              mic: strictBool(b["mic"]) ?? false, icon: b["icon"] as? String,
                              iconImage: (b["iconImage"] as? String).flatMap { IconHash.isValid($0) ? $0 : nil })
        }
    }

    /// Texto legible para los errores del espejo de pantalla.
    static func screenErrorText(_ code: String?) -> String {
        switch code {
        case "screen_disabled": return "El espejo de pantalla está deshabilitado en el equipo"
        case "screen_unsupported": return "Ese equipo todavía no permite espejar la pantalla"
        case "ffmpeg_missing": return "Falta ffmpeg en el equipo"
        case "capture_failed": return "La captura se detuvo en el equipo. Toca Iniciar para reintentar"
        case "capture_stopped": return "El servidor se está cerrando"
        case "no_monitor": return "Ese monitor ya no existe. Toca Actualizar monitores"
        case "bad_request": return "Petición inválida"
        case "offline": return "Sin conexión"
        default: return "No se pudo espejar la pantalla"
        }
    }

    /// Por qué el servidor manda JPEG aunque se pidió H.264.
    static func screenFallbackText(_ code: String?) -> String {
        switch code {
        case "h264_unavailable": return "El equipo no pudo codificar H.264 (NVENC ocupado o ausente): se usa JPEG"
        case "h264_stalled": return "El codificador H.264 del equipo se trabó: se usa JPEG"
        default: return "El equipo no pudo mandar H.264: se usa JPEG"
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

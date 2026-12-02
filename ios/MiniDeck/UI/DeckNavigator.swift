import Foundation

/// Qué perfil y qué carpeta se están viendo. Sin UIKit, para poder probarlo solo.
struct DeckNavigator {
    private(set) var profiles: [DeckProfile] = []
    private(set) var profileIndex = 0
    /// Ids de las carpetas abiertas, de afuera hacia adentro.
    private(set) var path: [String] = []
    /// Escenas de OBS: el contenido de las carpetas obs-scenes.
    private(set) var scenes: [String] = []

    var profileID: String? {
        return profiles.indices.contains(profileIndex) ? profiles[profileIndex].id : nil
    }

    var visible: [DeckButton] {
        return walk().buttons
    }

    /// Nombre de la carpeta abierta; nil en la raíz del perfil.
    var folderTitle: String? {
        return walk().title
    }

    /// true si se está viendo una carpeta de escenas.
    var insideScenes: Bool {
        return walk().scenesFolder != nil
    }

    /// true si el perfil elegido tiene algún botón de OBS (para el aviso "OBS desconectado").
    var profileUsesObs: Bool {
        guard profiles.indices.contains(profileIndex) else { return false }
        return profiles[profileIndex].buttons.contains { $0.usesObs }
    }

    /// Las escenas como botones de la carpeta `folder`. El id es la clave de escena.
    private func sceneButtons(in folder: DeckButton) -> [DeckButton] {
        return scenes.map {
            DeckButton(id: Messages.sceneKey(folder: folder.id, scene: $0), label: $0, color: folder.color,
                       obs: .scene($0))
        }
    }

    /// Recorre `path`. Se detiene en la última carpeta que sigue existiendo.
    private func walk() -> (buttons: [DeckButton], title: String?, depth: Int, scenesFolder: DeckButton?) {
        guard profiles.indices.contains(profileIndex) else { return ([], nil, 0, nil) }
        var buttons = profiles[profileIndex].buttons
        var title: String?
        var depth = 0
        var scenesFolder: DeckButton?
        for id in path {
            guard let folder = buttons.first(where: { $0.id == id }) else { break }
            switch folder.kind {
            case .folder(let children):
                buttons = children
            case .obsScenes:
                buttons = sceneButtons(in: folder)
                scenesFolder = folder
            default:
                return (buttons, title, depth, scenesFolder)
            }
            title = folder.label
            depth += 1
        }
        return (buttons, title, depth, scenesFolder)
    }

    /// Botones nuevos del servidor. Conserva perfil y carpeta si todavía existen
    /// (una reconexión no debe sacar a nadie de donde estaba). `preferred` es el
    /// último perfil elegido, para cuando todavía no se mostraba ninguno.
    mutating func update(_ newProfiles: [DeckProfile], preferred: String?) {
        let wanted = profileID ?? preferred
        let previous = profileID
        profiles = newProfiles
        profileIndex = newProfiles.firstIndex { $0.id == wanted } ?? 0
        if previous != profileID { path = [] }
        path = Array(path.prefix(walk().depth))
    }

    /// Escenas nuevas de OBS. Dentro de una carpeta de escenas la lista se
    /// rehace entera (no se reusa ningún índice viejo). true si cambió lo visible.
    @discardableResult
    mutating func updateScenes(_ newScenes: [String]) -> Bool {
        guard newScenes != scenes else { return false }
        scenes = newScenes
        return insideScenes
    }

    mutating func reset() {
        profiles = []
        profileIndex = 0
        path = []
        scenes = []
    }

    /// false si el índice no existe o ya era el elegido.
    @discardableResult
    mutating func selectProfile(at index: Int) -> Bool {
        guard profiles.indices.contains(index), index != profileIndex else { return false }
        profileIndex = index
        path = []
        return true
    }

    @discardableResult
    mutating func enter(folder id: String) -> Bool {
        guard let button = visible.first(where: { $0.id == id }), button.opensGroup else { return false }
        path.append(id)
        return true
    }

    mutating func back() {
        if !path.isEmpty { path.removeLast() }
    }

    /// Busca en todos los perfiles y carpetas (también las escenas).
    func button(id: String) -> DeckButton? {
        if let key = Messages.splitSceneKey(id) {
            return DeckButton(id: id, label: key.scene, color: "", obs: .scene(key.scene))
        }
        func find(_ list: [DeckButton]) -> DeckButton? {
            for button in list {
                if button.id == id { return button }
                if case .folder(let children) = button.kind, let found = find(children) { return found }
            }
            return nil
        }
        return find(profiles.flatMap { $0.buttons })
    }
}

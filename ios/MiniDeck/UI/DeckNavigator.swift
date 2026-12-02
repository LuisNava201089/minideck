import Foundation

/// Qué perfil y qué carpeta se están viendo. Sin UIKit, para poder probarlo solo.
struct DeckNavigator {
    private(set) var profiles: [DeckProfile] = []
    private(set) var profileIndex = 0
    /// Ids de las carpetas abiertas, de afuera hacia adentro.
    private(set) var path: [String] = []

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

    /// Recorre `path`. Se detiene en la última carpeta que sigue existiendo.
    private func walk() -> (buttons: [DeckButton], title: String?, depth: Int) {
        guard profiles.indices.contains(profileIndex) else { return ([], nil, 0) }
        var buttons = profiles[profileIndex].buttons
        var title: String?
        var depth = 0
        for id in path {
            guard let folder = buttons.first(where: { $0.id == id }),
                  case .folder(let children) = folder.kind else { break }
            buttons = children
            title = folder.label
            depth += 1
        }
        return (buttons, title, depth)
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

    mutating func reset() {
        profiles = []
        profileIndex = 0
        path = []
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
        guard let button = visible.first(where: { $0.id == id }), case .folder = button.kind else { return false }
        path.append(id)
        return true
    }

    mutating func back() {
        if !path.isEmpty { path.removeLast() }
    }

    /// Busca en todos los perfiles y carpetas.
    func button(id: String) -> DeckButton? {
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

import Foundation

/// Cómo se ve un botón de OBS según el estado. Sin UIKit, para probarlo solo.
struct ObsLook: Equatable {
    /// Fondo rojo de "al aire" (transmitiendo o grabando).
    var live = false
    /// Borde marcado (escena actual, grabación en pausa).
    var marked = false
    /// Título tachado (micro muteado).
    var struck = false
    /// Segunda línea del botón.
    var badge: String?

    static let plain = ObsLook()

    /// Botón de micrófono: rojo solo si se sabe que está silenciado.
    static func mic(muted: Bool?) -> ObsLook {
        return muted == true ? ObsLook(live: true, badge: "MIC OFF") : .plain
    }

    /// Sin estado o con OBS desconectado, ningún botón muestra estado viejo.
    static func make(_ binding: ObsBinding?, state: ObsState?) -> ObsLook {
        guard let binding = binding, let state = state, state.connected else { return .plain }
        switch binding {
        case .stream:
            return state.streaming ? ObsLook(live: true, badge: "EN VIVO") : .plain
        case .record:
            guard state.recording else { return .plain }
            return ObsLook(live: true, badge: state.paused ? "REC · PAUSA" : "REC")
        case .pause:
            return state.recording && state.paused ? ObsLook(marked: true, badge: "EN PAUSA") : .plain
        case .scene(let name):
            return state.scene == name ? ObsLook(marked: true, badge: "● En programa") : .plain
        case .mute(let input):
            return state.muted[input] == true ? ObsLook(struck: true, badge: "MUTEADO") : .plain
        }
    }
}

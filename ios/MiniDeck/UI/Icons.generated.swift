// GENERADO por scripts/gen-icons.mjs a partir de icons/. NO EDITAR A MANO.
// Para actualizarlo: node scripts/gen-icons.mjs
// Íconos de lucide-static 1.87.0; licencia en icons/LICENSE.
import UIKit

/// Trazados de los íconos en un espacio de 24×24, para dibujar solo con trazo
/// (grosor 2, extremos y uniones redondos).
enum Icons {
    /// El trazado de `name`; el genérico si es desconocido o no viene. Cada llamada devuelve uno nuevo.
    static func path(named name: String?) -> UIBezierPath {
        guard let name = name, let build = builders[name] else { return generic() }
        return build()
    }

    static let builders: [String: () -> UIBezierPath] = [
        "volume-2": icon_volume_2,
        "volume-1": icon_volume_1,
        "volume-x": icon_volume_x,
        "play": icon_play,
        "pause": icon_pause,
        "skip-forward": icon_skip_forward,
        "skip-back": icon_skip_back,
        "copy": icon_copy,
        "clipboard-paste": icon_clipboard_paste,
        "mic": icon_mic,
        "mic-off": icon_mic_off,
        "folder": icon_folder,
        "terminal": icon_terminal,
        "square-terminal": icon_square_terminal,
        "shield": icon_shield,
        "globe": icon_globe,
        "external-link": icon_external_link,
        "mail": icon_mail,
        "video": icon_video,
        "circle-dot": icon_circle_dot,
        "radio": icon_radio,
        "clapperboard": icon_clapperboard,
        "gamepad-2": icon_gamepad_2,
        "code": icon_code,
        "zap": icon_zap,
        "pencil": icon_pencil,
        "grid-3x3": icon_grid_3x3,
        "cpu": icon_cpu,
        "users": icon_users,
        "monitor": icon_monitor,
        "activity": icon_activity,
        "keyboard": icon_keyboard,
        "type": icon_type,
        "layers": icon_layers,
        "app-window": icon_app_window,
        "music": icon_music,
        "star": icon_star,
        "heart": icon_heart,
        "house": icon_house,
        "settings": icon_settings,
        "bell": icon_bell,
        "camera": icon_camera,
        "search": icon_search,
        "lock": icon_lock,
        "power": icon_power,
        "sun": icon_sun,
        "moon": icon_moon,
    ]

    static func generic() -> UIBezierPath {
        return genericShape()
    }

    private static func genericShape() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 7, y: 3))
        p.addLine(to: CGPoint(x: 17, y: 3))
        p.addCurve(to: CGPoint(x: 21, y: 7), controlPoint1: CGPoint(x: 19.2091, y: 3), controlPoint2: CGPoint(x: 21, y: 4.7909))
        p.addLine(to: CGPoint(x: 21, y: 17))
        p.addCurve(to: CGPoint(x: 17, y: 21), controlPoint1: CGPoint(x: 21, y: 19.2091), controlPoint2: CGPoint(x: 19.2091, y: 21))
        p.addLine(to: CGPoint(x: 7, y: 21))
        p.addCurve(to: CGPoint(x: 3, y: 17), controlPoint1: CGPoint(x: 4.7909, y: 21), controlPoint2: CGPoint(x: 3, y: 19.2091))
        p.addLine(to: CGPoint(x: 3, y: 7))
        p.addCurve(to: CGPoint(x: 7, y: 3), controlPoint1: CGPoint(x: 3, y: 4.7909), controlPoint2: CGPoint(x: 4.7909, y: 3))
        p.close()
        p.move(to: CGPoint(x: 14, y: 12))
        p.addCurve(to: CGPoint(x: 12, y: 14), controlPoint1: CGPoint(x: 14, y: 13.1046), controlPoint2: CGPoint(x: 13.1046, y: 14))
        p.addCurve(to: CGPoint(x: 10, y: 12), controlPoint1: CGPoint(x: 10.8954, y: 14), controlPoint2: CGPoint(x: 10, y: 13.1046))
        p.addCurve(to: CGPoint(x: 12, y: 10), controlPoint1: CGPoint(x: 10, y: 10.8954), controlPoint2: CGPoint(x: 10.8954, y: 10))
        p.addCurve(to: CGPoint(x: 14, y: 12), controlPoint1: CGPoint(x: 13.1046, y: 10), controlPoint2: CGPoint(x: 14, y: 10.8954))
        p.close()
        return p
    }

    private static func icon_volume_2() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 11, y: 4.702))
        p.addCurve(to: CGPoint(x: 10.5647, y: 4.0516), controlPoint1: CGPoint(x: 10.9996, y: 4.4172), controlPoint2: CGPoint(x: 10.8278, y: 4.1606))
        p.addCurve(to: CGPoint(x: 9.797, y: 4.204), controlPoint1: CGPoint(x: 10.3015, y: 3.9427), controlPoint2: CGPoint(x: 9.9986, y: 4.0028))
        p.addLine(to: CGPoint(x: 6.413, y: 7.587))
        p.addCurve(to: CGPoint(x: 5.416, y: 8), controlPoint1: CGPoint(x: 6.1492, y: 7.8524), controlPoint2: CGPoint(x: 5.7902, y: 8.0011))
        p.addLine(to: CGPoint(x: 3, y: 8))
        p.addCurve(to: CGPoint(x: 2, y: 9), controlPoint1: CGPoint(x: 2.4477, y: 8), controlPoint2: CGPoint(x: 2, y: 8.4477))
        p.addLine(to: CGPoint(x: 2, y: 15))
        p.addCurve(to: CGPoint(x: 3, y: 16), controlPoint1: CGPoint(x: 2, y: 15.5523), controlPoint2: CGPoint(x: 2.4477, y: 16))
        p.addLine(to: CGPoint(x: 5.416, y: 16))
        p.addCurve(to: CGPoint(x: 6.413, y: 16.413), controlPoint1: CGPoint(x: 5.7902, y: 15.9989), controlPoint2: CGPoint(x: 6.1492, y: 16.1476))
        p.addLine(to: CGPoint(x: 9.796, y: 19.797))
        p.addCurve(to: CGPoint(x: 10.5649, y: 19.9503), controlPoint1: CGPoint(x: 9.9976, y: 19.999), controlPoint2: CGPoint(x: 10.3012, y: 20.0596))
        p.addCurve(to: CGPoint(x: 11, y: 19.298), controlPoint1: CGPoint(x: 10.8286, y: 19.841), controlPoint2: CGPoint(x: 11.0004, y: 19.5835))
        p.close()
        p.move(to: CGPoint(x: 16, y: 9))
        p.addCurve(to: CGPoint(x: 16, y: 15), controlPoint1: CGPoint(x: 17.3333, y: 10.7778), controlPoint2: CGPoint(x: 17.3333, y: 13.2222))
        p.move(to: CGPoint(x: 19.364, y: 18.364))
        p.addCurve(to: CGPoint(x: 22.0001, y: 12), controlPoint1: CGPoint(x: 21.0519, y: 16.6762), controlPoint2: CGPoint(x: 22.0001, y: 14.387))
        p.addCurve(to: CGPoint(x: 19.364, y: 5.636), controlPoint1: CGPoint(x: 22.0001, y: 9.613), controlPoint2: CGPoint(x: 21.0519, y: 7.3238))
        return p
    }

    private static func icon_volume_1() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 11, y: 4.702))
        p.addCurve(to: CGPoint(x: 10.5647, y: 4.0516), controlPoint1: CGPoint(x: 10.9996, y: 4.4172), controlPoint2: CGPoint(x: 10.8278, y: 4.1606))
        p.addCurve(to: CGPoint(x: 9.797, y: 4.204), controlPoint1: CGPoint(x: 10.3015, y: 3.9427), controlPoint2: CGPoint(x: 9.9986, y: 4.0028))
        p.addLine(to: CGPoint(x: 6.413, y: 7.587))
        p.addCurve(to: CGPoint(x: 5.416, y: 8), controlPoint1: CGPoint(x: 6.1492, y: 7.8524), controlPoint2: CGPoint(x: 5.7902, y: 8.0011))
        p.addLine(to: CGPoint(x: 3, y: 8))
        p.addCurve(to: CGPoint(x: 2, y: 9), controlPoint1: CGPoint(x: 2.4477, y: 8), controlPoint2: CGPoint(x: 2, y: 8.4477))
        p.addLine(to: CGPoint(x: 2, y: 15))
        p.addCurve(to: CGPoint(x: 3, y: 16), controlPoint1: CGPoint(x: 2, y: 15.5523), controlPoint2: CGPoint(x: 2.4477, y: 16))
        p.addLine(to: CGPoint(x: 5.416, y: 16))
        p.addCurve(to: CGPoint(x: 6.413, y: 16.413), controlPoint1: CGPoint(x: 5.7902, y: 15.9989), controlPoint2: CGPoint(x: 6.1492, y: 16.1476))
        p.addLine(to: CGPoint(x: 9.796, y: 19.797))
        p.addCurve(to: CGPoint(x: 10.5649, y: 19.9503), controlPoint1: CGPoint(x: 9.9976, y: 19.999), controlPoint2: CGPoint(x: 10.3012, y: 20.0596))
        p.addCurve(to: CGPoint(x: 11, y: 19.298), controlPoint1: CGPoint(x: 10.8286, y: 19.841), controlPoint2: CGPoint(x: 11.0004, y: 19.5835))
        p.close()
        p.move(to: CGPoint(x: 16, y: 9))
        p.addCurve(to: CGPoint(x: 16, y: 15), controlPoint1: CGPoint(x: 17.3333, y: 10.7778), controlPoint2: CGPoint(x: 17.3333, y: 13.2222))
        return p
    }

    private static func icon_volume_x() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 11, y: 4.702))
        p.addCurve(to: CGPoint(x: 10.5678, y: 4.044), controlPoint1: CGPoint(x: 11.0046, y: 4.4147), controlPoint2: CGPoint(x: 10.8333, y: 4.1538))
        p.addCurve(to: CGPoint(x: 9.797, y: 4.204), controlPoint1: CGPoint(x: 10.3024, y: 3.9341), controlPoint2: CGPoint(x: 9.9968, y: 3.9975))
        p.addLine(to: CGPoint(x: 6.413, y: 7.587))
        p.addCurve(to: CGPoint(x: 5.416, y: 8), controlPoint1: CGPoint(x: 6.1492, y: 7.8524), controlPoint2: CGPoint(x: 5.7902, y: 8.0011))
        p.addLine(to: CGPoint(x: 3, y: 8))
        p.addCurve(to: CGPoint(x: 2, y: 9), controlPoint1: CGPoint(x: 2.4477, y: 8), controlPoint2: CGPoint(x: 2, y: 8.4477))
        p.addLine(to: CGPoint(x: 2, y: 15))
        p.addCurve(to: CGPoint(x: 3, y: 16), controlPoint1: CGPoint(x: 2, y: 15.5523), controlPoint2: CGPoint(x: 2.4477, y: 16))
        p.addLine(to: CGPoint(x: 5.416, y: 16))
        p.addCurve(to: CGPoint(x: 6.413, y: 16.413), controlPoint1: CGPoint(x: 5.7902, y: 15.9989), controlPoint2: CGPoint(x: 6.1492, y: 16.1476))
        p.addLine(to: CGPoint(x: 9.796, y: 19.797))
        p.addCurve(to: CGPoint(x: 10.5681, y: 19.958), controlPoint1: CGPoint(x: 9.9958, y: 20.0044), controlPoint2: CGPoint(x: 10.3021, y: 20.0683))
        p.addCurve(to: CGPoint(x: 11, y: 19.298), controlPoint1: CGPoint(x: 10.8341, y: 19.8478), controlPoint2: CGPoint(x: 11.0055, y: 19.5859))
        p.close()
        p.move(to: CGPoint(x: 16.5, y: 14.5))
        p.addLine(to: CGPoint(x: 21.5, y: 9.5))
        p.move(to: CGPoint(x: 16.5, y: 9.5))
        p.addLine(to: CGPoint(x: 21.5, y: 14.5))
        return p
    }

    private static func icon_play() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 5, y: 5))
        p.addCurve(to: CGPoint(x: 6.0038, y: 3.2652), controlPoint1: CGPoint(x: 4.9998, y: 4.2837), controlPoint2: CGPoint(x: 5.3827, y: 3.622))
        p.addCurve(to: CGPoint(x: 8.008, y: 3.272), controlPoint1: CGPoint(x: 6.6248, y: 2.9084), controlPoint2: CGPoint(x: 7.3893, y: 2.911))
        p.addLine(to: CGPoint(x: 20.005, y: 10.27))
        p.addCurve(to: CGPoint(x: 21.0012, y: 11.9981), controlPoint1: CGPoint(x: 20.6211, y: 10.6275), controlPoint2: CGPoint(x: 21.0006, y: 11.2858))
        p.addCurve(to: CGPoint(x: 20.008, y: 13.728), controlPoint1: CGPoint(x: 21.0019, y: 12.7105), controlPoint2: CGPoint(x: 20.6235, y: 13.3694))
        p.addLine(to: CGPoint(x: 8.008, y: 20.728))
        p.addCurve(to: CGPoint(x: 6.0038, y: 20.7348), controlPoint1: CGPoint(x: 7.3893, y: 21.089), controlPoint2: CGPoint(x: 6.6248, y: 21.0916))
        p.addCurve(to: CGPoint(x: 5, y: 19), controlPoint1: CGPoint(x: 5.3827, y: 20.378), controlPoint2: CGPoint(x: 4.9998, y: 19.7163))
        p.close()
        return p
    }

    private static func icon_pause() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 15, y: 3))
        p.addLine(to: CGPoint(x: 18, y: 3))
        p.addCurve(to: CGPoint(x: 19, y: 4), controlPoint1: CGPoint(x: 18.5523, y: 3), controlPoint2: CGPoint(x: 19, y: 3.4477))
        p.addLine(to: CGPoint(x: 19, y: 20))
        p.addCurve(to: CGPoint(x: 18, y: 21), controlPoint1: CGPoint(x: 19, y: 20.5523), controlPoint2: CGPoint(x: 18.5523, y: 21))
        p.addLine(to: CGPoint(x: 15, y: 21))
        p.addCurve(to: CGPoint(x: 14, y: 20), controlPoint1: CGPoint(x: 14.4477, y: 21), controlPoint2: CGPoint(x: 14, y: 20.5523))
        p.addLine(to: CGPoint(x: 14, y: 4))
        p.addCurve(to: CGPoint(x: 15, y: 3), controlPoint1: CGPoint(x: 14, y: 3.4477), controlPoint2: CGPoint(x: 14.4477, y: 3))
        p.close()
        p.move(to: CGPoint(x: 6, y: 3))
        p.addLine(to: CGPoint(x: 9, y: 3))
        p.addCurve(to: CGPoint(x: 10, y: 4), controlPoint1: CGPoint(x: 9.5523, y: 3), controlPoint2: CGPoint(x: 10, y: 3.4477))
        p.addLine(to: CGPoint(x: 10, y: 20))
        p.addCurve(to: CGPoint(x: 9, y: 21), controlPoint1: CGPoint(x: 10, y: 20.5523), controlPoint2: CGPoint(x: 9.5523, y: 21))
        p.addLine(to: CGPoint(x: 6, y: 21))
        p.addCurve(to: CGPoint(x: 5, y: 20), controlPoint1: CGPoint(x: 5.4477, y: 21), controlPoint2: CGPoint(x: 5, y: 20.5523))
        p.addLine(to: CGPoint(x: 5, y: 4))
        p.addCurve(to: CGPoint(x: 6, y: 3), controlPoint1: CGPoint(x: 5, y: 3.4477), controlPoint2: CGPoint(x: 5.4477, y: 3))
        p.close()
        return p
    }

    private static func icon_skip_forward() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 21, y: 4))
        p.addLine(to: CGPoint(x: 21, y: 20))
        p.move(to: CGPoint(x: 6.029, y: 4.285))
        p.addCurve(to: CGPoint(x: 4.0146, y: 4.2596), controlPoint1: CGPoint(x: 5.4111, y: 3.9143), controlPoint2: CGPoint(x: 4.6416, y: 3.9046))
        p.addCurve(to: CGPoint(x: 3, y: 6), controlPoint1: CGPoint(x: 3.3876, y: 4.6146), controlPoint2: CGPoint(x: 3, y: 5.2795))
        p.addLine(to: CGPoint(x: 3, y: 18))
        p.addCurve(to: CGPoint(x: 4.0146, y: 19.7404), controlPoint1: CGPoint(x: 3, y: 18.7205), controlPoint2: CGPoint(x: 3.3876, y: 19.3854))
        p.addCurve(to: CGPoint(x: 6.029, y: 19.715), controlPoint1: CGPoint(x: 4.6416, y: 20.0954), controlPoint2: CGPoint(x: 5.4111, y: 20.0857))
        p.addLine(to: CGPoint(x: 16.026, y: 13.717))
        p.addCurve(to: CGPoint(x: 17.0002, y: 12.0019), controlPoint1: CGPoint(x: 16.6297, y: 13.3563), controlPoint2: CGPoint(x: 16.9996, y: 12.7051))
        p.addCurve(to: CGPoint(x: 16.029, y: 10.285), controlPoint1: CGPoint(x: 17.0008, y: 11.2986), controlPoint2: CGPoint(x: 16.6321, y: 10.6467))
        p.close()
        return p
    }

    private static func icon_skip_back() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 17.971, y: 4.285))
        p.addCurve(to: CGPoint(x: 19.9854, y: 4.2596), controlPoint1: CGPoint(x: 18.5889, y: 3.9143), controlPoint2: CGPoint(x: 19.3584, y: 3.9046))
        p.addCurve(to: CGPoint(x: 21, y: 6), controlPoint1: CGPoint(x: 20.6124, y: 4.6146), controlPoint2: CGPoint(x: 21, y: 5.2795))
        p.addLine(to: CGPoint(x: 21, y: 18))
        p.addCurve(to: CGPoint(x: 19.9854, y: 19.7404), controlPoint1: CGPoint(x: 21, y: 18.7205), controlPoint2: CGPoint(x: 20.6124, y: 19.3854))
        p.addCurve(to: CGPoint(x: 17.971, y: 19.715), controlPoint1: CGPoint(x: 19.3584, y: 20.0954), controlPoint2: CGPoint(x: 18.5889, y: 20.0857))
        p.addLine(to: CGPoint(x: 7.974, y: 13.717))
        p.addCurve(to: CGPoint(x: 6.9998, y: 12.0019), controlPoint1: CGPoint(x: 7.3703, y: 13.3563), controlPoint2: CGPoint(x: 7.0004, y: 12.7051))
        p.addCurve(to: CGPoint(x: 7.971, y: 10.285), controlPoint1: CGPoint(x: 6.9992, y: 11.2986), controlPoint2: CGPoint(x: 7.3679, y: 10.6467))
        p.close()
        p.move(to: CGPoint(x: 3, y: 20))
        p.addLine(to: CGPoint(x: 3, y: 4))
        return p
    }

    private static func icon_copy() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 10, y: 8))
        p.addLine(to: CGPoint(x: 20, y: 8))
        p.addCurve(to: CGPoint(x: 22, y: 10), controlPoint1: CGPoint(x: 21.1046, y: 8), controlPoint2: CGPoint(x: 22, y: 8.8954))
        p.addLine(to: CGPoint(x: 22, y: 20))
        p.addCurve(to: CGPoint(x: 20, y: 22), controlPoint1: CGPoint(x: 22, y: 21.1046), controlPoint2: CGPoint(x: 21.1046, y: 22))
        p.addLine(to: CGPoint(x: 10, y: 22))
        p.addCurve(to: CGPoint(x: 8, y: 20), controlPoint1: CGPoint(x: 8.8954, y: 22), controlPoint2: CGPoint(x: 8, y: 21.1046))
        p.addLine(to: CGPoint(x: 8, y: 10))
        p.addCurve(to: CGPoint(x: 10, y: 8), controlPoint1: CGPoint(x: 8, y: 8.8954), controlPoint2: CGPoint(x: 8.8954, y: 8))
        p.close()
        p.move(to: CGPoint(x: 4, y: 16))
        p.addCurve(to: CGPoint(x: 2, y: 14), controlPoint1: CGPoint(x: 2.9, y: 16), controlPoint2: CGPoint(x: 2, y: 15.1))
        p.addLine(to: CGPoint(x: 2, y: 4))
        p.addCurve(to: CGPoint(x: 4, y: 2), controlPoint1: CGPoint(x: 2, y: 2.9), controlPoint2: CGPoint(x: 2.9, y: 2))
        p.addLine(to: CGPoint(x: 14, y: 2))
        p.addCurve(to: CGPoint(x: 16, y: 4), controlPoint1: CGPoint(x: 15.1, y: 2), controlPoint2: CGPoint(x: 16, y: 2.9))
        return p
    }

    private static func icon_clipboard_paste() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 12, y: 14))
        p.addLine(to: CGPoint(x: 20, y: 14))
        p.move(to: CGPoint(x: 16, y: 4))
        p.addLine(to: CGPoint(x: 18, y: 4))
        p.addCurve(to: CGPoint(x: 20, y: 6), controlPoint1: CGPoint(x: 19.1046, y: 4), controlPoint2: CGPoint(x: 20, y: 4.8954))
        p.addLine(to: CGPoint(x: 20, y: 8.37))
        p.move(to: CGPoint(x: 17, y: 17))
        p.addLine(to: CGPoint(x: 20, y: 14))
        p.addLine(to: CGPoint(x: 17, y: 11))
        p.move(to: CGPoint(x: 8, y: 4))
        p.addLine(to: CGPoint(x: 6, y: 4))
        p.addCurve(to: CGPoint(x: 4, y: 6), controlPoint1: CGPoint(x: 4.8954, y: 4), controlPoint2: CGPoint(x: 4, y: 4.8954))
        p.addLine(to: CGPoint(x: 4, y: 20))
        p.addCurve(to: CGPoint(x: 6, y: 22), controlPoint1: CGPoint(x: 4, y: 21.1046), controlPoint2: CGPoint(x: 4.8954, y: 22))
        p.addLine(to: CGPoint(x: 18, y: 22))
        p.addCurve(to: CGPoint(x: 20, y: 20), controlPoint1: CGPoint(x: 19.1046, y: 22), controlPoint2: CGPoint(x: 20, y: 21.1046))
        p.addLine(to: CGPoint(x: 20, y: 19.63))
        p.move(to: CGPoint(x: 9, y: 2))
        p.addLine(to: CGPoint(x: 15, y: 2))
        p.addCurve(to: CGPoint(x: 16, y: 3), controlPoint1: CGPoint(x: 15.5523, y: 2), controlPoint2: CGPoint(x: 16, y: 2.4477))
        p.addLine(to: CGPoint(x: 16, y: 5))
        p.addCurve(to: CGPoint(x: 15, y: 6), controlPoint1: CGPoint(x: 16, y: 5.5523), controlPoint2: CGPoint(x: 15.5523, y: 6))
        p.addLine(to: CGPoint(x: 9, y: 6))
        p.addCurve(to: CGPoint(x: 8, y: 5), controlPoint1: CGPoint(x: 8.4477, y: 6), controlPoint2: CGPoint(x: 8, y: 5.5523))
        p.addLine(to: CGPoint(x: 8, y: 3))
        p.addCurve(to: CGPoint(x: 9, y: 2), controlPoint1: CGPoint(x: 8, y: 2.4477), controlPoint2: CGPoint(x: 8.4477, y: 2))
        p.close()
        return p
    }

    private static func icon_mic() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 12, y: 19))
        p.addLine(to: CGPoint(x: 12, y: 22))
        p.move(to: CGPoint(x: 19, y: 10))
        p.addLine(to: CGPoint(x: 19, y: 12))
        p.addCurve(to: CGPoint(x: 12, y: 19), controlPoint1: CGPoint(x: 19, y: 15.866), controlPoint2: CGPoint(x: 15.866, y: 19))
        p.addCurve(to: CGPoint(x: 5, y: 12), controlPoint1: CGPoint(x: 8.134, y: 19), controlPoint2: CGPoint(x: 5, y: 15.866))
        p.addLine(to: CGPoint(x: 5, y: 10))
        p.move(to: CGPoint(x: 12, y: 2))
        p.addLine(to: CGPoint(x: 12, y: 2))
        p.addCurve(to: CGPoint(x: 15, y: 5), controlPoint1: CGPoint(x: 13.6569, y: 2), controlPoint2: CGPoint(x: 15, y: 3.3431))
        p.addLine(to: CGPoint(x: 15, y: 12))
        p.addCurve(to: CGPoint(x: 12, y: 15), controlPoint1: CGPoint(x: 15, y: 13.6569), controlPoint2: CGPoint(x: 13.6569, y: 15))
        p.addLine(to: CGPoint(x: 12, y: 15))
        p.addCurve(to: CGPoint(x: 9, y: 12), controlPoint1: CGPoint(x: 10.3431, y: 15), controlPoint2: CGPoint(x: 9, y: 13.6569))
        p.addLine(to: CGPoint(x: 9, y: 5))
        p.addCurve(to: CGPoint(x: 12, y: 2), controlPoint1: CGPoint(x: 9, y: 3.3431), controlPoint2: CGPoint(x: 10.3431, y: 2))
        p.close()
        return p
    }

    private static func icon_mic_off() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 12, y: 19))
        p.addLine(to: CGPoint(x: 12, y: 22))
        p.move(to: CGPoint(x: 15, y: 9.34))
        p.addLine(to: CGPoint(x: 15, y: 5))
        p.addCurve(to: CGPoint(x: 12.684, y: 2.0971), controlPoint1: CGPoint(x: 14.9916, y: 3.6134), controlPoint2: CGPoint(x: 14.0341, y: 2.4132))
        p.addCurve(to: CGPoint(x: 9.32, y: 3.67), controlPoint1: CGPoint(x: 11.3339, y: 1.781), controlPoint2: CGPoint(x: 9.9431, y: 2.4313))
        p.move(to: CGPoint(x: 16.95, y: 16.95))
        p.addCurve(to: CGPoint(x: 9.3211, y: 18.4676), controlPoint1: CGPoint(x: 14.948, y: 18.9522), controlPoint2: CGPoint(x: 11.937, y: 19.5512))
        p.addCurve(to: CGPoint(x: 5, y: 12), controlPoint1: CGPoint(x: 6.7053, y: 17.3841), controlPoint2: CGPoint(x: 4.9998, y: 14.8314))
        p.addLine(to: CGPoint(x: 5, y: 10))
        p.move(to: CGPoint(x: 18.89, y: 13.23))
        p.addCurve(to: CGPoint(x: 19, y: 12), controlPoint1: CGPoint(x: 18.9628, y: 12.824), controlPoint2: CGPoint(x: 18.9996, y: 12.4124))
        p.addLine(to: CGPoint(x: 19, y: 10))
        p.move(to: CGPoint(x: 2, y: 2))
        p.addLine(to: CGPoint(x: 22, y: 22))
        p.move(to: CGPoint(x: 9, y: 9))
        p.addLine(to: CGPoint(x: 9, y: 12))
        p.addCurve(to: CGPoint(x: 10.8523, y: 14.7691), controlPoint1: CGPoint(x: 9.0011, y: 13.2126), controlPoint2: CGPoint(x: 9.732, y: 14.3053))
        p.addCurve(to: CGPoint(x: 14.12, y: 14.12), controlPoint1: CGPoint(x: 11.9726, y: 15.233), controlPoint2: CGPoint(x: 13.2621, y: 14.9769))
        return p
    }

    private static func icon_folder() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 20, y: 20))
        p.addCurve(to: CGPoint(x: 22, y: 18), controlPoint1: CGPoint(x: 21.1046, y: 20), controlPoint2: CGPoint(x: 22, y: 19.1046))
        p.addLine(to: CGPoint(x: 22, y: 8))
        p.addCurve(to: CGPoint(x: 20, y: 6), controlPoint1: CGPoint(x: 22, y: 6.8954), controlPoint2: CGPoint(x: 21.1046, y: 6))
        p.addLine(to: CGPoint(x: 12.1, y: 6))
        p.addCurve(to: CGPoint(x: 10.41, y: 5.1), controlPoint1: CGPoint(x: 11.4203, y: 6.0067), controlPoint2: CGPoint(x: 10.7838, y: 5.6677))
        p.addLine(to: CGPoint(x: 9.6, y: 3.9))
        p.addCurve(to: CGPoint(x: 7.93, y: 3), controlPoint1: CGPoint(x: 9.2301, y: 3.3383), controlPoint2: CGPoint(x: 8.6026, y: 3.0001))
        p.addLine(to: CGPoint(x: 4, y: 3))
        p.addCurve(to: CGPoint(x: 2, y: 5), controlPoint1: CGPoint(x: 2.8954, y: 3), controlPoint2: CGPoint(x: 2, y: 3.8954))
        p.addLine(to: CGPoint(x: 2, y: 18))
        p.addCurve(to: CGPoint(x: 4, y: 20), controlPoint1: CGPoint(x: 2, y: 19.1046), controlPoint2: CGPoint(x: 2.8954, y: 20))
        p.close()
        return p
    }

    private static func icon_terminal() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 12, y: 19))
        p.addLine(to: CGPoint(x: 20, y: 19))
        p.move(to: CGPoint(x: 4, y: 17))
        p.addLine(to: CGPoint(x: 10, y: 11))
        p.addLine(to: CGPoint(x: 4, y: 5))
        return p
    }

    private static func icon_square_terminal() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 7, y: 11))
        p.addLine(to: CGPoint(x: 9, y: 9))
        p.addLine(to: CGPoint(x: 7, y: 7))
        p.move(to: CGPoint(x: 11, y: 13))
        p.addLine(to: CGPoint(x: 15, y: 13))
        p.move(to: CGPoint(x: 5, y: 3))
        p.addLine(to: CGPoint(x: 19, y: 3))
        p.addCurve(to: CGPoint(x: 21, y: 5), controlPoint1: CGPoint(x: 20.1046, y: 3), controlPoint2: CGPoint(x: 21, y: 3.8954))
        p.addLine(to: CGPoint(x: 21, y: 19))
        p.addCurve(to: CGPoint(x: 19, y: 21), controlPoint1: CGPoint(x: 21, y: 20.1046), controlPoint2: CGPoint(x: 20.1046, y: 21))
        p.addLine(to: CGPoint(x: 5, y: 21))
        p.addCurve(to: CGPoint(x: 3, y: 19), controlPoint1: CGPoint(x: 3.8954, y: 21), controlPoint2: CGPoint(x: 3, y: 20.1046))
        p.addLine(to: CGPoint(x: 3, y: 5))
        p.addCurve(to: CGPoint(x: 5, y: 3), controlPoint1: CGPoint(x: 3, y: 3.8954), controlPoint2: CGPoint(x: 3.8954, y: 3))
        p.close()
        return p
    }

    private static func icon_shield() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 20, y: 13))
        p.addCurve(to: CGPoint(x: 12.34, y: 21.95), controlPoint1: CGPoint(x: 20, y: 18), controlPoint2: CGPoint(x: 16.5, y: 20.5))
        p.addCurve(to: CGPoint(x: 11.67, y: 21.94), controlPoint1: CGPoint(x: 12.1222, y: 22.0238), controlPoint2: CGPoint(x: 11.8855, y: 22.0203))
        p.addCurve(to: CGPoint(x: 4, y: 13), controlPoint1: CGPoint(x: 7.5, y: 20.5), controlPoint2: CGPoint(x: 4, y: 18))
        p.addLine(to: CGPoint(x: 4, y: 6))
        p.addCurve(to: CGPoint(x: 5, y: 5), controlPoint1: CGPoint(x: 4, y: 5.4477), controlPoint2: CGPoint(x: 4.4477, y: 5))
        p.addCurve(to: CGPoint(x: 11.24, y: 2.28), controlPoint1: CGPoint(x: 7, y: 5), controlPoint2: CGPoint(x: 9.5, y: 3.8))
        p.addCurve(to: CGPoint(x: 12.76, y: 2.28), controlPoint1: CGPoint(x: 11.6777, y: 1.9061), controlPoint2: CGPoint(x: 12.3223, y: 1.9061))
        p.addCurve(to: CGPoint(x: 19, y: 5), controlPoint1: CGPoint(x: 14.51, y: 3.81), controlPoint2: CGPoint(x: 17, y: 5))
        p.addCurve(to: CGPoint(x: 20, y: 6), controlPoint1: CGPoint(x: 19.5523, y: 5), controlPoint2: CGPoint(x: 20, y: 5.4477))
        p.close()
        return p
    }

    private static func icon_globe() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 22, y: 12))
        p.addCurve(to: CGPoint(x: 12, y: 22), controlPoint1: CGPoint(x: 22, y: 17.5228), controlPoint2: CGPoint(x: 17.5228, y: 22))
        p.addCurve(to: CGPoint(x: 2, y: 12), controlPoint1: CGPoint(x: 6.4772, y: 22), controlPoint2: CGPoint(x: 2, y: 17.5228))
        p.addCurve(to: CGPoint(x: 12, y: 2), controlPoint1: CGPoint(x: 2, y: 6.4772), controlPoint2: CGPoint(x: 6.4772, y: 2))
        p.addCurve(to: CGPoint(x: 22, y: 12), controlPoint1: CGPoint(x: 17.5228, y: 2), controlPoint2: CGPoint(x: 22, y: 6.4772))
        p.close()
        p.move(to: CGPoint(x: 12, y: 2))
        p.addCurve(to: CGPoint(x: 12, y: 22), controlPoint1: CGPoint(x: 6.6667, y: 7.6), controlPoint2: CGPoint(x: 6.6667, y: 16.4))
        p.addCurve(to: CGPoint(x: 12, y: 2), controlPoint1: CGPoint(x: 17.3333, y: 16.4), controlPoint2: CGPoint(x: 17.3333, y: 7.6))
        p.move(to: CGPoint(x: 2, y: 12))
        p.addLine(to: CGPoint(x: 22, y: 12))
        return p
    }

    private static func icon_external_link() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 15, y: 3))
        p.addLine(to: CGPoint(x: 21, y: 3))
        p.addLine(to: CGPoint(x: 21, y: 9))
        p.move(to: CGPoint(x: 10, y: 14))
        p.addLine(to: CGPoint(x: 21, y: 3))
        p.move(to: CGPoint(x: 18, y: 13))
        p.addLine(to: CGPoint(x: 18, y: 19))
        p.addCurve(to: CGPoint(x: 16, y: 21), controlPoint1: CGPoint(x: 18, y: 20.1046), controlPoint2: CGPoint(x: 17.1046, y: 21))
        p.addLine(to: CGPoint(x: 5, y: 21))
        p.addCurve(to: CGPoint(x: 3, y: 19), controlPoint1: CGPoint(x: 3.8954, y: 21), controlPoint2: CGPoint(x: 3, y: 20.1046))
        p.addLine(to: CGPoint(x: 3, y: 8))
        p.addCurve(to: CGPoint(x: 5, y: 6), controlPoint1: CGPoint(x: 3, y: 6.8954), controlPoint2: CGPoint(x: 3.8954, y: 6))
        p.addLine(to: CGPoint(x: 11, y: 6))
        return p
    }

    private static func icon_mail() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 22, y: 7))
        p.addLine(to: CGPoint(x: 13.009, y: 12.727))
        p.addCurve(to: CGPoint(x: 11, y: 12.727), controlPoint1: CGPoint(x: 12.3879, y: 13.0877), controlPoint2: CGPoint(x: 11.6211, y: 13.0877))
        p.addLine(to: CGPoint(x: 2, y: 7))
        p.move(to: CGPoint(x: 4, y: 4))
        p.addLine(to: CGPoint(x: 20, y: 4))
        p.addCurve(to: CGPoint(x: 22, y: 6), controlPoint1: CGPoint(x: 21.1046, y: 4), controlPoint2: CGPoint(x: 22, y: 4.8954))
        p.addLine(to: CGPoint(x: 22, y: 18))
        p.addCurve(to: CGPoint(x: 20, y: 20), controlPoint1: CGPoint(x: 22, y: 19.1046), controlPoint2: CGPoint(x: 21.1046, y: 20))
        p.addLine(to: CGPoint(x: 4, y: 20))
        p.addCurve(to: CGPoint(x: 2, y: 18), controlPoint1: CGPoint(x: 2.8954, y: 20), controlPoint2: CGPoint(x: 2, y: 19.1046))
        p.addLine(to: CGPoint(x: 2, y: 6))
        p.addCurve(to: CGPoint(x: 4, y: 4), controlPoint1: CGPoint(x: 2, y: 4.8954), controlPoint2: CGPoint(x: 2.8954, y: 4))
        p.close()
        return p
    }

    private static func icon_video() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 16, y: 13))
        p.addLine(to: CGPoint(x: 21.223, y: 16.482))
        p.addCurve(to: CGPoint(x: 21.736, y: 16.5065), controlPoint1: CGPoint(x: 21.3764, y: 16.5841), controlPoint2: CGPoint(x: 21.5735, y: 16.5935))
        p.addCurve(to: CGPoint(x: 22, y: 16.066), controlPoint1: CGPoint(x: 21.8985, y: 16.4196), controlPoint2: CGPoint(x: 21.9999, y: 16.2503))
        p.addLine(to: CGPoint(x: 22, y: 7.87))
        p.addCurve(to: CGPoint(x: 21.7491, y: 7.4363), controlPoint1: CGPoint(x: 22.0001, y: 7.6909), controlPoint2: CGPoint(x: 21.9043, y: 7.5255))
        p.addCurve(to: CGPoint(x: 21.248, y: 7.438), controlPoint1: CGPoint(x: 21.5938, y: 7.3471), controlPoint2: CGPoint(x: 21.4027, y: 7.3477))
        p.addLine(to: CGPoint(x: 16, y: 10.5))
        p.move(to: CGPoint(x: 4, y: 6))
        p.addLine(to: CGPoint(x: 14, y: 6))
        p.addCurve(to: CGPoint(x: 16, y: 8), controlPoint1: CGPoint(x: 15.1046, y: 6), controlPoint2: CGPoint(x: 16, y: 6.8954))
        p.addLine(to: CGPoint(x: 16, y: 16))
        p.addCurve(to: CGPoint(x: 14, y: 18), controlPoint1: CGPoint(x: 16, y: 17.1046), controlPoint2: CGPoint(x: 15.1046, y: 18))
        p.addLine(to: CGPoint(x: 4, y: 18))
        p.addCurve(to: CGPoint(x: 2, y: 16), controlPoint1: CGPoint(x: 2.8954, y: 18), controlPoint2: CGPoint(x: 2, y: 17.1046))
        p.addLine(to: CGPoint(x: 2, y: 8))
        p.addCurve(to: CGPoint(x: 4, y: 6), controlPoint1: CGPoint(x: 2, y: 6.8954), controlPoint2: CGPoint(x: 2.8954, y: 6))
        p.close()
        return p
    }

    private static func icon_circle_dot() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 13, y: 12))
        p.addCurve(to: CGPoint(x: 12, y: 13), controlPoint1: CGPoint(x: 13, y: 12.5523), controlPoint2: CGPoint(x: 12.5523, y: 13))
        p.addCurve(to: CGPoint(x: 11, y: 12), controlPoint1: CGPoint(x: 11.4477, y: 13), controlPoint2: CGPoint(x: 11, y: 12.5523))
        p.addCurve(to: CGPoint(x: 12, y: 11), controlPoint1: CGPoint(x: 11, y: 11.4477), controlPoint2: CGPoint(x: 11.4477, y: 11))
        p.addCurve(to: CGPoint(x: 13, y: 12), controlPoint1: CGPoint(x: 12.5523, y: 11), controlPoint2: CGPoint(x: 13, y: 11.4477))
        p.close()
        p.move(to: CGPoint(x: 22, y: 12))
        p.addCurve(to: CGPoint(x: 12, y: 22), controlPoint1: CGPoint(x: 22, y: 17.5228), controlPoint2: CGPoint(x: 17.5228, y: 22))
        p.addCurve(to: CGPoint(x: 2, y: 12), controlPoint1: CGPoint(x: 6.4772, y: 22), controlPoint2: CGPoint(x: 2, y: 17.5228))
        p.addCurve(to: CGPoint(x: 12, y: 2), controlPoint1: CGPoint(x: 2, y: 6.4772), controlPoint2: CGPoint(x: 6.4772, y: 2))
        p.addCurve(to: CGPoint(x: 22, y: 12), controlPoint1: CGPoint(x: 17.5228, y: 2), controlPoint2: CGPoint(x: 22, y: 6.4772))
        p.close()
        return p
    }

    private static func icon_radio() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 16.247, y: 7.761))
        p.addCurve(to: CGPoint(x: 16.247, y: 16.239), controlPoint1: CGPoint(x: 18.5853, y: 10.1033), controlPoint2: CGPoint(x: 18.5853, y: 13.8967))
        p.move(to: CGPoint(x: 19.075, y: 4.933))
        p.addCurve(to: CGPoint(x: 19.075, y: 19.067), controlPoint1: CGPoint(x: 22.9748, y: 8.8373), controlPoint2: CGPoint(x: 22.9748, y: 15.1627))
        p.move(to: CGPoint(x: 4.925, y: 19.067))
        p.addCurve(to: CGPoint(x: 4.925, y: 4.933), controlPoint1: CGPoint(x: 1.0252, y: 15.1627), controlPoint2: CGPoint(x: 1.0252, y: 8.8373))
        p.move(to: CGPoint(x: 7.753, y: 16.239))
        p.addCurve(to: CGPoint(x: 7.753, y: 7.761), controlPoint1: CGPoint(x: 5.4147, y: 13.8967), controlPoint2: CGPoint(x: 5.4147, y: 10.1033))
        p.move(to: CGPoint(x: 14, y: 12))
        p.addCurve(to: CGPoint(x: 12, y: 14), controlPoint1: CGPoint(x: 14, y: 13.1046), controlPoint2: CGPoint(x: 13.1046, y: 14))
        p.addCurve(to: CGPoint(x: 10, y: 12), controlPoint1: CGPoint(x: 10.8954, y: 14), controlPoint2: CGPoint(x: 10, y: 13.1046))
        p.addCurve(to: CGPoint(x: 12, y: 10), controlPoint1: CGPoint(x: 10, y: 10.8954), controlPoint2: CGPoint(x: 10.8954, y: 10))
        p.addCurve(to: CGPoint(x: 14, y: 12), controlPoint1: CGPoint(x: 13.1046, y: 10), controlPoint2: CGPoint(x: 14, y: 10.8954))
        p.close()
        return p
    }

    private static func icon_clapperboard() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 12.296, y: 3.464))
        p.addLine(to: CGPoint(x: 15.316, y: 7.42))
        p.move(to: CGPoint(x: 20.2, y: 6))
        p.addLine(to: CGPoint(x: 3, y: 11))
        p.addLine(to: CGPoint(x: 2.1, y: 8.6))
        p.addCurve(to: CGPoint(x: 3.4, y: 6.1), controlPoint1: CGPoint(x: 1.8, y: 7.5), controlPoint2: CGPoint(x: 2.4, y: 6.4))
        p.addLine(to: CGPoint(x: 16.9, y: 2.1))
        p.addCurve(to: CGPoint(x: 19.4, y: 3.4), controlPoint1: CGPoint(x: 18, y: 1.8), controlPoint2: CGPoint(x: 19.1, y: 2.4))
        p.close()
        p.move(to: CGPoint(x: 3, y: 11))
        p.addLine(to: CGPoint(x: 21, y: 11))
        p.addLine(to: CGPoint(x: 21, y: 19))
        p.addCurve(to: CGPoint(x: 19, y: 21), controlPoint1: CGPoint(x: 21, y: 20.1046), controlPoint2: CGPoint(x: 20.1046, y: 21))
        p.addLine(to: CGPoint(x: 5, y: 21))
        p.addCurve(to: CGPoint(x: 3, y: 19), controlPoint1: CGPoint(x: 3.8954, y: 21), controlPoint2: CGPoint(x: 3, y: 20.1046))
        p.close()
        p.move(to: CGPoint(x: 6.18, y: 5.276))
        p.addLine(to: CGPoint(x: 9.28, y: 9.175))
        return p
    }

    private static func icon_gamepad_2() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 6, y: 11))
        p.addLine(to: CGPoint(x: 10, y: 11))
        p.move(to: CGPoint(x: 8, y: 9))
        p.addLine(to: CGPoint(x: 8, y: 13))
        p.move(to: CGPoint(x: 15, y: 12))
        p.addLine(to: CGPoint(x: 15.01, y: 12))
        p.move(to: CGPoint(x: 18, y: 10))
        p.addLine(to: CGPoint(x: 18.01, y: 10))
        p.move(to: CGPoint(x: 17.32, y: 5))
        p.addLine(to: CGPoint(x: 6.68, y: 5))
        p.addCurve(to: CGPoint(x: 2.702, y: 8.59), controlPoint1: CGPoint(x: 4.63, y: 5.0005), controlPoint2: CGPoint(x: 2.9121, y: 6.5508))
        p.addLine(to: CGPoint(x: 2.685, y: 8.742))
        p.addCurve(to: CGPoint(x: 2, y: 16), controlPoint1: CGPoint(x: 2.604, y: 9.416), controlPoint2: CGPoint(x: 2, y: 14.456))
        p.addCurve(to: CGPoint(x: 5, y: 19), controlPoint1: CGPoint(x: 2, y: 17.6569), controlPoint2: CGPoint(x: 3.3431, y: 19))
        p.addCurve(to: CGPoint(x: 7, y: 18), controlPoint1: CGPoint(x: 6, y: 19), controlPoint2: CGPoint(x: 6.5, y: 18.5))
        p.addLine(to: CGPoint(x: 8.414, y: 16.586))
        p.addCurve(to: CGPoint(x: 9.828, y: 16), controlPoint1: CGPoint(x: 8.789, y: 16.2109), controlPoint2: CGPoint(x: 9.2976, y: 16.0001))
        p.addLine(to: CGPoint(x: 14.172, y: 16))
        p.addCurve(to: CGPoint(x: 15.586, y: 16.586), controlPoint1: CGPoint(x: 14.7024, y: 16.0001), controlPoint2: CGPoint(x: 15.211, y: 16.2109))
        p.addLine(to: CGPoint(x: 17, y: 18))
        p.addCurve(to: CGPoint(x: 19, y: 19), controlPoint1: CGPoint(x: 17.5, y: 18.5), controlPoint2: CGPoint(x: 18, y: 19))
        p.addCurve(to: CGPoint(x: 22, y: 16), controlPoint1: CGPoint(x: 20.6569, y: 19), controlPoint2: CGPoint(x: 22, y: 17.6569))
        p.addCurve(to: CGPoint(x: 21.315, y: 8.742), controlPoint1: CGPoint(x: 22, y: 14.455), controlPoint2: CGPoint(x: 21.396, y: 9.416))
        p.addCurve(to: CGPoint(x: 21.298, y: 8.591), controlPoint1: CGPoint(x: 21.3083, y: 8.692), controlPoint2: CGPoint(x: 21.3027, y: 8.6417))
        p.addCurve(to: CGPoint(x: 17.32, y: 5), controlPoint1: CGPoint(x: 21.0883, y: 6.5514), controlPoint2: CGPoint(x: 19.3704, y: 5.0005))
        return p
    }

    private static func icon_code() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 16, y: 18))
        p.addLine(to: CGPoint(x: 22, y: 12))
        p.addLine(to: CGPoint(x: 16, y: 6))
        p.move(to: CGPoint(x: 8, y: 6))
        p.addLine(to: CGPoint(x: 2, y: 12))
        p.addLine(to: CGPoint(x: 8, y: 18))
        return p
    }

    private static func icon_zap() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 15.914, y: 4))
        p.addCurve(to: CGPoint(x: 15.2999, y: 2.2322), controlPoint1: CGPoint(x: 16.147, y: 3.3396), controlPoint2: CGPoint(x: 15.8922, y: 2.6059))
        p.addCurve(to: CGPoint(x: 13.44, y: 2.439), controlPoint1: CGPoint(x: 14.7077, y: 1.8586), controlPoint2: CGPoint(x: 13.9357, y: 1.9444))
        p.addLine(to: CGPoint(x: 4.44, y: 11.439))
        p.addCurve(to: CGPoint(x: 4.1143, y: 13.0737), controlPoint1: CGPoint(x: 4.0108, y: 11.8679), controlPoint2: CGPoint(x: 3.8823, y: 12.5131))
        p.addCurve(to: CGPoint(x: 5.5, y: 14), controlPoint1: CGPoint(x: 4.3464, y: 13.6343), controlPoint2: CGPoint(x: 4.8933, y: 13.9999))
        p.addLine(to: CGPoint(x: 9.502, y: 14))
        p.addCurve(to: CGPoint(x: 9.9096, y: 14.2113), controlPoint1: CGPoint(x: 9.6641, y: 14.0002), controlPoint2: CGPoint(x: 9.816, y: 14.079))
        p.addCurve(to: CGPoint(x: 9.973, y: 14.666), controlPoint1: CGPoint(x: 10.0032, y: 14.3436), controlPoint2: CGPoint(x: 10.0268, y: 14.5131))
        p.addLine(to: CGPoint(x: 8.086, y: 20))
        p.addCurve(to: CGPoint(x: 8.7007, y: 21.7681), controlPoint1: CGPoint(x: 7.8529, y: 20.6606), controlPoint2: CGPoint(x: 8.108, y: 21.3946))
        p.addCurve(to: CGPoint(x: 10.561, y: 21.56), controlPoint1: CGPoint(x: 9.2933, y: 22.1417), controlPoint2: CGPoint(x: 10.0656, y: 22.0553))
        p.addLine(to: CGPoint(x: 19.561, y: 12.56))
        p.addCurve(to: CGPoint(x: 19.8854, y: 10.9257), controlPoint1: CGPoint(x: 19.9896, y: 12.1309), controlPoint2: CGPoint(x: 20.1176, y: 11.4859))
        p.addCurve(to: CGPoint(x: 18.5, y: 10), controlPoint1: CGPoint(x: 19.6532, y: 10.3654), controlPoint2: CGPoint(x: 19.1065, y: 10.0001))
        p.addLine(to: CGPoint(x: 14.503, y: 10))
        p.addCurve(to: CGPoint(x: 14.0941, y: 9.7888), controlPoint1: CGPoint(x: 14.3405, y: 10.0002), controlPoint2: CGPoint(x: 14.188, y: 9.9215))
        p.addCurve(to: CGPoint(x: 14.031, y: 9.333), controlPoint1: CGPoint(x: 14.0003, y: 9.6562), controlPoint2: CGPoint(x: 13.9767, y: 9.4862))
        p.close()
        return p
    }

    private static func icon_pencil() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 21.174, y: 6.812))
        p.addCurve(to: CGPoint(x: 21.1745, y: 2.8255), controlPoint1: CGPoint(x: 22.275, y: 5.7113), controlPoint2: CGPoint(x: 22.2752, y: 3.9265))
        p.addCurve(to: CGPoint(x: 17.188, y: 2.825), controlPoint1: CGPoint(x: 20.0738, y: 1.7245), controlPoint2: CGPoint(x: 18.289, y: 1.7243))
        p.addLine(to: CGPoint(x: 3.842, y: 16.174))
        p.addCurve(to: CGPoint(x: 3.342, y: 17.004), controlPoint1: CGPoint(x: 3.6098, y: 16.4055), controlPoint2: CGPoint(x: 3.4381, y: 16.6905))
        p.addLine(to: CGPoint(x: 2.021, y: 21.356))
        p.addCurve(to: CGPoint(x: 2.1468, y: 21.853), controlPoint1: CGPoint(x: 1.9683, y: 21.5322), controlPoint2: CGPoint(x: 2.0167, y: 21.7231))
        p.addCurve(to: CGPoint(x: 2.644, y: 21.978), controlPoint1: CGPoint(x: 2.2769, y: 21.9829), controlPoint2: CGPoint(x: 2.4679, y: 22.0309))
        p.addLine(to: CGPoint(x: 6.997, y: 20.658))
        p.addCurve(to: CGPoint(x: 7.827, y: 20.161), controlPoint1: CGPoint(x: 7.3102, y: 20.5628), controlPoint2: CGPoint(x: 7.5952, y: 20.3921))
        p.close()
        p.move(to: CGPoint(x: 15, y: 5))
        p.addLine(to: CGPoint(x: 19, y: 9))
        return p
    }

    private static func icon_grid_3x3() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 5, y: 3))
        p.addLine(to: CGPoint(x: 19, y: 3))
        p.addCurve(to: CGPoint(x: 21, y: 5), controlPoint1: CGPoint(x: 20.1046, y: 3), controlPoint2: CGPoint(x: 21, y: 3.8954))
        p.addLine(to: CGPoint(x: 21, y: 19))
        p.addCurve(to: CGPoint(x: 19, y: 21), controlPoint1: CGPoint(x: 21, y: 20.1046), controlPoint2: CGPoint(x: 20.1046, y: 21))
        p.addLine(to: CGPoint(x: 5, y: 21))
        p.addCurve(to: CGPoint(x: 3, y: 19), controlPoint1: CGPoint(x: 3.8954, y: 21), controlPoint2: CGPoint(x: 3, y: 20.1046))
        p.addLine(to: CGPoint(x: 3, y: 5))
        p.addCurve(to: CGPoint(x: 5, y: 3), controlPoint1: CGPoint(x: 3, y: 3.8954), controlPoint2: CGPoint(x: 3.8954, y: 3))
        p.close()
        p.move(to: CGPoint(x: 3, y: 9))
        p.addLine(to: CGPoint(x: 21, y: 9))
        p.move(to: CGPoint(x: 3, y: 15))
        p.addLine(to: CGPoint(x: 21, y: 15))
        p.move(to: CGPoint(x: 9, y: 3))
        p.addLine(to: CGPoint(x: 9, y: 21))
        p.move(to: CGPoint(x: 15, y: 3))
        p.addLine(to: CGPoint(x: 15, y: 21))
        return p
    }

    private static func icon_cpu() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 12, y: 20))
        p.addLine(to: CGPoint(x: 12, y: 22))
        p.move(to: CGPoint(x: 12, y: 2))
        p.addLine(to: CGPoint(x: 12, y: 4))
        p.move(to: CGPoint(x: 17, y: 20))
        p.addLine(to: CGPoint(x: 17, y: 22))
        p.move(to: CGPoint(x: 17, y: 2))
        p.addLine(to: CGPoint(x: 17, y: 4))
        p.move(to: CGPoint(x: 2, y: 12))
        p.addLine(to: CGPoint(x: 4, y: 12))
        p.move(to: CGPoint(x: 2, y: 17))
        p.addLine(to: CGPoint(x: 4, y: 17))
        p.move(to: CGPoint(x: 2, y: 7))
        p.addLine(to: CGPoint(x: 4, y: 7))
        p.move(to: CGPoint(x: 20, y: 12))
        p.addLine(to: CGPoint(x: 22, y: 12))
        p.move(to: CGPoint(x: 20, y: 17))
        p.addLine(to: CGPoint(x: 22, y: 17))
        p.move(to: CGPoint(x: 20, y: 7))
        p.addLine(to: CGPoint(x: 22, y: 7))
        p.move(to: CGPoint(x: 7, y: 20))
        p.addLine(to: CGPoint(x: 7, y: 22))
        p.move(to: CGPoint(x: 7, y: 2))
        p.addLine(to: CGPoint(x: 7, y: 4))
        p.move(to: CGPoint(x: 6, y: 4))
        p.addLine(to: CGPoint(x: 18, y: 4))
        p.addCurve(to: CGPoint(x: 20, y: 6), controlPoint1: CGPoint(x: 19.1046, y: 4), controlPoint2: CGPoint(x: 20, y: 4.8954))
        p.addLine(to: CGPoint(x: 20, y: 18))
        p.addCurve(to: CGPoint(x: 18, y: 20), controlPoint1: CGPoint(x: 20, y: 19.1046), controlPoint2: CGPoint(x: 19.1046, y: 20))
        p.addLine(to: CGPoint(x: 6, y: 20))
        p.addCurve(to: CGPoint(x: 4, y: 18), controlPoint1: CGPoint(x: 4.8954, y: 20), controlPoint2: CGPoint(x: 4, y: 19.1046))
        p.addLine(to: CGPoint(x: 4, y: 6))
        p.addCurve(to: CGPoint(x: 6, y: 4), controlPoint1: CGPoint(x: 4, y: 4.8954), controlPoint2: CGPoint(x: 4.8954, y: 4))
        p.close()
        p.move(to: CGPoint(x: 9, y: 8))
        p.addLine(to: CGPoint(x: 15, y: 8))
        p.addCurve(to: CGPoint(x: 16, y: 9), controlPoint1: CGPoint(x: 15.5523, y: 8), controlPoint2: CGPoint(x: 16, y: 8.4477))
        p.addLine(to: CGPoint(x: 16, y: 15))
        p.addCurve(to: CGPoint(x: 15, y: 16), controlPoint1: CGPoint(x: 16, y: 15.5523), controlPoint2: CGPoint(x: 15.5523, y: 16))
        p.addLine(to: CGPoint(x: 9, y: 16))
        p.addCurve(to: CGPoint(x: 8, y: 15), controlPoint1: CGPoint(x: 8.4477, y: 16), controlPoint2: CGPoint(x: 8, y: 15.5523))
        p.addLine(to: CGPoint(x: 8, y: 9))
        p.addCurve(to: CGPoint(x: 9, y: 8), controlPoint1: CGPoint(x: 8, y: 8.4477), controlPoint2: CGPoint(x: 8.4477, y: 8))
        p.close()
        return p
    }

    private static func icon_users() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 16, y: 21))
        p.addLine(to: CGPoint(x: 16, y: 19))
        p.addCurve(to: CGPoint(x: 12, y: 15), controlPoint1: CGPoint(x: 16, y: 16.7909), controlPoint2: CGPoint(x: 14.2091, y: 15))
        p.addLine(to: CGPoint(x: 6, y: 15))
        p.addCurve(to: CGPoint(x: 2, y: 19), controlPoint1: CGPoint(x: 3.7909, y: 15), controlPoint2: CGPoint(x: 2, y: 16.7909))
        p.addLine(to: CGPoint(x: 2, y: 21))
        p.move(to: CGPoint(x: 16, y: 3.128))
        p.addCurve(to: CGPoint(x: 18.9962, y: 7), controlPoint1: CGPoint(x: 17.7642, y: 3.5854), controlPoint2: CGPoint(x: 18.9962, y: 5.1775))
        p.addCurve(to: CGPoint(x: 16, y: 10.872), controlPoint1: CGPoint(x: 18.9962, y: 8.8225), controlPoint2: CGPoint(x: 17.7642, y: 10.4146))
        p.move(to: CGPoint(x: 22, y: 21))
        p.addLine(to: CGPoint(x: 22, y: 19))
        p.addCurve(to: CGPoint(x: 19, y: 15.13), controlPoint1: CGPoint(x: 21.9986, y: 17.1771), controlPoint2: CGPoint(x: 20.765, y: 15.5857))
        p.move(to: CGPoint(x: 13, y: 7))
        p.addCurve(to: CGPoint(x: 9, y: 11), controlPoint1: CGPoint(x: 13, y: 9.2091), controlPoint2: CGPoint(x: 11.2091, y: 11))
        p.addCurve(to: CGPoint(x: 5, y: 7), controlPoint1: CGPoint(x: 6.7909, y: 11), controlPoint2: CGPoint(x: 5, y: 9.2091))
        p.addCurve(to: CGPoint(x: 9, y: 3), controlPoint1: CGPoint(x: 5, y: 4.7909), controlPoint2: CGPoint(x: 6.7909, y: 3))
        p.addCurve(to: CGPoint(x: 13, y: 7), controlPoint1: CGPoint(x: 11.2091, y: 3), controlPoint2: CGPoint(x: 13, y: 4.7909))
        p.close()
        return p
    }

    private static func icon_monitor() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 4, y: 3))
        p.addLine(to: CGPoint(x: 20, y: 3))
        p.addCurve(to: CGPoint(x: 22, y: 5), controlPoint1: CGPoint(x: 21.1046, y: 3), controlPoint2: CGPoint(x: 22, y: 3.8954))
        p.addLine(to: CGPoint(x: 22, y: 15))
        p.addCurve(to: CGPoint(x: 20, y: 17), controlPoint1: CGPoint(x: 22, y: 16.1046), controlPoint2: CGPoint(x: 21.1046, y: 17))
        p.addLine(to: CGPoint(x: 4, y: 17))
        p.addCurve(to: CGPoint(x: 2, y: 15), controlPoint1: CGPoint(x: 2.8954, y: 17), controlPoint2: CGPoint(x: 2, y: 16.1046))
        p.addLine(to: CGPoint(x: 2, y: 5))
        p.addCurve(to: CGPoint(x: 4, y: 3), controlPoint1: CGPoint(x: 2, y: 3.8954), controlPoint2: CGPoint(x: 2.8954, y: 3))
        p.close()
        p.move(to: CGPoint(x: 8, y: 21))
        p.addLine(to: CGPoint(x: 16, y: 21))
        p.move(to: CGPoint(x: 12, y: 17))
        p.addLine(to: CGPoint(x: 12, y: 21))
        return p
    }

    private static func icon_activity() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 22, y: 12))
        p.addLine(to: CGPoint(x: 19.52, y: 12))
        p.addCurve(to: CGPoint(x: 17.59, y: 13.46), controlPoint1: CGPoint(x: 18.6218, y: 11.9981), controlPoint2: CGPoint(x: 17.8325, y: 12.5952))
        p.addLine(to: CGPoint(x: 15.24, y: 21.82))
        p.addCurve(to: CGPoint(x: 15, y: 22), controlPoint1: CGPoint(x: 15.2089, y: 21.9267), controlPoint2: CGPoint(x: 15.1111, y: 22))
        p.addCurve(to: CGPoint(x: 14.76, y: 21.82), controlPoint1: CGPoint(x: 14.8889, y: 22), controlPoint2: CGPoint(x: 14.7911, y: 21.9267))
        p.addLine(to: CGPoint(x: 9.24, y: 2.18))
        p.addCurve(to: CGPoint(x: 9, y: 2), controlPoint1: CGPoint(x: 9.2089, y: 2.0733), controlPoint2: CGPoint(x: 9.1111, y: 2))
        p.addCurve(to: CGPoint(x: 8.76, y: 2.18), controlPoint1: CGPoint(x: 8.8889, y: 2), controlPoint2: CGPoint(x: 8.7911, y: 2.0733))
        p.addLine(to: CGPoint(x: 6.41, y: 10.54))
        p.addCurve(to: CGPoint(x: 4.49, y: 12), controlPoint1: CGPoint(x: 6.1685, y: 11.4013), controlPoint2: CGPoint(x: 5.3845, y: 11.9974))
        p.addLine(to: CGPoint(x: 2, y: 12))
        return p
    }

    private static func icon_keyboard() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 10, y: 8))
        p.addLine(to: CGPoint(x: 10.01, y: 8))
        p.move(to: CGPoint(x: 12, y: 12))
        p.addLine(to: CGPoint(x: 12.01, y: 12))
        p.move(to: CGPoint(x: 14, y: 8))
        p.addLine(to: CGPoint(x: 14.01, y: 8))
        p.move(to: CGPoint(x: 16, y: 12))
        p.addLine(to: CGPoint(x: 16.01, y: 12))
        p.move(to: CGPoint(x: 18, y: 8))
        p.addLine(to: CGPoint(x: 18.01, y: 8))
        p.move(to: CGPoint(x: 6, y: 8))
        p.addLine(to: CGPoint(x: 6.01, y: 8))
        p.move(to: CGPoint(x: 7, y: 16))
        p.addLine(to: CGPoint(x: 17, y: 16))
        p.move(to: CGPoint(x: 8, y: 12))
        p.addLine(to: CGPoint(x: 8.01, y: 12))
        p.move(to: CGPoint(x: 4, y: 4))
        p.addLine(to: CGPoint(x: 20, y: 4))
        p.addCurve(to: CGPoint(x: 22, y: 6), controlPoint1: CGPoint(x: 21.1046, y: 4), controlPoint2: CGPoint(x: 22, y: 4.8954))
        p.addLine(to: CGPoint(x: 22, y: 18))
        p.addCurve(to: CGPoint(x: 20, y: 20), controlPoint1: CGPoint(x: 22, y: 19.1046), controlPoint2: CGPoint(x: 21.1046, y: 20))
        p.addLine(to: CGPoint(x: 4, y: 20))
        p.addCurve(to: CGPoint(x: 2, y: 18), controlPoint1: CGPoint(x: 2.8954, y: 20), controlPoint2: CGPoint(x: 2, y: 19.1046))
        p.addLine(to: CGPoint(x: 2, y: 6))
        p.addCurve(to: CGPoint(x: 4, y: 4), controlPoint1: CGPoint(x: 2, y: 4.8954), controlPoint2: CGPoint(x: 2.8954, y: 4))
        p.close()
        return p
    }

    private static func icon_type() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 12, y: 4))
        p.addLine(to: CGPoint(x: 12, y: 20))
        p.move(to: CGPoint(x: 4, y: 7))
        p.addLine(to: CGPoint(x: 4, y: 5))
        p.addCurve(to: CGPoint(x: 5, y: 4), controlPoint1: CGPoint(x: 4, y: 4.4477), controlPoint2: CGPoint(x: 4.4477, y: 4))
        p.addLine(to: CGPoint(x: 19, y: 4))
        p.addCurve(to: CGPoint(x: 20, y: 5), controlPoint1: CGPoint(x: 19.5523, y: 4), controlPoint2: CGPoint(x: 20, y: 4.4477))
        p.addLine(to: CGPoint(x: 20, y: 7))
        p.move(to: CGPoint(x: 9, y: 20))
        p.addLine(to: CGPoint(x: 15, y: 20))
        return p
    }

    private static func icon_layers() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 12.83, y: 2.18))
        p.addCurve(to: CGPoint(x: 11.17, y: 2.18), controlPoint1: CGPoint(x: 12.3028, y: 1.9395), controlPoint2: CGPoint(x: 11.6972, y: 1.9395))
        p.addLine(to: CGPoint(x: 2.6, y: 6.08))
        p.addCurve(to: CGPoint(x: 2.0035, y: 6.995), controlPoint1: CGPoint(x: 2.2374, y: 6.2399), controlPoint2: CGPoint(x: 2.0035, y: 6.5987))
        p.addCurve(to: CGPoint(x: 2.6, y: 7.91), controlPoint1: CGPoint(x: 2.0035, y: 7.3913), controlPoint2: CGPoint(x: 2.2374, y: 7.7501))
        p.addLine(to: CGPoint(x: 11.18, y: 11.82))
        p.addCurve(to: CGPoint(x: 12.84, y: 11.82), controlPoint1: CGPoint(x: 11.7072, y: 12.0605), controlPoint2: CGPoint(x: 12.3128, y: 12.0605))
        p.addLine(to: CGPoint(x: 21.42, y: 7.92))
        p.addCurve(to: CGPoint(x: 22.0165, y: 7.005), controlPoint1: CGPoint(x: 21.7826, y: 7.7601), controlPoint2: CGPoint(x: 22.0165, y: 7.4013))
        p.addCurve(to: CGPoint(x: 21.42, y: 6.09), controlPoint1: CGPoint(x: 22.0165, y: 6.6087), controlPoint2: CGPoint(x: 21.7826, y: 6.2499))
        p.close()
        p.move(to: CGPoint(x: 2, y: 12))
        p.addCurve(to: CGPoint(x: 2.58, y: 12.91), controlPoint1: CGPoint(x: 1.999, y: 12.3906), controlPoint2: CGPoint(x: 2.2255, y: 12.746))
        p.addLine(to: CGPoint(x: 11.18, y: 16.82))
        p.addCurve(to: CGPoint(x: 12.83, y: 16.82), controlPoint1: CGPoint(x: 11.7044, y: 17.0574), controlPoint2: CGPoint(x: 12.3056, y: 17.0574))
        p.addLine(to: CGPoint(x: 21.41, y: 12.92))
        p.addCurve(to: CGPoint(x: 22, y: 12), controlPoint1: CGPoint(x: 21.7717, y: 12.7574), controlPoint2: CGPoint(x: 22.0031, y: 12.3965))
        p.move(to: CGPoint(x: 2, y: 17))
        p.addCurve(to: CGPoint(x: 2.58, y: 17.91), controlPoint1: CGPoint(x: 1.999, y: 17.3906), controlPoint2: CGPoint(x: 2.2255, y: 17.746))
        p.addLine(to: CGPoint(x: 11.18, y: 21.82))
        p.addCurve(to: CGPoint(x: 12.83, y: 21.82), controlPoint1: CGPoint(x: 11.7044, y: 22.0574), controlPoint2: CGPoint(x: 12.3056, y: 22.0574))
        p.addLine(to: CGPoint(x: 21.41, y: 17.92))
        p.addCurve(to: CGPoint(x: 22, y: 17), controlPoint1: CGPoint(x: 21.7717, y: 17.7574), controlPoint2: CGPoint(x: 22.0031, y: 17.3965))
        return p
    }

    private static func icon_app_window() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 4, y: 4))
        p.addLine(to: CGPoint(x: 20, y: 4))
        p.addCurve(to: CGPoint(x: 22, y: 6), controlPoint1: CGPoint(x: 21.1046, y: 4), controlPoint2: CGPoint(x: 22, y: 4.8954))
        p.addLine(to: CGPoint(x: 22, y: 18))
        p.addCurve(to: CGPoint(x: 20, y: 20), controlPoint1: CGPoint(x: 22, y: 19.1046), controlPoint2: CGPoint(x: 21.1046, y: 20))
        p.addLine(to: CGPoint(x: 4, y: 20))
        p.addCurve(to: CGPoint(x: 2, y: 18), controlPoint1: CGPoint(x: 2.8954, y: 20), controlPoint2: CGPoint(x: 2, y: 19.1046))
        p.addLine(to: CGPoint(x: 2, y: 6))
        p.addCurve(to: CGPoint(x: 4, y: 4), controlPoint1: CGPoint(x: 2, y: 4.8954), controlPoint2: CGPoint(x: 2.8954, y: 4))
        p.close()
        p.move(to: CGPoint(x: 14, y: 4))
        p.addLine(to: CGPoint(x: 14, y: 8))
        p.move(to: CGPoint(x: 18, y: 4))
        p.addLine(to: CGPoint(x: 18, y: 8))
        p.move(to: CGPoint(x: 2, y: 8))
        p.addLine(to: CGPoint(x: 22, y: 8))
        return p
    }

    private static func icon_music() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 21, y: 16))
        p.addLine(to: CGPoint(x: 21, y: 3))
        p.addCurve(to: CGPoint(x: 20.6, y: 2.2), controlPoint1: CGPoint(x: 21, y: 2.6852), controlPoint2: CGPoint(x: 20.8518, y: 2.3889))
        p.addCurve(to: CGPoint(x: 19.72, y: 2.04), controlPoint1: CGPoint(x: 20.3482, y: 2.0111), controlPoint2: CGPoint(x: 20.0222, y: 1.9519))
        p.addLine(to: CGPoint(x: 9.72, y: 4.957))
        p.addCurve(to: CGPoint(x: 9, y: 5.917), controlPoint1: CGPoint(x: 9.2933, y: 5.0814), controlPoint2: CGPoint(x: 9, y: 5.4726))
        p.addLine(to: CGPoint(x: 9, y: 19))
        p.move(to: CGPoint(x: 21, y: 16))
        p.addCurve(to: CGPoint(x: 18, y: 19), controlPoint1: CGPoint(x: 21, y: 17.6569), controlPoint2: CGPoint(x: 19.6569, y: 19))
        p.addCurve(to: CGPoint(x: 15, y: 16), controlPoint1: CGPoint(x: 16.3431, y: 19), controlPoint2: CGPoint(x: 15, y: 17.6569))
        p.addCurve(to: CGPoint(x: 18, y: 13), controlPoint1: CGPoint(x: 15, y: 14.3431), controlPoint2: CGPoint(x: 16.3431, y: 13))
        p.addCurve(to: CGPoint(x: 21, y: 16), controlPoint1: CGPoint(x: 19.6569, y: 13), controlPoint2: CGPoint(x: 21, y: 14.3431))
        p.close()
        p.move(to: CGPoint(x: 9, y: 19))
        p.addCurve(to: CGPoint(x: 6, y: 22), controlPoint1: CGPoint(x: 9, y: 20.6569), controlPoint2: CGPoint(x: 7.6569, y: 22))
        p.addCurve(to: CGPoint(x: 3, y: 19), controlPoint1: CGPoint(x: 4.3431, y: 22), controlPoint2: CGPoint(x: 3, y: 20.6569))
        p.addCurve(to: CGPoint(x: 6, y: 16), controlPoint1: CGPoint(x: 3, y: 17.3431), controlPoint2: CGPoint(x: 4.3431, y: 16))
        p.addCurve(to: CGPoint(x: 9, y: 19), controlPoint1: CGPoint(x: 7.6569, y: 16), controlPoint2: CGPoint(x: 9, y: 17.3431))
        p.close()
        return p
    }

    private static func icon_star() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 11.525, y: 2.295))
        p.addCurve(to: CGPoint(x: 12, y: 2.0001), controlPoint1: CGPoint(x: 11.6144, y: 2.1144), controlPoint2: CGPoint(x: 11.7985, y: 2.0001))
        p.addCurve(to: CGPoint(x: 12.475, y: 2.295), controlPoint1: CGPoint(x: 12.2015, y: 2.0001), controlPoint2: CGPoint(x: 12.3856, y: 2.1144))
        p.addLine(to: CGPoint(x: 14.785, y: 6.974))
        p.addCurve(to: CGPoint(x: 16.38, y: 8.134), controlPoint1: CGPoint(x: 15.0935, y: 7.5995), controlPoint2: CGPoint(x: 15.6899, y: 8.0332))
        p.addLine(to: CGPoint(x: 21.546, y: 8.89))
        p.addCurve(to: CGPoint(x: 21.974, y: 9.2506), controlPoint1: CGPoint(x: 21.7457, y: 8.9189), controlPoint2: CGPoint(x: 21.9116, y: 9.0587))
        p.addCurve(to: CGPoint(x: 21.84, y: 9.794), controlPoint1: CGPoint(x: 22.0364, y: 9.4425), controlPoint2: CGPoint(x: 21.9845, y: 9.6531))
        p.addLine(to: CGPoint(x: 18.104, y: 13.432))
        p.addCurve(to: CGPoint(x: 17.493, y: 15.31), controlPoint1: CGPoint(x: 17.6034, y: 13.9191), controlPoint2: CGPoint(x: 17.3748, y: 14.6216))
        p.addLine(to: CGPoint(x: 18.375, y: 20.45))
        p.addCurve(to: CGPoint(x: 18.1645, y: 20.971), controlPoint1: CGPoint(x: 18.4103, y: 20.6496), controlPoint2: CGPoint(x: 18.3286, y: 20.8519))
        p.addCurve(to: CGPoint(x: 17.604, y: 21.01), controlPoint1: CGPoint(x: 18.0005, y: 21.0901), controlPoint2: CGPoint(x: 17.7829, y: 21.1053))
        p.addLine(to: CGPoint(x: 12.986, y: 18.582))
        p.addCurve(to: CGPoint(x: 11.013, y: 18.582), controlPoint1: CGPoint(x: 12.3684, y: 18.2573), controlPoint2: CGPoint(x: 11.6306, y: 18.2573))
        p.addLine(to: CGPoint(x: 6.396, y: 21.01))
        p.addCurve(to: CGPoint(x: 5.8363, y: 20.9702), controlPoint1: CGPoint(x: 6.2171, y: 21.1047), controlPoint2: CGPoint(x: 6, y: 21.0893))
        p.addCurve(to: CGPoint(x: 5.626, y: 20.45), controlPoint1: CGPoint(x: 5.6726, y: 20.8512), controlPoint2: CGPoint(x: 5.591, y: 20.6493))
        p.addLine(to: CGPoint(x: 6.507, y: 15.311))
        p.addCurve(to: CGPoint(x: 5.896, y: 13.432), controlPoint1: CGPoint(x: 6.6255, y: 14.6222), controlPoint2: CGPoint(x: 6.3969, y: 13.9193))
        p.addLine(to: CGPoint(x: 2.16, y: 9.795))
        p.addCurve(to: CGPoint(x: 2.0241, y: 9.2502), controlPoint1: CGPoint(x: 2.0143, y: 9.6543), controlPoint2: CGPoint(x: 1.9616, y: 9.4428))
        p.addCurve(to: CGPoint(x: 2.454, y: 8.889), controlPoint1: CGPoint(x: 2.0866, y: 9.0575), controlPoint2: CGPoint(x: 2.2534, y: 8.9174))
        p.addLine(to: CGPoint(x: 7.619, y: 8.134))
        p.addCurve(to: CGPoint(x: 9.216, y: 6.974), controlPoint1: CGPoint(x: 8.3098, y: 8.0338), controlPoint2: CGPoint(x: 8.9071, y: 7.6))
        p.close()
        return p
    }

    private static func icon_heart() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 2, y: 9.5))
        p.addCurve(to: CGPoint(x: 5.5316, y: 4.3644), controlPoint1: CGPoint(x: 2, y: 7.2219), controlPoint2: CGPoint(x: 3.4044, y: 5.1797))
        p.addCurve(to: CGPoint(x: 11.591, y: 5.824), controlPoint1: CGPoint(x: 7.6588, y: 3.5491), controlPoint2: CGPoint(x: 10.0684, y: 4.1295))
        p.addCurve(to: CGPoint(x: 12, y: 6.0015), controlPoint1: CGPoint(x: 11.6969, y: 5.9372), controlPoint2: CGPoint(x: 11.845, y: 6.0015))
        p.addCurve(to: CGPoint(x: 12.409, y: 5.824), controlPoint1: CGPoint(x: 12.155, y: 6.0015), controlPoint2: CGPoint(x: 12.3031, y: 5.9372))
        p.addCurve(to: CGPoint(x: 18.4749, y: 4.3475), controlPoint1: CGPoint(x: 13.9271, y: 4.1182), controlPoint2: CGPoint(x: 16.3426, y: 3.5302))
        p.addCurve(to: CGPoint(x: 22, y: 9.5), controlPoint1: CGPoint(x: 20.6071, y: 5.1647), controlPoint2: CGPoint(x: 22.0109, y: 7.2165))
        p.addCurve(to: CGPoint(x: 19, y: 15), controlPoint1: CGPoint(x: 22, y: 11.79), controlPoint2: CGPoint(x: 20.5, y: 13.5))
        p.addLine(to: CGPoint(x: 13.508, y: 20.313))
        p.addCurve(to: CGPoint(x: 12.0123, y: 20.9996), controlPoint1: CGPoint(x: 13.1311, y: 20.7459), controlPoint2: CGPoint(x: 12.5863, y: 20.996))
        p.addCurve(to: CGPoint(x: 10.508, y: 20.332), controlPoint1: CGPoint(x: 11.4383, y: 21.0033), controlPoint2: CGPoint(x: 10.8904, y: 20.7601))
        p.addLine(to: CGPoint(x: 5, y: 15))
        p.addCurve(to: CGPoint(x: 2, y: 9.5), controlPoint1: CGPoint(x: 3.5, y: 13.5), controlPoint2: CGPoint(x: 2, y: 11.8))
        return p
    }

    private static func icon_house() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 15, y: 21))
        p.addLine(to: CGPoint(x: 15, y: 13))
        p.addCurve(to: CGPoint(x: 14, y: 12), controlPoint1: CGPoint(x: 15, y: 12.4477), controlPoint2: CGPoint(x: 14.5523, y: 12))
        p.addLine(to: CGPoint(x: 10, y: 12))
        p.addCurve(to: CGPoint(x: 9, y: 13), controlPoint1: CGPoint(x: 9.4477, y: 12), controlPoint2: CGPoint(x: 9, y: 12.4477))
        p.addLine(to: CGPoint(x: 9, y: 21))
        p.move(to: CGPoint(x: 3, y: 10))
        p.addCurve(to: CGPoint(x: 3.709, y: 8.472), controlPoint1: CGPoint(x: 2.9999, y: 9.4111), controlPoint2: CGPoint(x: 3.2592, y: 8.8521))
        p.addLine(to: CGPoint(x: 10.709, y: 2.472))
        p.addCurve(to: CGPoint(x: 13.291, y: 2.472), controlPoint1: CGPoint(x: 11.4544, y: 1.842), controlPoint2: CGPoint(x: 12.5456, y: 1.842))
        p.addLine(to: CGPoint(x: 20.291, y: 8.472))
        p.addCurve(to: CGPoint(x: 21, y: 10), controlPoint1: CGPoint(x: 20.7408, y: 8.8521), controlPoint2: CGPoint(x: 21.0001, y: 9.4111))
        p.addLine(to: CGPoint(x: 21, y: 19))
        p.addCurve(to: CGPoint(x: 19, y: 21), controlPoint1: CGPoint(x: 21, y: 20.1046), controlPoint2: CGPoint(x: 20.1046, y: 21))
        p.addLine(to: CGPoint(x: 5, y: 21))
        p.addCurve(to: CGPoint(x: 3, y: 19), controlPoint1: CGPoint(x: 3.8954, y: 21), controlPoint2: CGPoint(x: 3, y: 20.1046))
        p.close()
        return p
    }

    private static func icon_settings() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 9.671, y: 4.136))
        p.addCurve(to: CGPoint(x: 12.0005, y: 2.0174), controlPoint1: CGPoint(x: 9.7852, y: 2.9348), controlPoint2: CGPoint(x: 10.7939, y: 2.0174))
        p.addCurve(to: CGPoint(x: 14.33, y: 4.136), controlPoint1: CGPoint(x: 13.2071, y: 2.0174), controlPoint2: CGPoint(x: 14.2158, y: 2.9348))
        p.addCurve(to: CGPoint(x: 15.4915, y: 5.9567), controlPoint1: CGPoint(x: 14.3972, y: 4.8959), controlPoint2: CGPoint(x: 14.8307, y: 5.5754))
        p.addCurve(to: CGPoint(x: 17.649, y: 6.051), controlPoint1: CGPoint(x: 16.1523, y: 6.3379), controlPoint2: CGPoint(x: 16.9574, y: 6.3731))
        p.addCurve(to: CGPoint(x: 20.6425, y: 7.0111), controlPoint1: CGPoint(x: 18.7452, y: 5.5533), controlPoint2: CGPoint(x: 20.0402, y: 5.9686))
        p.addCurve(to: CGPoint(x: 19.979, y: 10.084), controlPoint1: CGPoint(x: 21.2448, y: 8.0536), controlPoint2: CGPoint(x: 20.9577, y: 9.3829))
        p.addCurve(to: CGPoint(x: 18.983, y: 11.9995), controlPoint1: CGPoint(x: 19.3547, y: 10.522), controlPoint2: CGPoint(x: 18.983, y: 11.2369))
        p.addCurve(to: CGPoint(x: 19.979, y: 13.915), controlPoint1: CGPoint(x: 18.983, y: 12.7621), controlPoint2: CGPoint(x: 19.3547, y: 13.477))
        p.addCurve(to: CGPoint(x: 20.6425, y: 16.9879), controlPoint1: CGPoint(x: 20.9577, y: 14.6161), controlPoint2: CGPoint(x: 21.2448, y: 15.9454))
        p.addCurve(to: CGPoint(x: 17.649, y: 17.948), controlPoint1: CGPoint(x: 20.0402, y: 18.0304), controlPoint2: CGPoint(x: 18.7452, y: 18.4457))
        p.addCurve(to: CGPoint(x: 15.4915, y: 18.0423), controlPoint1: CGPoint(x: 16.9574, y: 17.6259), controlPoint2: CGPoint(x: 16.1523, y: 17.6611))
        p.addCurve(to: CGPoint(x: 14.33, y: 19.863), controlPoint1: CGPoint(x: 14.8307, y: 18.4236), controlPoint2: CGPoint(x: 14.3972, y: 19.1031))
        p.addCurve(to: CGPoint(x: 12.0005, y: 21.9816), controlPoint1: CGPoint(x: 14.2158, y: 21.0642), controlPoint2: CGPoint(x: 13.2071, y: 21.9816))
        p.addCurve(to: CGPoint(x: 9.671, y: 19.863), controlPoint1: CGPoint(x: 10.7939, y: 21.9816), controlPoint2: CGPoint(x: 9.7852, y: 21.0642))
        p.addCurve(to: CGPoint(x: 8.5092, y: 18.0417), controlPoint1: CGPoint(x: 9.6039, y: 19.1028), controlPoint2: CGPoint(x: 9.1703, y: 18.423))
        p.addCurve(to: CGPoint(x: 6.351, y: 17.948), controlPoint1: CGPoint(x: 7.8481, y: 17.6604), controlPoint2: CGPoint(x: 7.0427, y: 17.6254))
        p.addCurve(to: CGPoint(x: 3.3575, y: 16.9879), controlPoint1: CGPoint(x: 5.2548, y: 18.4457), controlPoint2: CGPoint(x: 3.9598, y: 18.0304))
        p.addCurve(to: CGPoint(x: 4.021, y: 13.915), controlPoint1: CGPoint(x: 2.7552, y: 15.9454), controlPoint2: CGPoint(x: 3.0423, y: 14.6161))
        p.addCurve(to: CGPoint(x: 5.017, y: 11.9995), controlPoint1: CGPoint(x: 4.6453, y: 13.477), controlPoint2: CGPoint(x: 5.017, y: 12.7621))
        p.addCurve(to: CGPoint(x: 4.021, y: 10.084), controlPoint1: CGPoint(x: 5.017, y: 11.2369), controlPoint2: CGPoint(x: 4.6453, y: 10.522))
        p.addCurve(to: CGPoint(x: 3.359, y: 7.0127), controlPoint1: CGPoint(x: 3.0437, y: 9.3826), controlPoint2: CGPoint(x: 2.7574, y: 8.0544))
        p.addCurve(to: CGPoint(x: 6.35, y: 6.051), controlPoint1: CGPoint(x: 3.9606, y: 5.971), controlPoint2: CGPoint(x: 5.254, y: 5.5551))
        p.addCurve(to: CGPoint(x: 8.5075, y: 5.9567), controlPoint1: CGPoint(x: 7.0416, y: 6.3731), controlPoint2: CGPoint(x: 7.8467, y: 6.3379))
        p.addCurve(to: CGPoint(x: 9.669, y: 4.136), controlPoint1: CGPoint(x: 9.1683, y: 5.5754), controlPoint2: CGPoint(x: 9.6018, y: 4.8959))
        p.move(to: CGPoint(x: 15, y: 12))
        p.addCurve(to: CGPoint(x: 12, y: 15), controlPoint1: CGPoint(x: 15, y: 13.6569), controlPoint2: CGPoint(x: 13.6569, y: 15))
        p.addCurve(to: CGPoint(x: 9, y: 12), controlPoint1: CGPoint(x: 10.3431, y: 15), controlPoint2: CGPoint(x: 9, y: 13.6569))
        p.addCurve(to: CGPoint(x: 12, y: 9), controlPoint1: CGPoint(x: 9, y: 10.3431), controlPoint2: CGPoint(x: 10.3431, y: 9))
        p.addCurve(to: CGPoint(x: 15, y: 12), controlPoint1: CGPoint(x: 13.6569, y: 9), controlPoint2: CGPoint(x: 15, y: 10.3431))
        p.close()
        return p
    }

    private static func icon_bell() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 10.268, y: 21))
        p.addCurve(to: CGPoint(x: 12, y: 21.9999), controlPoint1: CGPoint(x: 10.6253, y: 21.6188), controlPoint2: CGPoint(x: 11.2855, y: 21.9999))
        p.addCurve(to: CGPoint(x: 13.732, y: 21), controlPoint1: CGPoint(x: 12.7145, y: 21.9999), controlPoint2: CGPoint(x: 13.3747, y: 21.6188))
        p.move(to: CGPoint(x: 3.262, y: 15.326))
        p.addCurve(to: CGPoint(x: 3.0857, y: 16.4034), controlPoint1: CGPoint(x: 2.9951, y: 15.6185), controlPoint2: CGPoint(x: 2.926, y: 16.041))
        p.addCurve(to: CGPoint(x: 4, y: 17), controlPoint1: CGPoint(x: 3.2455, y: 16.7658), controlPoint2: CGPoint(x: 3.604, y: 16.9997))
        p.addLine(to: CGPoint(x: 20, y: 17))
        p.addCurve(to: CGPoint(x: 20.9149, y: 16.4045), controlPoint1: CGPoint(x: 20.396, y: 17.0001), controlPoint2: CGPoint(x: 20.7547, y: 16.7666))
        p.addCurve(to: CGPoint(x: 20.74, y: 15.327), controlPoint1: CGPoint(x: 21.0751, y: 16.0424), controlPoint2: CGPoint(x: 21.0065, y: 15.6199))
        p.addCurve(to: CGPoint(x: 18, y: 8), controlPoint1: CGPoint(x: 19.41, y: 13.956), controlPoint2: CGPoint(x: 18, y: 12.499))
        p.addCurve(to: CGPoint(x: 12, y: 2), controlPoint1: CGPoint(x: 18, y: 4.6863), controlPoint2: CGPoint(x: 15.3137, y: 2))
        p.addCurve(to: CGPoint(x: 6, y: 8), controlPoint1: CGPoint(x: 8.6863, y: 2), controlPoint2: CGPoint(x: 6, y: 4.6863))
        p.addCurve(to: CGPoint(x: 3.262, y: 15.326), controlPoint1: CGPoint(x: 6, y: 12.499), controlPoint2: CGPoint(x: 4.589, y: 13.956))
        return p
    }

    private static func icon_camera() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 13.997, y: 4))
        p.addCurve(to: CGPoint(x: 15.757, y: 5.05), controlPoint1: CGPoint(x: 14.732, y: 4), controlPoint2: CGPoint(x: 15.4079, y: 4.4032))
        p.addLine(to: CGPoint(x: 16.243, y: 5.95))
        p.addCurve(to: CGPoint(x: 18.003, y: 7), controlPoint1: CGPoint(x: 16.5921, y: 6.5968), controlPoint2: CGPoint(x: 17.268, y: 7))
        p.addLine(to: CGPoint(x: 20, y: 7))
        p.addCurve(to: CGPoint(x: 22, y: 9), controlPoint1: CGPoint(x: 21.1046, y: 7), controlPoint2: CGPoint(x: 22, y: 7.8954))
        p.addLine(to: CGPoint(x: 22, y: 18))
        p.addCurve(to: CGPoint(x: 20, y: 20), controlPoint1: CGPoint(x: 22, y: 19.1046), controlPoint2: CGPoint(x: 21.1046, y: 20))
        p.addLine(to: CGPoint(x: 4, y: 20))
        p.addCurve(to: CGPoint(x: 2, y: 18), controlPoint1: CGPoint(x: 2.8954, y: 20), controlPoint2: CGPoint(x: 2, y: 19.1046))
        p.addLine(to: CGPoint(x: 2, y: 9))
        p.addCurve(to: CGPoint(x: 4, y: 7), controlPoint1: CGPoint(x: 2, y: 7.8954), controlPoint2: CGPoint(x: 2.8954, y: 7))
        p.addLine(to: CGPoint(x: 5.997, y: 7))
        p.addCurve(to: CGPoint(x: 7.756, y: 5.952), controlPoint1: CGPoint(x: 6.7313, y: 7), controlPoint2: CGPoint(x: 7.4065, y: 6.5977))
        p.addLine(to: CGPoint(x: 8.245, y: 5.048))
        p.addCurve(to: CGPoint(x: 10.004, y: 4), controlPoint1: CGPoint(x: 8.5945, y: 4.4023), controlPoint2: CGPoint(x: 9.2697, y: 4))
        p.close()
        p.move(to: CGPoint(x: 15, y: 13))
        p.addCurve(to: CGPoint(x: 12, y: 16), controlPoint1: CGPoint(x: 15, y: 14.6569), controlPoint2: CGPoint(x: 13.6569, y: 16))
        p.addCurve(to: CGPoint(x: 9, y: 13), controlPoint1: CGPoint(x: 10.3431, y: 16), controlPoint2: CGPoint(x: 9, y: 14.6569))
        p.addCurve(to: CGPoint(x: 12, y: 10), controlPoint1: CGPoint(x: 9, y: 11.3431), controlPoint2: CGPoint(x: 10.3431, y: 10))
        p.addCurve(to: CGPoint(x: 15, y: 13), controlPoint1: CGPoint(x: 13.6569, y: 10), controlPoint2: CGPoint(x: 15, y: 11.3431))
        p.close()
        return p
    }

    private static func icon_search() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 21, y: 21))
        p.addLine(to: CGPoint(x: 16.66, y: 16.66))
        p.move(to: CGPoint(x: 19, y: 11))
        p.addCurve(to: CGPoint(x: 11, y: 19), controlPoint1: CGPoint(x: 19, y: 15.4183), controlPoint2: CGPoint(x: 15.4183, y: 19))
        p.addCurve(to: CGPoint(x: 3, y: 11), controlPoint1: CGPoint(x: 6.5817, y: 19), controlPoint2: CGPoint(x: 3, y: 15.4183))
        p.addCurve(to: CGPoint(x: 11, y: 3), controlPoint1: CGPoint(x: 3, y: 6.5817), controlPoint2: CGPoint(x: 6.5817, y: 3))
        p.addCurve(to: CGPoint(x: 19, y: 11), controlPoint1: CGPoint(x: 15.4183, y: 3), controlPoint2: CGPoint(x: 19, y: 6.5817))
        p.close()
        return p
    }

    private static func icon_lock() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 5, y: 11))
        p.addLine(to: CGPoint(x: 19, y: 11))
        p.addCurve(to: CGPoint(x: 21, y: 13), controlPoint1: CGPoint(x: 20.1046, y: 11), controlPoint2: CGPoint(x: 21, y: 11.8954))
        p.addLine(to: CGPoint(x: 21, y: 20))
        p.addCurve(to: CGPoint(x: 19, y: 22), controlPoint1: CGPoint(x: 21, y: 21.1046), controlPoint2: CGPoint(x: 20.1046, y: 22))
        p.addLine(to: CGPoint(x: 5, y: 22))
        p.addCurve(to: CGPoint(x: 3, y: 20), controlPoint1: CGPoint(x: 3.8954, y: 22), controlPoint2: CGPoint(x: 3, y: 21.1046))
        p.addLine(to: CGPoint(x: 3, y: 13))
        p.addCurve(to: CGPoint(x: 5, y: 11), controlPoint1: CGPoint(x: 3, y: 11.8954), controlPoint2: CGPoint(x: 3.8954, y: 11))
        p.close()
        p.move(to: CGPoint(x: 7, y: 11))
        p.addLine(to: CGPoint(x: 7, y: 7))
        p.addCurve(to: CGPoint(x: 12, y: 2), controlPoint1: CGPoint(x: 7, y: 4.2386), controlPoint2: CGPoint(x: 9.2386, y: 2))
        p.addCurve(to: CGPoint(x: 17, y: 7), controlPoint1: CGPoint(x: 14.7614, y: 2), controlPoint2: CGPoint(x: 17, y: 4.2386))
        p.addLine(to: CGPoint(x: 17, y: 11))
        return p
    }

    private static func icon_power() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 12, y: 2))
        p.addLine(to: CGPoint(x: 12, y: 12))
        p.move(to: CGPoint(x: 18.4, y: 6.6))
        p.addCurve(to: CGPoint(x: 18.4117, y: 19.3138), controlPoint1: CGPoint(x: 21.9086, y: 10.1099), controlPoint2: CGPoint(x: 21.9138, y: 15.7975))
        p.addCurve(to: CGPoint(x: 5.6979, y: 19.3537), controlPoint1: CGPoint(x: 14.9096, y: 22.8302), controlPoint2: CGPoint(x: 9.222, y: 22.848))
        p.addCurve(to: CGPoint(x: 5.63, y: 6.64), controlPoint1: CGPoint(x: 2.1739, y: 15.8593), controlPoint2: CGPoint(x: 2.1435, y: 10.1718))
        return p
    }

    private static func icon_sun() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 16, y: 12))
        p.addCurve(to: CGPoint(x: 12, y: 16), controlPoint1: CGPoint(x: 16, y: 14.2091), controlPoint2: CGPoint(x: 14.2091, y: 16))
        p.addCurve(to: CGPoint(x: 8, y: 12), controlPoint1: CGPoint(x: 9.7909, y: 16), controlPoint2: CGPoint(x: 8, y: 14.2091))
        p.addCurve(to: CGPoint(x: 12, y: 8), controlPoint1: CGPoint(x: 8, y: 9.7909), controlPoint2: CGPoint(x: 9.7909, y: 8))
        p.addCurve(to: CGPoint(x: 16, y: 12), controlPoint1: CGPoint(x: 14.2091, y: 8), controlPoint2: CGPoint(x: 16, y: 9.7909))
        p.close()
        p.move(to: CGPoint(x: 12, y: 2))
        p.addLine(to: CGPoint(x: 12, y: 4))
        p.move(to: CGPoint(x: 12, y: 20))
        p.addLine(to: CGPoint(x: 12, y: 22))
        p.move(to: CGPoint(x: 4.93, y: 4.93))
        p.addLine(to: CGPoint(x: 6.34, y: 6.34))
        p.move(to: CGPoint(x: 17.66, y: 17.66))
        p.addLine(to: CGPoint(x: 19.07, y: 19.07))
        p.move(to: CGPoint(x: 2, y: 12))
        p.addLine(to: CGPoint(x: 4, y: 12))
        p.move(to: CGPoint(x: 20, y: 12))
        p.addLine(to: CGPoint(x: 22, y: 12))
        p.move(to: CGPoint(x: 6.34, y: 17.66))
        p.addLine(to: CGPoint(x: 4.93, y: 19.07))
        p.move(to: CGPoint(x: 19.07, y: 4.93))
        p.addLine(to: CGPoint(x: 17.66, y: 6.34))
        return p
    }

    private static func icon_moon() -> UIBezierPath {
        let p = UIBezierPath()
        p.move(to: CGPoint(x: 20.985, y: 12.486))
        p.addCurve(to: CGPoint(x: 11.8366, y: 20.9994), controlPoint1: CGPoint(x: 20.7239, y: 17.3235), controlPoint2: CGPoint(x: 16.6804, y: 21.0863))
        p.addCurve(to: CGPoint(x: 2.9996, y: 12.1633), controlPoint1: CGPoint(x: 6.9929, y: 20.9125), controlPoint2: CGPoint(x: 3.087, y: 17.007))
        p.addCurve(to: CGPoint(x: 11.512, y: 3.014), controlPoint1: CGPoint(x: 2.9121, y: 7.3195), controlPoint2: CGPoint(x: 6.6745, y: 3.2757))
        p.addCurve(to: CGPoint(x: 11.914, y: 3.817), controlPoint1: CGPoint(x: 11.917, y: 2.992), controlPoint2: CGPoint(x: 12.129, y: 3.474))
        p.addCurve(to: CGPoint(x: 12.7593, y: 11.2397), controlPoint1: CGPoint(x: 10.4332, y: 6.1863), controlPoint2: CGPoint(x: 10.7837, y: 9.2641))
        p.addCurve(to: CGPoint(x: 20.182, y: 12.085), controlPoint1: CGPoint(x: 14.7349, y: 13.2153), controlPoint2: CGPoint(x: 17.8127, y: 13.5658))
        p.addCurve(to: CGPoint(x: 20.985, y: 12.486), controlPoint1: CGPoint(x: 20.526, y: 11.87), controlPoint2: CGPoint(x: 21.007, y: 12.081))
        return p
    }
}

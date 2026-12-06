import UIKit

/// Imágenes reales de los botones: pide de a una, guarda en disco y en memoria.
final class IconImageStore: DeckIconDelegate {
    struct Counters: Equatable {
        var requested = 0
        var received = 0
        var failed = 0
    }

    struct VideoSample: Equatable {
        var maxQueued: Int
        var overflows: Int
    }

    struct VideoDuringIcons: Equatable {
        let before: VideoSample
        let after: VideoSample

        var text: String {
            return ""
        }
    }

    static let requestTimeout: TimeInterval = 10
    static let memoryLimit = 60

    var onImageReady: ((String) -> Void)?
    private(set) var counters = Counters()
    private(set) var videoDuringIcons: VideoDuringIcons?
    private(set) var inFlight: String?
    private(set) var queue: [String] = []

    init(requester: IconImageRequesting, disk: IconDiskCache?, clock: Clock,
         io: ((@escaping () -> Void) -> Void)? = nil,
         main: ((@escaping () -> Void) -> Void)? = nil,
         videoSample: (() -> VideoSample)? = nil) {
    }

    func image(for hash: String?) -> UIImage? {
        return nil
    }

    func want(_ hashes: [String]) {
    }

    func connectionChanged(connected: Bool) {
    }

    func received(hash: String?, png: Data?, error: String?) {
    }

    func didReceiveMemoryWarning() {
    }

    // MARK: - DeckIconDelegate

    func connection(_ connection: DeckConnection, iconsDidChange state: ConnectionState) {
    }

    func connection(_ connection: DeckConnection, wantsIconImages hashes: [String]) {
    }

    func connection(_ connection: DeckConnection, didReceiveIconImage hash: String?, png: Data?, error: String?) {
    }
}

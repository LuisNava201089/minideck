import Foundation

/// Caché en disco de las imágenes de los botones.
final class IconDiskCache {
    static let defaultMaxFiles = 0
    static let defaultMaxBytes = 0

    let directory: URL

    init(directory: URL, maxFiles: Int = IconDiskCache.defaultMaxFiles, maxBytes: Int = IconDiskCache.defaultMaxBytes,
         now: @escaping () -> Date = Date.init) {
        self.directory = directory
    }

    static func appDefault() -> IconDiskCache? {
        return nil
    }

    func load(_ hash: String) -> Data? {
        return nil
    }

    @discardableResult
    func store(_ data: Data, hash: String) -> Bool {
        return false
    }

    var fileCount: Int {
        return 0
    }

    var totalBytes: Int {
        return 0
    }
}

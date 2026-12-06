import Foundation

/// Caché en disco de las imágenes de los botones, en `Caches/iconos/`. El
/// nombre de cada archivo es su hash (`<sha256>.png`): el contenido de un hash
/// no cambia nunca, así que no hace falta invalidar nada.
///
/// - Tope: 512 archivos o 32 MB. Al pasarse sale primero el más viejo (fecha de
///   escritura; a igual fecha, por nombre).
/// - Todo se valida con `PNGCheck` al guardar y otra vez al leer: un archivo
///   corrupto se borra y se trata como ausente.
/// - Un hash mal formado nunca arma una ruta.
///
/// Sin estado propio en memoria: cada llamada mira el disco. No es segura entre
/// hilos por sí sola; `IconImageStore` la usa desde una sola cola serial.
final class IconDiskCache {
    static let defaultMaxFiles = 512
    static let defaultMaxBytes = 32 * 1024 * 1024

    let directory: URL
    private let maxFiles: Int
    private let maxBytes: Int
    private let now: () -> Date
    private let files = FileManager.default

    init(directory: URL, maxFiles: Int = IconDiskCache.defaultMaxFiles, maxBytes: Int = IconDiskCache.defaultMaxBytes,
         now: @escaping () -> Date = Date.init) {
        self.directory = directory
        self.maxFiles = maxFiles
        self.maxBytes = maxBytes
        self.now = now
    }

    /// `Caches/iconos` de la app (iOS puede vaciarla: se vuelve a pedir).
    static func appDefault() -> IconDiskCache? {
        guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
        return IconDiskCache(directory: caches.appendingPathComponent("iconos", isDirectory: true))
    }

    private func url(for hash: String) -> URL? {
        guard IconHash.isValid(hash) else { return nil }
        return directory.appendingPathComponent(hash + ".png", isDirectory: false)
    }

    /// El PNG guardado, ya validado; nil si falta o está corrupto (y entonces se borra).
    func load(_ hash: String) -> Data? {
        guard let url = url(for: hash), let data = try? Data(contentsOf: url) else { return nil }
        guard PNGCheck.isValid(data, hash: hash) else {
            try? files.removeItem(at: url)
            return nil
        }
        return data
    }

    /// Guarda solo un PNG válido para `hash`; después aplica el tope.
    @discardableResult
    func store(_ data: Data, hash: String) -> Bool {
        guard let url = url(for: hash), PNGCheck.isValid(data, hash: hash) else { return false }
        do {
            try files.createDirectory(at: directory, withIntermediateDirectories: true, attributes: nil)
            try data.write(to: url, options: .atomic)
            try files.setAttributes([.modificationDate: now()], ofItemAtPath: url.path)
        } catch {
            try? files.removeItem(at: url)
            return false
        }
        trim()
        return true
    }

    var fileCount: Int {
        return entries().count
    }

    var totalBytes: Int {
        return entries().reduce(0) { $0 + $1.size }
    }

    private struct Entry {
        let url: URL
        let name: String
        let size: Int
        let date: Date
    }

    /// Los archivos de la caché (solo `<hash>.png`; lo demás se ignora).
    private func entries() -> [Entry] {
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        guard let urls = try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: keys, options: []) else {
            return []
        }
        return urls.compactMap { url in
            let name = url.lastPathComponent
            guard name.hasSuffix(".png"), IconHash.isValid(String(name.dropLast(4))),
                  let values = try? url.resourceValues(forKeys: Set(keys)) else { return nil }
            return Entry(url: url, name: name, size: values.fileSize ?? 0,
                         date: values.contentModificationDate ?? .distantPast)
        }
    }

    /// Saca los más viejos hasta quedar dentro de los dos topes.
    private func trim() {
        var list = entries().sorted { $0.date != $1.date ? $0.date < $1.date : $0.name < $1.name }
        var bytes = list.reduce(0) { $0 + $1.size }
        while !list.isEmpty && (list.count > maxFiles || bytes > maxBytes) {
            let oldest = list.removeFirst()
            try? files.removeItem(at: oldest.url)
            bytes -= oldest.size
        }
    }
}

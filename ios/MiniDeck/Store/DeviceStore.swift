import Foundation

/// Un equipo guardado. A propósito NO tiene token: el token vive solo en el Keychain.
struct Device: Codable, Equatable {
    let id: UUID
    var name: String
    var host: String
    var port: Int
}

/// Lista de equipos en UserDefaults. Solo se usa desde el hilo principal.
final class DeviceStore {
    static let devicesKey = "devices.v1"
    static let selectedKey = "selectedDevice.v1"
    static let defaultPort = 47800

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    var devices: [Device] {
        guard let data = defaults.data(forKey: DeviceStore.devicesKey),
              let list = try? JSONDecoder().decode([Device].self, from: data) else { return [] }
        return list
    }

    var selectedID: UUID? {
        get {
            guard let raw = defaults.string(forKey: DeviceStore.selectedKey) else { return nil }
            return UUID(uuidString: raw)
        }
        set {
            defaults.set(newValue?.uuidString, forKey: DeviceStore.selectedKey)
        }
    }

    var selectedDevice: Device? {
        guard let id = selectedID else { return nil }
        return devices.first { $0.id == id }
    }

    /// Último perfil elegido en cada equipo.
    func lastProfile(for device: UUID) -> String? {
        return defaults.string(forKey: DeviceStore.profileKey(device))
    }

    func setLastProfile(_ profile: String, for device: UUID) {
        defaults.set(profile, forKey: DeviceStore.profileKey(device))
    }

    private static func profileKey(_ device: UUID) -> String {
        return "profile.v1.\(device.uuidString)"
    }

    func upsert(_ device: Device) {
        var list = devices
        if let index = list.firstIndex(where: { $0.id == device.id }) {
            list[index] = device
        } else {
            list.append(device)
        }
        save(list)
    }

    func remove(id: UUID) {
        save(devices.filter { $0.id != id })
        defaults.removeObject(forKey: DeviceStore.profileKey(id))
        if selectedID == id {
            selectedID = devices.first?.id
        }
    }

    private func save(_ list: [Device]) {
        if let data = try? JSONEncoder().encode(list) {
            defaults.set(data, forKey: DeviceStore.devicesKey)
        }
    }
}

struct ValidationError: Error, Equatable {
    let message: String
}

enum DeviceValidator {
    struct Valid: Equatable {
        let name: String
        let host: String
        let port: Int
    }

    private static let hostCharacters = CharacterSet(charactersIn:
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-:")

    static func validate(name: String, host: String, port: String, token: String, isNew: Bool) -> Result<Valid, ValidationError> {
        let cleanName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanHost = host.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanPort = port.trimmingCharacters(in: .whitespacesAndNewlines)

        guard !cleanName.isEmpty, cleanName.count <= 64 else {
            return .failure(ValidationError(message: "El nombre debe tener entre 1 y 64 caracteres."))
        }
        guard !cleanHost.isEmpty, cleanHost.count <= 253,
              cleanHost.unicodeScalars.allSatisfy({ hostCharacters.contains($0) }) else {
            return .failure(ValidationError(message: "La IP o el nombre del equipo no es válido."))
        }
        guard let portNumber = Int(cleanPort.isEmpty ? String(DeviceStore.defaultPort) : cleanPort),
              (1...65535).contains(portNumber) else {
            return .failure(ValidationError(message: "El puerto debe ser un número entre 1 y 65535."))
        }
        if isNew && token.isEmpty {
            return .failure(ValidationError(message: "Falta el token."))
        }
        return .success(Valid(name: cleanName, host: cleanHost, port: portNumber))
    }
}

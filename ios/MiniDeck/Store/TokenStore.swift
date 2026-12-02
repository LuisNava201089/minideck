import Foundation
import Security

/// Tokens por equipo. Debe poder usarse desde cualquier hilo.
protocol TokenStore: AnyObject {
    func token(for id: UUID) -> String?
    @discardableResult func setToken(_ token: String, for id: UUID) -> Bool
    @discardableResult func deleteToken(for id: UUID) -> Bool
    /// Borra todos los tokens salvo los de `keep`. true si terminó sin errores.
    func deleteAll(except keep: Set<UUID>) -> Bool
}

/// Keychain, clase genérica, accesible tras el primer desbloqueo. Sin access group
/// (no hace falta entitlement). Nunca loguea el token.
final class KeychainTokenStore: TokenStore {
    private let service: String

    init(service: String = "cl.cognito.minideck.token") {
        self.service = service
    }

    private func query(_ id: UUID?) -> [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service
        ]
        if let id = id {
            q[kSecAttrAccount as String] = id.uuidString
        }
        return q
    }

    func token(for id: UUID) -> String? {
        var q = query(id)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    func setToken(_ token: String, for id: UUID) -> Bool {
        guard let data = token.data(using: .utf8) else { return false }
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock
        ]
        let status = SecItemUpdate(query(id) as CFDictionary, attributes as CFDictionary)
        if status == errSecSuccess { return true }
        guard status == errSecItemNotFound else { return false }
        var add = query(id)
        add.merge(attributes) { _, new in new }
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }

    @discardableResult
    func deleteToken(for id: UUID) -> Bool {
        let status = SecItemDelete(query(id) as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }

    func deleteAll(except keep: Set<UUID>) -> Bool {
        if keep.isEmpty {
            let status = SecItemDelete(query(nil) as CFDictionary)
            return status == errSecSuccess || status == errSecItemNotFound
        }
        var q = query(nil)
        q[kSecReturnAttributes as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitAll
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecItemNotFound { return true }
        guard status == errSecSuccess, let items = out as? [[String: Any]] else { return false }
        var allOK = true
        for item in items {
            guard let account = item[kSecAttrAccount as String] as? String else { continue }
            if let id = UUID(uuidString: account), keep.contains(id) { continue }
            var del = query(nil)
            del[kSecAttrAccount as String] = account
            let st = SecItemDelete(del as CFDictionary)
            if st != errSecSuccess && st != errSecItemNotFound { allOK = false }
        }
        return allOK
    }
}

/// Al borrar la app, iOS borra los UserDefaults pero deja los items del Keychain.
/// En el primer arranque se borran los tokens huérfanos (de equipos que ya no
/// existen). La marca se guarda solo si el borrado salió bien; si falla, se
/// reintenta en el próximo arranque. Se conservan los tokens de equipos que
/// sí están en la lista, por si se agregaron en un arranque cuya limpieza falló.
enum KeychainLaunchCleanup {
    static let didLaunchKey = "didLaunch.v1"

    @discardableResult
    static func run(defaults: UserDefaults, store: DeviceStore, tokens: TokenStore) -> Bool {
        if defaults.bool(forKey: didLaunchKey) { return true }
        let known = Set(store.devices.map { $0.id })
        guard tokens.deleteAll(except: known) else { return false }
        defaults.set(true, forKey: didLaunchKey)
        return true
    }
}

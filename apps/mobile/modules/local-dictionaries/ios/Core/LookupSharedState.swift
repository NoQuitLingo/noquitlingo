import Foundation
import Security

struct LookupPalette: Codable {
  let background: String
  let card: String
  // Older app-group snapshots omit the additional result-card colors.
  let raised: String?
  let foreground: String
  let secondary: String
  let muted: String
  let border: String
  let primaryBackground: String
  let primaryForeground: String
  let infoBackground: String?
  let selectedBackground: String
  let error: String
  func validate() throws {
    let required = [background, card, foreground, secondary, muted, border, primaryBackground, primaryForeground, selectedBackground, error]
    for value in required + [raised, infoBackground].compactMap({ $0 }) {
      guard value.range(of: "^#[0-9a-fA-F]{8}$", options: .regularExpression) != nil else { throw DictionaryFailure("invalid-request") }
    }
  }
}
struct LookupSettings: Codable {
  let version: Int
  let locale: String
  let explanationLocale: String
  let themePreference: String
  let light: LookupPalette
  let dark: LookupPalette
  let strings: [String: String]
  let backendBaseUrl: String
  let accountScope: String?
  let serverSourceIds: [String]?
  func validate() throws {
    guard version == 1, locale.count <= 32, explanationLocale.count <= 32,
      ["system", "light", "dark"].contains(themePreference), strings.count <= 64,
      strings.allSatisfy({ $0.key.count <= 64 && $0.value.count <= 1000 }),
      (accountScope?.count ?? 0) <= 512, (serverSourceIds?.count ?? 0) <= 256,
      serverSourceIds?.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 256 && !$0.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) }) != false,
      backendBaseUrl.utf8.count <= 2048 else { throw DictionaryFailure("invalid-request") }
    try light.validate(); try dark.validate()
    if !backendBaseUrl.isEmpty {
      guard let parts = URLComponents(string: backendBaseUrl), ["https", "http"].contains(parts.scheme ?? ""),
        parts.host?.isEmpty == false, parts.user == nil, parts.password == nil,
        parts.query == nil, parts.fragment == nil else { throw DictionaryFailure("invalid-request") }
    }
  }
}
struct LookupStateEnvelope: Codable {
  var version = 1
  let generation: String
  let settings: LookupSettings
  var accessUntil: Double? = nil
}
private struct LookupAccessCredential: Codable {
  var version = 1
  let generation: String
  let accessToken: String
  let expiresAt: Double
}
struct LookupNetworkAdmission {
  let accessToken: String
  let expiresAt: Double
  let generation: String
}

/// Atomic nonsecret settings and a separate, explicitly access-group-scoped
/// Keychain item. No MMKV database, refresh credential, selected text, answer,
/// publisher HTML or session-verification endpoint is part of this projection.
/// An authorized App Group is also an iOS Keychain access group; it is never the
/// broad/default app Keychain group. Both targets still need real provisioning.
enum LookupSharedState {
  private static let lock = NSLock()
  private static let service = "noquitlingo.standalone-lookup.access"
  static func notificationName() -> CFNotificationName? {
    guard let (group, _) = try? dictionaryLookupGroup() else { return nil }
    return CFNotificationName(rawValue: (group + ".state") as CFString)
  }
  static func signalCatalogChange() { notify() }
  private static func notify() {
    guard let name = notificationName() else { return }
    CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), name, nil, nil, true)
  }
  private static func query(_ group: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: "current",
      kSecAttrAccessGroup as String: group,
      kSecAttrSynchronizable as String: false]
  }
  @discardableResult static func publish(_ raw: String, accessToken: String?, expiresAt: Double?) -> Bool {
    guard raw.utf8.count <= 64 * 1024,
      let input = try? JSONDecoder().decode(LookupSettings.self, from: Data(raw.utf8)),
      (try? input.validate()) != nil,
      let (group, area) = try? dictionaryLookupGroup() else { retire(); return false }
    lock.lock(); defer { lock.unlock() }
    do {
      try FileManager.default.createDirectory(at: area, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
      var root = area; var values = URLResourceValues(); values.isExcludedFromBackup = true; try root.setResourceValues(values)
      let id = dictionaryID()
      // Withdraw the previous epoch before any Keychain/storage wait. Readers
      // recheck this file immediately before every wire send and publication.
      try JSONEncoder().encode(DictionaryGenerationPointer(generation: id)).write(to: area.appendingPathComponent("runtime-admission.json"), options: .atomic)
      SecItemDelete(query(group) as CFDictionary)
      var state = LookupStateEnvelope(generation: id, settings: input)
      if let token = accessToken, !token.isEmpty, token.utf8.count <= 16 * 1024,
        let expiry = expiresAt, expiry.isFinite, expiry > Date().timeIntervalSince1970 * 1000 + 60_000,
        input.accountScope != nil, !input.backendBaseUrl.isEmpty {
        var item = query(group)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        item[kSecValueData as String] = try JSONEncoder().encode(LookupAccessCredential(generation: id, accessToken: token, expiresAt: expiry))
        // A missing/unavailable entitlement leaves a usable local-only surface.
        // Never fall back to the app's default group or store a token in JSON.
        if SecItemAdd(item as CFDictionary, nil) == errSecSuccess { state.accessUntil = expiry }
      }
      try JSONEncoder().encode(state).write(to: area.appendingPathComponent("settings.json"), options: .atomic)
      notify(); return true
    } catch {
      SecItemDelete(query(group) as CFDictionary)
      try? FileManager.default.removeItem(at: area.appendingPathComponent("runtime-admission.json"))
      notify(); return false
    }
  }
  static func retire() {
    lock.lock(); defer { lock.unlock() }
    guard let (group, area) = try? dictionaryLookupGroup() else { return }
    // Keep locale/theme/device catalogs, but make all older network ownership
    // unusable even if asynchronous auth deletion is still awaiting storage.
    do {
      try JSONEncoder().encode(DictionaryGenerationPointer(generation: dictionaryID())).write(to: area.appendingPathComponent("runtime-admission.json"), options: .atomic)
    } catch { try? FileManager.default.removeItem(at: area.appendingPathComponent("runtime-admission.json")) }
    SecItemDelete(query(group) as CFDictionary)
    notify()
  }
  static func read() throws -> LookupStateEnvelope {
    let (_, area) = try dictionaryLookupGroup()
    let state = try JSONDecoder().decode(LookupStateEnvelope.self, from: dictionaryBoundedData(area.appendingPathComponent("settings.json"), max: 64 * 1024))
    guard state.version == 1, dictionaryIsID(state.generation), state.generation.count == 32 else { throw DictionaryFailure("invalid-request") }
    try state.settings.validate()
    return state
  }
  /// Nonsecret ownership fence also applies to local callbacks/provider loads:
  /// account retirement must not publish an old selection while Darwin delivery
  /// is queued. Absence is a valid initial guest epoch, never a credential.
  static func ownershipFence() -> () -> Bool {
    // With no shared capability there is no account projection to outlive;
    // keep the editable guest surface, with local access reporting unavailable.
    guard let (_, area) = try? dictionaryLookupGroup() else { return { true } }
    return ownershipFence(area)
  }
  static func ownershipFence(_ area: URL) -> () -> Bool {
    let url = area.appendingPathComponent("runtime-admission.json")
    let initial = try? dictionaryBoundedData(url, max: 512)
    let absent = !FileManager.default.fileExists(atPath: url.path)
    return {
      let now = try? dictionaryBoundedData(url, max: 512)
      // A new oversized/unreadable file is not the initial absent guest epoch.
      return now == initial && (initial != nil || (absent && !FileManager.default.fileExists(atPath: url.path)))
    }
  }
  static func check(_ state: LookupStateEnvelope, access: Bool = false) throws {
    let (_, area) = try dictionaryLookupGroup(), live = try read()
    guard try dictionaryGenerationPointer(area, name: "runtime-admission.json") == state.generation,
      live.generation == state.generation else { throw DictionaryFailure("cancelled") }
    if access {
      guard let until = state.accessUntil, until.isFinite,
        until > Date().timeIntervalSince1970 * 1000 + 60_000,
        live.accessUntil == until else { throw DictionaryFailure("cancelled") }
    }
  }
  static func credential(_ state: LookupStateEnvelope) -> LookupNetworkAdmission? {
    guard state.settings.accountScope != nil, !state.settings.backendBaseUrl.isEmpty,
      let until = state.accessUntil, until > Date().timeIntervalSince1970 * 1000 + 60_000,
      (try? check(state)) != nil, let (group, _) = try? dictionaryLookupGroup() else { return nil }
    var request = query(group)
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    request[kSecUseAuthenticationUI as String] = kSecUseAuthenticationUIFail
    var value: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &value) == errSecSuccess,
      let bytes = value as? Data, bytes.count <= 32 * 1024,
      let credential = try? JSONDecoder().decode(LookupAccessCredential.self, from: bytes),
      credential.version == 1, credential.generation == state.generation, credential.expiresAt == until,
      !credential.accessToken.isEmpty, credential.accessToken.utf8.count <= 16 * 1024,
      credential.expiresAt.isFinite, credential.expiresAt > Date().timeIntervalSince1970 * 1000 + 60_000,
      (try? check(state)) != nil else { return nil }
    return LookupNetworkAdmission(accessToken: credential.accessToken, expiresAt: credential.expiresAt, generation: credential.generation)
  }
  static func check(_ state: LookupStateEnvelope, admission: LookupNetworkAdmission) throws {
    try check(state, access: true)
    guard admission.generation == state.generation, admission.expiresAt > Date().timeIntervalSince1970 * 1000,
      let current = credential(state), current.accessToken == admission.accessToken else { throw DictionaryFailure("cancelled") }
  }
  static func rejectCredential(_ state: LookupStateEnvelope) {
    lock.lock(); defer { lock.unlock() }
    guard (try? check(state)) != nil, let (group, _) = try? dictionaryLookupGroup() else { return }
    SecItemDelete(query(group) as CFDictionary)
    if let (_, area) = try? dictionaryLookupGroup() {
      var guest = state; guest.accessUntil = nil
      if let data = try? JSONEncoder().encode(guest) { try? data.write(to: area.appendingPathComponent("settings.json"), options: .atomic) }
    }
    notify()
  }
}

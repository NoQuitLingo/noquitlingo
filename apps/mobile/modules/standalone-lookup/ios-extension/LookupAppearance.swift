import UIKit
import CoreText

/// App-generated semantic tokens, existing i18n copy and bundled app fonts.
/// The fallback is built from those same sources, not a second native palette.
enum LookupAppearance {
  static func bundledSettings(locale: String? = nil) throws -> LookupSettings {
    guard let url = Bundle.main.url(forResource: "lookup-defaults", withExtension: "json") else { throw DictionaryFailure("missing") }
    let data = try dictionaryObject(dictionaryBoundedData(url, max: 256 * 1024))
    guard data["version"] as? Int == 1, let locales = data["locales"] as? DictionaryJSON else { throw DictionaryFailure("invalid-request") }
    var selected = "en-US"
    for preferred in locale.map({ [$0] }) ?? Locale.preferredLanguages {
      if locales[preferred] != nil { selected = preferred; break }
      let lower = preferred.lowercased()
      if lower.hasPrefix("zh") {
        selected = lower.contains("hant") || lower.contains("tw") || lower.contains("hk") ? "zh-TW" : "zh-CN"; break
      }
      let language = preferred.split(separator: "-").first.map(String.init) ?? "en"
      if let match = locales.keys.sorted().first(where: { $0.hasPrefix(language + "-") }) { selected = match; break }
    }
    guard let light = data["light"], let dark = data["dark"], let strings = locales[selected] ?? locales["en-US"] else { throw DictionaryFailure("invalid-request") }
    let value: DictionaryJSON = ["version": 1, "locale": selected, "explanationLocale": "en-US", "themePreference": "system",
      "light": light, "dark": dark, "strings": strings, "backendBaseUrl": ""]
    let settings = try JSONDecoder().decode(LookupSettings.self, from: dictionaryJSON(value))
    try settings.validate(); return settings
  }
  static func registerFonts() {
    for name in ["Inter_400Regular", "Inter_700Bold"] {
      if let url = Bundle.main.url(forResource: name, withExtension: "ttf") { CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil) }
    }
  }
  static func font(_ size: CGFloat, bold: Bool = false, textStyle: UIFont.TextStyle = .body) -> UIFont {
    let base = UIFont(name: bold ? "Inter-Bold" : "Inter-Regular", size: size) ?? .systemFont(ofSize: size, weight: bold ? .bold : .regular)
    return UIFontMetrics(forTextStyle: textStyle).scaledFont(for: base)
  }
  static func color(_ value: String) -> UIColor {
    guard let bits = UInt32(value.dropFirst(), radix: 16) else { return .label }
    return UIColor(red: CGFloat((bits >> 24) & 255) / 255, green: CGFloat((bits >> 16) & 255) / 255,
      blue: CGFloat((bits >> 8) & 255) / 255, alpha: CGFloat(bits & 255) / 255)
  }
}

/// Network delegates and reader workers never inspect mutable UIKit state.
/// Closing/replacing/backgrounding retires the captured operation synchronously.
final class LookupLifetime {
  private let lock = NSLock()
  private var epoch = 0
  private var retired = false
  func next() -> () -> Bool {
    lock.lock(); epoch += 1; let owned = epoch; let valid = !retired; lock.unlock()
    return { [weak self] in
      guard valid, let self = self else { return false }
      self.lock.lock(); defer { self.lock.unlock() }; return !self.retired && self.epoch == owned
    }
  }
  func retire() { lock.lock(); retired = true; epoch += 1; lock.unlock() }
}

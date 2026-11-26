import Foundation
import UniformTypeIdentifiers

struct LookupInput {
  let text: String
  let mode: String
  static let maximum = 2000
  private static let maximumDictionaryWords = 6
  // ECMAScript trim/\s, matching the shared JS standalone contract rather than
  // ICU's different whitespace set. Always retain the full normalized query.
  private static let whitespace = try! NSRegularExpression(pattern: "[\\u0009-\\u000D\\u0020\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+")
  static func normalized(_ raw: String) -> String {
    whitespace.stringByReplacingMatches(in: raw, range: NSRange(raw.startIndex..., in: raw), withTemplate: " ").trimmingCharacters(in: CharacterSet(charactersIn: " "))
  }
  static func isPassage(_ normalizedText: String) -> Bool {
    // Match the shared standalone lookup limit; normalized separators are ASCII spaces.
    normalizedText.utf8.split(separator: 0x20, maxSplits: maximumDictionaryWords).count > maximumDictionaryWords
  }
  static func prepare(_ raw: String, mode: String? = nil) throws -> LookupInput {
    // Unicode scalar values, not Swift graphemes or UTF-16. Check RAW text first.
    guard raw.unicodeScalars.count <= maximum else { throw DictionaryFailure("too-long") }
    let text = normalized(raw)
    guard !text.isEmpty else { throw DictionaryFailure("empty") }
    let routedMode = isPassage(text) ? "explain" : (mode ?? (text.contains(" ") ? "explain" : "dictionary"))
    return LookupInput(text: text, mode: routedMode)
  }
}

/// Foundation's legacy plain-text item contract decodes archived NSString
/// objects; modern object writers can return UTF-8 Data through the same API.
/// Data-representation blobs and loadObject(NSString) are not interchangeable
/// with that contract. Only plain text is admitted, never URL/page fetching.
enum LookupSelection {
  static func canRead(_ provider: NSItemProvider) -> Bool {
    !provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) &&
      provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
  }
  @discardableResult static func load(_ provider: NSItemProvider, complete: @escaping (Result<String, Error>) -> Void) -> Progress? {
    guard canRead(provider) else { complete(.failure(DictionaryFailure("unsupported"))); return nil }
    // loadItem has no cancellable underlying task. This owned Progress retires
    // delivery, and the controller separately fences the session before UIKit.
    let request = Progress(totalUnitCount: 1)
    provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { value, _ in
      guard !request.isCancelled else { return }
      let text: String?
      if let string = value as? String { text = string }
      else if let attributed = value as? NSAttributedString { text = attributed.string }
      else if let data = value as? Data {
        guard data.count <= 64 * 1024 else { complete(.failure(DictionaryFailure("too-long"))); return }
        text = String(data: data, encoding: .utf8)
      } else { text = nil }
      guard let text = text else { complete(.failure(DictionaryFailure("read-failed"))); return }
      guard text.utf8.count <= 64 * 1024 else { complete(.failure(DictionaryFailure("too-long"))); return }
      request.completedUnitCount = 1
      if !request.isCancelled { complete(.success(text)) }
    }
    return request
  }
}

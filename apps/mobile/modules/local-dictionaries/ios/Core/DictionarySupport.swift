import Foundation
import CoreFoundation

typealias DictionaryJSON = [String: Any]
struct DictionaryFailure: Error { let code: String; init(_ code: String) { self.code = code } }
func dictionaryID() -> String { UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased() }
func dictionaryString(_ value: DictionaryJSON, _ key: String) throws -> String {
  guard let string = value[key] as? String else { throw DictionaryFailure("invalid-request") }
  return string
}
func dictionaryJSON(_ value: Any) throws -> Data { try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) }
func dictionaryObject(_ data: Data) throws -> DictionaryJSON {
  guard let object = try JSONSerialization.jsonObject(with: data) as? DictionaryJSON else { throw DictionaryFailure("invalid-request") }
  return object
}
func dictionaryError(_ error: Error) -> String {
  if let failure = error as? DictionaryFailure { return failure.code }
  let error = error as NSError
  if error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoPermissionError { return "permission-required" }
  if error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError { return "missing" }
  return "read-failed"
}
func dictionaryIsID(_ value: Any?) -> Bool {
  guard let value = value as? String else { return false }
  return value.range(of: "^[a-zA-Z0-9_-]{1,100}$", options: .regularExpression) != nil
}
func dictionaryPath(_ value: String, root: Bool = false) -> Bool {
  if root && value.isEmpty { return true }
  return !value.isEmpty && value.utf8.count <= 1024 &&
    !value.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) &&
    !value.contains(":") && !value.contains("\\") &&
    !value.split(separator: "/", omittingEmptySubsequences: false).contains(where: { $0.isEmpty || $0 == "." || $0 == ".." })
}
struct DictionaryAssignment: Codable, Equatable {
  let kind: String
  let path: String
  func allows(_ value: String) -> Bool { kind == "file" ? value == path : path.isEmpty || value.hasPrefix(path + "/") }
}
func dictionaryAssignments(_ value: Any?) throws -> [DictionaryAssignment] {
  guard let rows = value as? [DictionaryJSON], rows.count <= 256 else { throw DictionaryFailure("invalid-request") }
  let values = try rows.map { row -> DictionaryAssignment in
    let kind = try dictionaryString(row, "kind"), path = try dictionaryString(row, "path")
    guard Set(row.keys) == Set(["kind", "path"]), ["file", "directory"].contains(kind), dictionaryPath(path, root: kind == "directory") else { throw DictionaryFailure("invalid-request") }
    return DictionaryAssignment(kind: kind, path: path)
  }.sorted { ($0.kind, $0.path) < ($1.kind, $1.path) }
  guard Set(values.map { $0.kind + ":" + $0.path }).count == values.count else { throw DictionaryFailure("invalid-request") }
  return values
}
/// Linking owns a dedicated dictionary subtree; a mixed directory only supplies
/// unambiguous same-stem companions and numbered MDD parts. No publisher rules.
func automaticDictionaryResources(_ mdx: String, paths: [String]) -> [DictionaryAssignment]? {
  guard dictionaryPath(mdx) else { return nil }
  let files = Array(Set(paths.filter { dictionaryPath($0) }))
  let mdxs = files.filter { $0.lowercased().hasSuffix(".mdx") }
  guard mdxs.contains(mdx) else { return nil }
  let root = (mdx as NSString).deletingLastPathComponent
  let name = String((mdx as NSString).lastPathComponent.dropLast(4)).lowercased()
  if mdxs.filter({ root.isEmpty || $0.hasPrefix(root + "/") }).count == 1 {
    return [DictionaryAssignment(kind: "directory", path: root)]
  }
  guard mdxs.filter({ ($0 as NSString).deletingLastPathComponent == root && String(($0 as NSString).lastPathComponent.dropLast(4)).lowercased() == name }).count == 1 else { return nil }
  func part(_ path: String) -> String? {
    let file = (path as NSString).lastPathComponent.lowercased()
    guard file.hasSuffix(".mdd") else { return nil }
    let stem = String(file.dropLast(4))
    if stem == name { return "0" }
    guard stem.hasPrefix(name + ".") else { return nil }
    let suffix = String(stem.dropFirst(name.count + 1))
    guard !suffix.isEmpty, suffix.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
    let number = String(suffix.drop(while: { $0 == "0" }))
    return number.isEmpty ? "0" : number
  }
  let candidates = files.filter {
    let file = ($0 as NSString).lastPathComponent.lowercased()
    return ($0 as NSString).deletingLastPathComponent == root && !file.hasSuffix(".mdx") &&
      ((file as NSString).deletingPathExtension == name || part($0) != nil)
  }
  let parts = candidates.compactMap { part($0) }
  let ambiguousArchives = parts.count > 32 || Set(parts).count != parts.count
  let names = Dictionary(grouping: candidates, by: { $0.lowercased() }).mapValues { $0.count }
  let assignments = candidates.filter { candidate in
    (!candidate.lowercased().hasSuffix(".mdd") || !ambiguousArchives) && names[candidate.lowercased()] == 1
  }.sorted().map { DictionaryAssignment(kind: "file", path: $0) }
  return assignments.isEmpty || assignments.count > 256 ? nil : assignments
}

func validateDictionaryRequest(_ raw: String) throws -> DictionaryJSON {
  guard raw.utf8.count <= 64 * 1024 else { throw DictionaryFailure("invalid-request") }
  let r = try dictionaryObject(Data(raw.utf8))
  let fields: [String: Set<String>] = [
    "catalog": [], "retire": [], "link": ["requestId"], "cancel": ["requestId"],
    "refresh": ["folderId", "requestId"], "reconnect": ["folderId", "requestId"], "unlink": ["folderId"],
    "enabled": ["installationId", "enabled"], "order": ["installationIds"], "theme": ["installationId", "themeMode"],
    "rebuild": ["installationId", "requestId"],
    "resources-list": ["installationId", "directory", "offset", "requestId"],
    "resources-assign": ["installationId", "grantRevision", "assignments", "requestId"],
    "lookup": ["installationId", "query", "offset", "requestId"],
    "document": ["installationId", "revision", "documentId", "requestId"]
  ]
  guard let op = r["operation"] as? String, let expected = fields[op], Set(r.keys) == expected.union(["operation"]) else { throw DictionaryFailure("invalid-request") }
  for name in expected {
    let value = r[name]
    if ["installationId", "folderId", "requestId", "revision", "grantRevision", "documentId"].contains(name) && !dictionaryIsID(value) { throw DictionaryFailure("invalid-request") }
    if name == "enabled" { guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { throw DictionaryFailure("invalid-request") } }
    if name == "offset" { guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite, n.doubleValue == Double(n.intValue), (0...1_000_000).contains(n.intValue) else { throw DictionaryFailure("invalid-request") } }
    if name == "query" { guard let s = value as? String, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, s.utf8.count <= 8 * 1024, !s.contains("\0") else { throw DictionaryFailure("invalid-request") } }
    if name == "directory" { guard let s = value as? String, dictionaryPath(s, root: true) else { throw DictionaryFailure("invalid-request") } }
    if name == "assignments" { _ = try dictionaryAssignments(value) }
    if name == "installationIds" { guard let ids = value as? [String], ids.count <= 32, Set(ids).count == ids.count, ids.allSatisfy({ dictionaryIsID($0) }) else { throw DictionaryFailure("invalid-request") } }
    if name == "themeMode", !["app", "dictionary"].contains(value as? String ?? "") { throw DictionaryFailure("invalid-request") }
  }
  return r
}

/// A job owns its native cancellation token and output reservation until it
/// actually returns, even after cancellation or page retirement.
final class DictionaryWork {
  let nativeID: Int64
  private let lock = NSLock()
  private var cancelled = false
  private let deadline = Date().addingTimeInterval(300)
  init() throws {
    nativeID = noquitlingo_mdict_begin()
    guard nativeID != 0 else { throw DictionaryFailure("limit-exceeded") }
  }
  deinit { noquitlingo_mdict_finish(nativeID) }
  func cancel() { lock.lock(); cancelled = true; lock.unlock(); noquitlingo_mdict_cancel(nativeID) }
  func check() throws {
    lock.lock(); let stopped = cancelled || Date() >= deadline; lock.unlock()
    if stopped { cancel(); throw DictionaryFailure("cancelled") }
  }
  func run(fd: Int32, command: DictionaryJSON) throws -> (DictionaryJSON, Data?) {
    try check()
    let input = try dictionaryJSON(command)
    let result = input.withUnsafeBytes { bytes in noquitlingo_mdict_run(nativeID, fd, bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count) }
    return try consume(result)
  }
  func speex(_ input: Data) throws -> Data {
    try check()
    let result = input.withUnsafeBytes { bytes in noquitlingo_mdict_speex(nativeID, bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count) }
    guard let bytes = try consume(result).1 else { throw DictionaryFailure("read-failed") }
    return bytes
  }
  private func consume(_ result: MdictResponse) throws -> (DictionaryJSON, Data?) {
    defer { noquitlingo_mdict_free(result) }
    try check()
    guard let json = result.json, result.json_len <= 4 * 1024 * 1024, result.bytes_len <= 8 * 1024 * 1024 else { throw DictionaryFailure("limit-exceeded") }
    let status = try dictionaryObject(Data(bytes: json, count: result.json_len))
    guard status["status"] as? String == "ok" else { throw DictionaryFailure(status["code"] as? String ?? "read-failed") }
    guard let data = status["data"] as? DictionaryJSON else { throw DictionaryFailure("read-failed") }
    return (data, result.bytes.map { Data(bytes: $0, count: result.bytes_len) })
  }
}

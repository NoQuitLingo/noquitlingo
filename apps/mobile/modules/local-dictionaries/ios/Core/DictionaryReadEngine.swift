import Foundation
import Darwin

/// Catalog mutation belongs to the app. Readers borrow a backing whose file
/// permissions/index-generation lease outlives every actual synchronous I/O.
protocol DictionaryReadBacking: AnyObject {
  func source(_ id: String) throws -> DictionarySource
  func withFolder<T>(_ id: String, _ action: (URL) throws -> T) throws -> T
  func indexURL(_ source: DictionarySource) -> URL?
  func reconcile(_ source: DictionarySource, work: DictionaryWork) throws
  func sourceProblem(_ source: DictionarySource, code: String)
  func didRead(_ source: DictionarySource)
}

/// The publisher sees only bounded read operations, never linking, scanning,
/// index construction, catalog mutation, credentials or an Expo app context.
protocol DictionaryReading: AnyObject {
  var isAvailable: Bool { get }
  func admit(_ id: String) throws -> DictionaryWork
  func finish(_ id: String)
  func read(_ request: DictionaryJSON, work: DictionaryWork) throws -> DictionaryJSON
  func presentation(_ id: String, revision: String, work: DictionaryWork) throws -> (String, Bool)
  func resource(_ id: String, revision: String, path: String, work: DictionaryWork) throws -> Data
}
private struct DictionaryReference {
  let sourceID: String
  let revision: String
  let ordinal: String
}
final class DictionaryReadEngine {
  private weak var backing: DictionaryReadBacking?
  private let includeDisabledSources: Bool
  private let lock = NSRecursiveLock()
  private var generation = 0
  private var references: [String: DictionaryReference] = [:]
  private var referenceOrder: [String] = []
  init(backing: DictionaryReadBacking, includeDisabledSources: Bool = false) {
    self.backing = backing; self.includeDisabledSources = includeDisabledSources
  }
  private func requireBacking() throws -> DictionaryReadBacking {
    guard let backing = backing else { throw DictionaryFailure("cancelled") }; return backing
  }
  private func locked<T>(_ action: () throws -> T) rethrows -> T { lock.lock(); defer { lock.unlock() }; return try action() }
  func retire() { locked { generation += 1; references.removeAll(); referenceOrder.removeAll() } }
  func native(_ s: DictionarySource, record: DictionaryFile, command: DictionaryJSON, work: DictionaryWork) throws -> (DictionaryJSON, Data?) {
    let backing = try requireBacking()
    do {
      return try backing.withFolder(s.folderID) { root in
        try DictionaryFileAccess.readFile(root, record.path) { fd in
          try work.check()
          guard try DictionaryFileAccess.identity(fd, path: record.path).identity == record.identity else { throw DictionaryFailure("source-changed") }
          let result = try work.run(fd: fd, command: command)
          guard try DictionaryFileAccess.identity(fd, path: record.path).identity == record.identity else { throw DictionaryFailure("source-changed") }
          try work.check(); return result
        }
      }
    } catch {
      if record.path == s.mdx.path { backing.sourceProblem(s, code: dictionaryError(error)) }
      throw error
    }
  }
  func read(_ r: DictionaryJSON, work: DictionaryWork) throws -> DictionaryJSON {
    let backing = try requireBacking(), ticket = locked { generation }
    let s = try backing.source(dictionaryString(r, "installationId"))
    guard (s.enabled || includeDisabledSources), s.status == "ready" else { throw DictionaryFailure(s.code ?? "unsupported") }
    let op = try dictionaryString(r, "operation")
    var command: DictionaryJSON = ["operation": op]
    if let index = backing.indexURL(s) { command["index"] = index.path }
    if op == "lookup" { command["query"] = r["query"]; command["offset"] = r["offset"] }
    else {
      let documentID = try dictionaryString(r, "documentId")
      guard let ref = locked({ references[documentID] }), ref.sourceID == s.id, ref.revision == s.revision, r["revision"] as? String == s.revision else { throw DictionaryFailure("source-changed") }
      command["ordinal"] = ref.ordinal
    }
    let result = try native(s, record: s.mdx, command: command, work: work).0
    try backing.reconcile(s, work: work)
    backing.didRead(s)
    return try locked {
      guard ticket == generation else { throw DictionaryFailure("cancelled") }
      if op == "document" { return ["installationId": s.id, "revision": s.revision, "documentId": r["documentId"]!, "headword": result["headword"] ?? "", "text": result["text"] ?? "", "stylesheets": stylesheets(s)] }
      var response: DictionaryJSON = ["source": ["origin": "device", "installationId": s.id], "revision": s.revision, "status": result["status"] ?? "not-found"]
      if result["status"] as? String == "found" {
        let documents = try (result["documents"] as? [DictionaryJSON] ?? []).map { d -> DictionaryJSON in
          while referenceOrder.count >= 128 { references.removeValue(forKey: referenceOrder.removeFirst()) }
          let id = dictionaryID(); references[id] = DictionaryReference(sourceID: s.id, revision: s.revision, ordinal: try dictionaryString(d, "ordinal")); referenceOrder.append(id)
          return ["documentId": id, "headword": d["headword"] ?? ""]
        }
        var body: DictionaryJSON = ["kind": "html", "documents": documents, "total": result["total"] ?? 0]
        if let next = result["next_offset"] as? NSNumber { body["nextOffset"] = next }
        response["body"] = body
      }
      return response
    }
  }
  private func stylesheets(_ s: DictionarySource) -> [String] {
    let css = s.resources.filter { $0.path.lowercased().hasSuffix(".css") && ($0.path as NSString).deletingLastPathComponent == s.root }
    let exact = css.filter { ($0.path as NSString).deletingPathExtension.lowercased() == (s.mdx.path as NSString).deletingPathExtension.lowercased() }
    return (exact.count == 1 ? exact : css.count == 1 ? css : []).map { ($0.path as NSString).lastPathComponent }
  }
  func presentation(_ id: String, revision: String, work: DictionaryWork) throws -> (String, Bool) {
    let backing = try requireBacking()
    let s = try backing.source(id); guard s.revision == revision else { throw DictionaryFailure("source-changed") }
    try backing.reconcile(s, work: work)
    try backing.withFolder(s.folderID) { root in try DictionaryFileAccess.readFile(root, s.mdx.path) { fd in guard try DictionaryFileAccess.identity(fd, path: s.mdx.path).identity == s.mdx.identity else { throw DictionaryFailure("source-changed") } } }
    return (s.root, s.theme == "dictionary")
  }
  func resource(_ id: String, revision: String, path: String, work: DictionaryWork) throws -> Data {
    guard dictionaryPath(path) else { throw DictionaryFailure("resource-missing") }
    let backing = try requireBacking()
    let s = try backing.source(id); guard s.revision == revision else { throw DictionaryFailure("source-changed") }
    _ = try presentation(id, revision: revision, work: work)
    var bytes: Data?
    if s.allows(path) && !path.lowercased().hasSuffix(".mdx") && !path.lowercased().hasSuffix(".mdd") {
      do {
        bytes = try backing.withFolder(s.folderID) { root in try DictionaryFileAccess.readFile(root, path) { fd in
          let before = try DictionaryFileAccess.identity(fd, path: path)
          if let expected = s.resources.first(where: { $0.path == path }), expected.identity != before.identity { throw DictionaryFailure("source-changed") }
          let max = path.lowercased().hasSuffix(".css") ? 256 * 1024 : 8 * 1024 * 1024
          guard before.size <= max else { throw DictionaryFailure("limit-exceeded") }
          var data = Data(count: Int(before.size))
          try data.withUnsafeMutableBytes { buffer in
            var position = 0
            while position < buffer.count { try work.check(); let n = pread(fd, buffer.baseAddress?.advanced(by: position), buffer.count - position, off_t(position)); guard n > 0 else { throw DictionaryFailure("read-failed") }; position += n }
          }
          guard try DictionaryFileAccess.identity(fd, path: path).identity == before.identity else { throw DictionaryFailure("source-changed") }
          return data
        } }
      } catch { if dictionaryError(error) != "missing" { throw error } }
    }
    if bytes == nil {
      let archivePath = s.root.isEmpty ? path : (path.hasPrefix(s.root + "/") ? String(path.dropFirst(s.root.count + 1)) : path)
      for archive in s.archives where s.allows(archive.path) {
        do {
          let next = try native(s, record: archive, command: ["operation": "resource", "path": archivePath], work: work).1
          if next != nil && bytes != nil { throw DictionaryFailure("ambiguous-resource") }; if let next = next { bytes = next }
        } catch { if dictionaryError(error) != "resource-missing" { throw error } }
      }
    }
    _ = try presentation(id, revision: revision, work: work)
    guard let result = bytes else { throw DictionaryFailure("resource-missing") }
    return path.lowercased().hasSuffix(".spx") ? try work.speex(result) : result
  }
}

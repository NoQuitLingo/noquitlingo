import Foundation
import CryptoKit
import Darwin

private struct DictionaryFile: Codable {
  var path: String
  var identity: String
  var size: UInt64
}
private struct DictionaryFolder: Codable {
  var id: String
  var label: String
  var bookmark: Data
  var status = "ready"
  var lastScan: Double?
}
private struct DictionarySource: Codable {
  var id: String
  var folderID: String
  var title: String
  var mdx: DictionaryFile
  var resources: [DictionaryFile]
  var assignments: [DictionaryAssignment]?
  var automaticResources: Bool?
  var grantRevision = "unconfigured"
  var revision: String
  var enabled = false
  var order: Int
  var status = "ready"
  var code: String?
  var warnings: [String] = []
  var theme = "app"
  var index: String?
  var indexBytes: UInt64 = 0
  var root: String { (mdx.path as NSString).deletingLastPathComponent }
  var archives: [DictionaryFile] { resources.filter { $0.path.lowercased().hasSuffix(".mdd") } }
  func allows(_ path: String) -> Bool { assignments?.contains { $0.allows(path) } == true }
}
private struct DictionaryCatalog: Codable {
  var version = 1
  var folders: [DictionaryFolder] = []
  var sources: [DictionarySource] = []
}
private struct DictionaryReference {
  let sourceID: String
  let revision: String
  let ordinal: String
}

/// Paths/bookmarks/record ordinals never cross the Expo boundary. Mutating
/// requests are serialized by the module; file reads run outside the state lock.
final class DictionaryStore {
  static let shared = DictionaryStore()
  static var available: Bool {
    // Public WKUIDelegate denial of publisher file-upload panels requires 18.4.
    guard #available(iOS 18.4, *) else { return false }
    return (Bundle.main.object(forInfoDictionaryKey: "LumoraLinkedDictionariesEnabled") as? Bool) != false
  }
  var onChange: (() -> Void)?
  var onRetire: (() -> Void)?
  private let lock = NSRecursiveLock()
  private var catalog = DictionaryCatalog()
  private var durable = DictionaryCatalog()
  private var references: [String: DictionaryReference] = [:]
  private var referenceOrder: [String] = []
  private var jobs: [String: DictionaryWork] = [:]
  private var restored = false
  private var restoreFailure = false
  private var operation: DictionaryJSON?
  private let recoveryQueue = DispatchQueue(label: "lumoralingo.dictionary-recovery", qos: .utility)
  private var recoveryWork: [String: DictionaryWork] = [:]
  private var recoveryAttempts: Set<String> = []
  private var buildingIndexes: Set<String> = []
  private let area: URL
  private let catalogURL: URL
  private let indexes: URL

  init(area: URL? = nil) {
    let root = area ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("LinkedDictionaries", isDirectory: true)
    self.area = root
    catalogURL = root.appendingPathComponent("catalog.json")
    indexes = root.appendingPathComponent("indexes", isDirectory: true)
  }
  private func locked<T>(_ action: () throws -> T) rethrows -> T { lock.lock(); defer { lock.unlock() }; return try action() }
  private func emit() { onChange?() }
  func retire() { locked { references.removeAll(); referenceOrder.removeAll() }; onRetire?() }
  func cancelAll() { locked { jobs.values.forEach { $0.cancel() } }; retire() }
  func cancel(_ id: String) { locked { jobs[id]?.cancel() } }
  func admit(_ id: String) throws -> DictionaryWork {
    try locked {
      guard jobs[id] == nil, jobs.count < 8 else { throw DictionaryFailure("limit-exceeded") }
      let work = try DictionaryWork(); jobs[id] = work
      DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 300) { [weak work] in work?.cancel() }
      return work
    }
  }
  func finish(_ id: String) { _ = locked { jobs.removeValue(forKey: id) } }
  func terminal(_ id: String, error: Error) {
    locked {
      if operation?["requestId"] as? String == id { operation?["phase"] = dictionaryError(error) == "cancelled" ? "cancelled" : "failed" }
    }
    emit()
  }
  private func restore() throws {
    try locked {
      if restored { if restoreFailure { throw DictionaryFailure("read-failed") }; return }
      restored = true
      do {
        try FileManager.default.createDirectory(at: indexes, withIntermediateDirectories: true)
        var root = area; var values = URLResourceValues(); values.isExcludedFromBackup = true; try root.setResourceValues(values)
        if FileManager.default.fileExists(atPath: catalogURL.path) {
          let bytes = try boundedData(catalogURL, max: 2 * 1024 * 1024)
          catalog = try JSONDecoder().decode(DictionaryCatalog.self, from: bytes)
          guard catalog.version == 1, catalog.folders.count <= 8, catalog.sources.count <= 32,
            Set(catalog.folders.map(\.id)).count == catalog.folders.count,
            Set(catalog.sources.map(\.id)).count == catalog.sources.count else { throw DictionaryFailure("invalid-request") }
          for f in catalog.folders { guard dictionaryIsID(f.id), f.bookmark.count <= 64 * 1024, f.label.count <= 256 else { throw DictionaryFailure("invalid-request") } }
          var total: UInt64 = 0
          for i in catalog.sources.indices {
            var s = catalog.sources[i]
            guard dictionaryIsID(s.id), dictionaryIsID(s.revision), dictionaryIsID(s.grantRevision),
              catalog.folders.contains(where: { $0.id == s.folderID }), (0..<32).contains(s.order),
              s.resources.count <= 10000, s.title.count <= 256, ["app", "dictionary"].contains(s.theme),
              s.indexBytes <= 512 * 1024 * 1024 else { throw DictionaryFailure("invalid-request") }
            for r in [s.mdx] + s.resources { guard dictionaryPath(r.path), r.identity.count == 64 else { throw DictionaryFailure("invalid-request") } }
            if let assignments = s.assignments { _ = try dictionaryAssignments(assignments.map { ["kind": $0.kind, "path": $0.path] }) }
            if let index = s.index {
              guard dictionaryIsID(String(index.dropLast(6))), index.hasSuffix(".index") else { throw DictionaryFailure("invalid-request") }
              let attributes = try? FileManager.default.attributesOfItem(atPath: indexes.appendingPathComponent(index).path)
              if (attributes?[.size] as? NSNumber)?.uint64Value != s.indexBytes { s.index = nil; s.indexBytes = 0 }
            } else { s.indexBytes = 0 }
            if s.status == "preparing" { s.status = "error"; s.code = "read-failed" }
            total += s.indexBytes; guard total <= 2 * 1024 * 1024 * 1024 else { throw DictionaryFailure("limit-exceeded") }
            catalog.sources[i] = s
          }
        }
        durable = catalog
        // Restore grant availability without rescanning/extracting originals.
        // Inaccessible folders must expose Reconnect in the shared Settings UI.
        for f in catalog.folders { do { try withFolder(f.id) { _ in } } catch { /* withFolder records grant failure per folder */ } }
        // Only abandoned native staging directories in this private namespace.
        let children = (try? FileManager.default.contentsOfDirectory(at: indexes, includingPropertiesForKeys: [.isSymbolicLinkKey])) ?? []
        for url in children where url.lastPathComponent.hasPrefix("mdict-stage-") {
          if (try? url.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == false { try? FileManager.default.removeItem(at: url) }
        }
        cleanIndexes()
      } catch { restoreFailure = true; throw error }
    }
  }
  private func persist() throws {
    // Caller holds state lock; atomic publication never truncates a durable catalog.
    do {
      let data = try JSONEncoder().encode(catalog)
      guard data.count <= 2 * 1024 * 1024 else { throw DictionaryFailure("limit-exceeded") }
      try data.write(to: catalogURL, options: .atomic)
      durable = catalog
    } catch { catalog = durable; retire(); emit(); throw error }
    emit()
  }
  func snapshot() throws -> DictionaryJSON {
    try restore()
    return try locked {
      try scheduleRecovery()
      var value: DictionaryJSON = ["supported": Self.available, "qualified": false,
        "folders": catalog.folders.map { f -> DictionaryJSON in
          var row: DictionaryJSON = ["folderId": f.id, "label": f.label, "status": f.status]
          if let scan = f.lastScan { row["lastScan"] = scan }; return row
        },
        "sources": catalog.sources.sorted { $0.order < $1.order }.map { s -> DictionaryJSON in
          var row: DictionaryJSON = ["installationId": s.id, "folderId": s.folderID, "title": s.title, "enabled": s.enabled,
            "order": s.order, "revision": s.revision, "status": s.status, "warnings": s.warnings,
            "contentBytes": String(([s.mdx] + s.archives).reduce(UInt64(0)) { $0 + $1.size }), "indexBytes": String(s.indexBytes),
            "themeMode": s.theme, "resourcesConfigured": s.assignments != nil, "resourceGrantRevision": s.grantRevision]
          if let code = s.code { row["code"] = code }; return row
        }]
      if let op = operation { value["operation"] = op }; return value
    }
  }
  /// Device-owned recovery is independent of a Settings screen or account. One
  /// bounded repair per source episode; a successful lookup rearms the budget.
  /// Catalog notifications must not repeatedly rebuild a permanently bad file.
  private func scheduleRecovery() throws {
    guard Self.available, recoveryWork.isEmpty,
      let s = catalog.sources.sorted(by: { $0.order < $1.order }).first(where: {
        $0.enabled && $0.status == "error" && !recoveryAttempts.contains($0.id) &&
          (["source-changed", "read-failed"].contains($0.code ?? "") || ($0.index != nil && $0.code == "invalid-dictionary"))
      }), let i = catalog.sources.firstIndex(where: { $0.id == s.id }), let work = try? DictionaryWork() else { return }
    recoveryWork[s.id] = work; recoveryAttempts.insert(s.id)
    catalog.sources[i].status = "preparing"; catalog.sources[i].code = nil
    do { try persist() } catch { recoveryWork.removeValue(forKey: s.id); throw error }
    recoveryQueue.async {
      defer {
        self.locked {
          self.recoveryWork.removeValue(forKey: s.id)
          try? self.scheduleRecovery()
        }
      }
      // prepare records an authoritative failure; cancellation never releases
      // the physical native work or security-scope lease before it returns.
      try? self.prepare(s.id, requestID: dictionaryID(), work: work, recover: true, expectedRevision: s.revision)
    }
  }
  private func source(_ id: String) throws -> DictionarySource {
    try restore()
    return try locked { guard let s = catalog.sources.first(where: { $0.id == id }) else { throw DictionaryFailure("missing") }; return s }
  }
  private func folder(_ id: String) throws -> DictionaryFolder {
    try restore()
    return try locked { guard let f = catalog.folders.first(where: { $0.id == id }) else { throw DictionaryFailure("missing") }; return f }
  }
  private func withFolder<T>(_ id: String, _ action: (URL) throws -> T) throws -> T {
    let f = try folder(id)
    var stale = false
    let root: URL
    do { root = try URL(resolvingBookmarkData: f.bookmark, options: .withoutUI, relativeTo: nil, bookmarkDataIsStale: &stale) }
    catch { folderProblem(f, code: "permission-required"); throw DictionaryFailure("permission-required") }
    guard root.isFileURL else { folderProblem(f, code: "permission-required"); throw DictionaryFailure("permission-required") }
    let scoped = root.startAccessingSecurityScopedResource()
    guard scoped || dictionaryOwnsDocumentsURL(root) else { folderProblem(f, code: "permission-required"); throw DictionaryFailure("permission-required") }
    defer { if scoped { root.stopAccessingSecurityScopedResource() } }
    do {
      guard try root.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true else { throw DictionaryFailure("missing") }
    } catch {
      let code = dictionaryError(error) == "missing" ? "missing" : "permission-required"
      folderProblem(f, code: code); throw DictionaryFailure(code)
    }
    if stale {
      let bookmark = try root.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil)
      try locked { if let i = catalog.folders.firstIndex(where: { $0.id == id }), catalog.folders[i].bookmark == f.bookmark { catalog.folders[i].bookmark = bookmark; try persist() } }
    }
    return try action(root.resolvingSymlinksInPath().standardizedFileURL)
  }
  private func folderProblem(_ folder: DictionaryFolder, code: String) {
    locked {
      guard let i = catalog.folders.firstIndex(where: { $0.id == folder.id && $0.bookmark == folder.bookmark }), catalog.folders[i].status != code else { return }
      catalog.folders[i].status = code
      for index in catalog.sources.indices where catalog.sources[index].folderID == folder.id {
        catalog.sources[index].status = code; catalog.sources[index].code = code; catalog.sources[index].revision = dictionaryID()
      }
      retire(); try? persist()
    }
  }
  private func sourceProblem(_ source: DictionarySource, code: String) {
    guard ["missing", "permission-required", "source-changed", "read-failed", "invalid-dictionary", "unsupported"].contains(code) else { return }
    locked {
      guard let i = catalog.sources.firstIndex(where: { $0.id == source.id && $0.revision == source.revision && $0.status == source.status }) else { return }
      catalog.sources[i].status = ["missing", "permission-required", "unsupported"].contains(code) ? code : "error"
      catalog.sources[i].code = code; catalog.sources[i].revision = dictionaryID()
      retire(); try? persist()
    }
  }
  private func resolved(_ root: URL, _ path: String, directory: Bool = false) throws -> URL {
    guard dictionaryPath(path, root: directory) else { throw DictionaryFailure("invalid-request") }
    let value = path.isEmpty ? root : root.appendingPathComponent(path)
    let canonicalRoot = root.resolvingSymlinksInPath().standardizedFileURL
    let canonical = value.resolvingSymlinksInPath().standardizedFileURL
    guard canonical.path == value.standardizedFileURL.path,
      canonical.path == canonicalRoot.path || canonical.path.hasPrefix(canonicalRoot.path + "/") else { throw DictionaryFailure("permission-required") }
    let values = try canonical.resourceValues(forKeys: [.isSymbolicLinkKey, .isDirectoryKey, .isRegularFileKey, .isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey])
    guard values.isSymbolicLink != true, directory ? values.isDirectory == true : values.isRegularFile == true else { throw DictionaryFailure("unsupported") }
    if values.isUbiquitousItem == true && ![URLUbiquitousItemDownloadingStatus.current, .downloaded].contains(values.ubiquitousItemDownloadingStatus ?? .notDownloaded) { throw DictionaryFailure("missing") }
    return canonical
  }
  private func readFile<T>(_ root: URL, _ path: String, _ action: (Int32) throws -> T) throws -> T {
    let url = try resolved(root, path)
    let coordinator = NSFileCoordinator(filePresenter: nil)
    var failure: NSError?
    var result: Result<T, Error>?
    coordinator.coordinate(readingItemAt: url, options: .withoutChanges, error: &failure) { coordinated in
      result = Result {
        guard coordinated.standardizedFileURL == url else { throw DictionaryFailure("source-changed") }
        _ = try resolved(root, path)
        // Open each descendant relative to an already-open directory handle.
        // O_NOFOLLOW on the leaf alone would not fence a swapped parent symlink.
        var directoryFD = Darwin.open(root.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW)
        guard directoryFD >= 0 else { throw DictionaryFailure("permission-required") }
        defer { Darwin.close(directoryFD) }
        let components = path.split(separator: "/").map(String.init)
        for component in components.dropLast() {
          let next = openat(directoryFD, component, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW)
          guard next >= 0 else { throw DictionaryFailure("permission-required") }
          Darwin.close(directoryFD); directoryFD = next
        }
        // A replaced FIFO must not block before fstat can reject its type.
        let fd = openat(directoryFD, components.last!, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
        guard fd >= 0 else { throw DictionaryFailure(errno == EACCES || errno == ELOOP ? "permission-required" : "missing") }
        defer { Darwin.close(fd) }
        var info = stat(); guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_size >= 0, lseek(fd, 0, SEEK_CUR) >= 0 else { throw DictionaryFailure("unsupported") }
        return try action(fd)
      }
    }
    if let failure = failure { throw failure }
    guard let result = result else { throw DictionaryFailure("read-failed") }
    return try result.get()
  }
  private func identity(_ fd: Int32, path: String) throws -> DictionaryFile {
    var before = stat(), after = stat()
    guard fstat(fd, &before) == 0, before.st_size >= 0 else { throw DictionaryFailure("read-failed") }
    let size = Int(before.st_size), first = min(4096, size), last = min(4096, size - first)
    var sample = [UInt8](repeating: 0, count: first + last)
    try sample.withUnsafeMutableBytes { buffer in
      if first > 0 { guard pread(fd, buffer.baseAddress, first, 0) == first else { throw DictionaryFailure("read-failed") } }
      if last > 0 { guard pread(fd, buffer.baseAddress?.advanced(by: first), last, off_t(size - last)) == last else { throw DictionaryFailure("read-failed") } }
    }
    guard fstat(fd, &after) == 0, before.st_size == after.st_size, before.st_ino == after.st_ino,
      before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec, before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec else { throw DictionaryFailure("source-changed") }
    let prefix = "\(path):\(before.st_dev):\(before.st_ino):\(size):\(before.st_mtimespec.tv_sec):\(before.st_mtimespec.tv_nsec):"
    let digest = SHA256.hash(data: Data(prefix.utf8) + Data(sample)).map { String(format: "%02x", $0) }.joined()
    return DictionaryFile(path: path, identity: digest, size: UInt64(size))
  }
  private func native(_ s: DictionarySource, record: DictionaryFile, command: DictionaryJSON, work: DictionaryWork) throws -> (DictionaryJSON, Data?) {
    do {
      return try withFolder(s.folderID) { root in
        try readFile(root, record.path) { fd in
          try work.check()
          guard try identity(fd, path: record.path).identity == record.identity else { throw DictionaryFailure("source-changed") }
          let result = try work.run(fd: fd, command: command)
          guard try identity(fd, path: record.path).identity == record.identity else { throw DictionaryFailure("source-changed") }
          try work.check(); return result
        }
      }
    } catch {
      if record.path == s.mdx.path { sourceProblem(s, code: dictionaryError(error)) }
      throw error
    }
  }
  private func revalidatedSource(_ s: DictionarySource, work: DictionaryWork) throws -> DictionarySource {
    var checked = s
    try withFolder(s.folderID) { root in
      try readFile(root, s.mdx.path) { fd in
        let before = try identity(fd, path: s.mdx.path)
        let metadata = try work.run(fd: fd, command: ["operation": "check"]).0
        guard try identity(fd, path: s.mdx.path).identity == before.identity else { throw DictionaryFailure("source-changed") }
        try work.check(); checked.mdx = before
        if let title = metadata["title"] as? String, !title.isEmpty { checked.title = String(title.prefix(256)) }
      }
    }
    return checked
  }
  private func reconcile(_ s: DictionarySource, work: DictionaryWork) throws {
    try work.check()
    let current = try source(s.id)
    guard current.enabled, current.revision == s.revision, current.status == "ready" else { throw DictionaryFailure("source-changed") }
  }
  func link(_ url: URL, reconnect: String?, requestID: String, work: DictionaryWork) throws -> DictionaryJSON {
    try restore(); try work.check()
    guard url.isFileURL else { throw DictionaryFailure("permission-required") }
    let scoped = url.startAccessingSecurityScopedResource()
    guard scoped || dictionaryOwnsDocumentsURL(url) else { throw DictionaryFailure("permission-required") }
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    let values = try url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
    guard values.isDirectory == true, values.isSymbolicLink != true else { throw DictionaryFailure("unsupported") }
    let bookmark = try url.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil)
    guard bookmark.count <= 64 * 1024 else { throw DictionaryFailure("limit-exceeded") }
    let id = reconnect ?? dictionaryID()
    try locked {
      if let reconnect = reconnect {
        guard let i = catalog.folders.firstIndex(where: { $0.id == reconnect }) else { throw DictionaryFailure("missing") }
        catalog.folders[i].bookmark = bookmark; catalog.folders[i].label = String(url.lastPathComponent.prefix(256)); catalog.folders[i].status = "ready"
      } else {
        guard catalog.folders.count < 8 else { throw DictionaryFailure("limit-exceeded") }
        catalog.folders.append(DictionaryFolder(id: id, label: String(url.lastPathComponent.prefix(256)), bookmark: bookmark))
      }
      retire(); try persist()
    }
    try scan(id, requestID: requestID, work: work)
    return try snapshot()
  }
  private func scan(_ folderID: String, requestID: String, work: DictionaryWork) throws {
    let previous = locked {
      let sources = catalog.sources.filter { $0.folderID == folderID }
      for s in sources { recoveryWork[s.id]?.cancel() }
      return sources
    }
    locked { operation = ["requestId": requestID, "folderId": folderID, "phase": "scanning", "partial": false] }; emit()
    var files: [DictionaryFile] = []; var paths: [String] = []; var count = 0
    try withFolder(folderID) { root in
      func visit(_ path: String, depth: Int) throws {
        try work.check(); guard depth <= 8 else { throw DictionaryFailure("limit-exceeded") }
        let directory = try resolved(root, path, directory: true)
        var enumerationError: Error?
        guard let enumerator = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey], options: [.skipsSubdirectoryDescendants, .skipsHiddenFiles], errorHandler: { _, error in enumerationError = error; return false }) else { throw DictionaryFailure("read-failed") }
        for case let url as URL in enumerator {
          try work.check(); count += 1; guard count <= 20_000, files.count < 10_000 else { throw DictionaryFailure("limit-exceeded") }
          let relative = path.isEmpty ? url.lastPathComponent : path + "/" + url.lastPathComponent
          guard dictionaryPath(relative) else { continue }
          let v = try url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
          if v.isSymbolicLink == true { continue }
          if v.isDirectory == true { try visit(relative, depth: depth + 1) }
          else {
            paths.append(relative)
            let extensions = ["mdx", "mdd", "css", "js", "ini", "json", "txt", "xml", "svg", "png", "jpg", "jpeg", "gif", "webp", "woff", "woff2", "ttf", "otf", "mp3", "wav", "ogg", "m4a"]
            if extensions.contains(url.pathExtension.lowercased()) || previous.contains(where: { $0.allows(relative) }) {
              files.append(try readFile(root, relative) { try identity($0, path: relative) })
            }
          }
        }
        if let error = enumerationError { throw error }
      }
      try visit("", depth: 0)
    }
    let mdxs = files.filter { $0.path.lowercased().hasSuffix(".mdx") }.sorted { $0.path < $1.path }
    guard mdxs.count <= 32 else { throw DictionaryFailure("limit-exceeded") }
    var replacements: [DictionarySource] = []
    for mdx in mdxs {
      try work.check()
      let old = previous.first { $0.mdx.path == mdx.path }
      let automatic = old?.assignments == nil || old?.automaticResources == true
      let assignments = automatic ? automaticDictionaryResources(mdx.path, paths: paths) : old?.assignments
      var s = DictionarySource(id: old?.id ?? dictionaryID(), folderID: folderID,
        title: String(((mdx.path as NSString).lastPathComponent as NSString).deletingPathExtension.prefix(256)),
        mdx: mdx, resources: files.filter { file in !file.path.lowercased().hasSuffix(".mdx") && assignments?.contains(where: { $0.allows(file.path) }) == true },
        assignments: assignments, revision: dictionaryID(), order: old?.order ?? replacements.count + locked { catalog.sources.count })
      s.automaticResources = automatic
      s.enabled = old?.enabled ?? false; s.theme = old?.theme ?? "app"
      if let old = old, assignments == old.assignments { s.grantRevision = old.grantRevision }
      else if assignments != nil { s.grantRevision = dictionaryID() }
      guard s.archives.count <= 32 else { throw DictionaryFailure("limit-exceeded") }
      if assignments == nil { s.warnings.append("media-unavailable") }
      if old?.mdx.identity == mdx.identity { s.index = old?.index; s.indexBytes = old?.indexBytes ?? 0 }
      do {
        let metadata = try native(s, record: mdx, command: ["operation": "check"], work: work).0
        if let title = metadata["title"] as? String, !title.isEmpty { s.title = String(title.prefix(256)) }
      } catch { try work.check(); s.status = dictionaryError(error) == "unsupported" ? "unsupported" : "error"; s.code = dictionaryError(error) }
      replacements.append(s)
    }
    try locked {
      try work.check()
      guard catalog.folders.contains(where: { $0.id == folderID }) else { throw DictionaryFailure("cancelled") }
      // Missing sources remain visible/reconnectable instead of silently disappearing.
      let missing = previous.filter { old in !replacements.contains { $0.id == old.id } }.map { old -> DictionarySource in var s = old; s.status = "missing"; s.code = "missing"; s.revision = dictionaryID(); return s }
      let combined = (catalog.sources.filter { $0.folderID != folderID } + replacements + missing).sorted { $0.order < $1.order }
      guard combined.count <= 32 else { throw DictionaryFailure("limit-exceeded") }
      catalog.sources = combined.enumerated().map { i, old in var s = old; s.order = i; return s }
      if let i = catalog.folders.firstIndex(where: { $0.id == folderID }) { catalog.folders[i].status = "ready"; catalog.folders[i].lastScan = Date().timeIntervalSince1970 * 1000 }
      operation?["phase"] = "complete"; retire(); try persist()
    }
    for s in replacements where s.enabled && s.status == "ready" && s.index == nil { try prepare(s.id, requestID: requestID, work: work) }
    cleanIndexes()
  }
  private func prepare(_ id: String, requestID: String, work: DictionaryWork, recover: Bool = false, expectedRevision: String? = nil) throws {
    var s = try source(id)
    let name = dictionaryID() + ".index", destination = indexes.appendingPathComponent(name)
    var published = false
    defer {
      _ = locked { buildingIndexes.remove(name) }
      if !published && FileManager.default.fileExists(atPath: destination.path) { try? FileManager.default.removeItem(at: destination) }
    }
    try locked {
      try work.check()
      guard let i = catalog.sources.firstIndex(where: { $0.id == id }), catalog.sources[i].revision == s.revision else { throw DictionaryFailure("source-changed") }
      if let revision = expectedRevision { guard s.enabled, s.revision == revision else { throw DictionaryFailure("cancelled") } }
      if let previous = recoveryWork[id], previous !== work { previous.cancel() }
      // A new generation fences late reads/older builders without overwriting
      // independent theme/order/enabled changes when its index is published.
      s.revision = dictionaryID(); s.status = "preparing"; s.code = nil
      catalog.sources[i].revision = s.revision; catalog.sources[i].status = "preparing"; catalog.sources[i].code = nil
      buildingIndexes.insert(name)
      retire(); operation = ["requestId": requestID, "phase": "preparing", "partial": false]; try persist()
    }
    do {
      if recover { s = try revalidatedSource(s, work: work) }
      let report = try native(s, record: s.mdx, command: ["operation": "build-index", "destination": destination.path], work: work).0
      guard let bytes = report["bytes"] as? NSNumber, bytes.uint64Value <= 512 * 1024 * 1024 else { throw DictionaryFailure("limit-exceeded") }
      try locked {
        try work.check()
        guard let i = catalog.sources.firstIndex(where: { $0.id == id }), catalog.sources[i].revision == s.revision, catalog.sources[i].enabled == s.enabled else { throw DictionaryFailure("source-changed") }
        let total = catalog.sources.filter { $0.id != id }.reduce(UInt64(0)) { $0 + $1.indexBytes } + bytes.uint64Value
        guard total <= 2 * 1024 * 1024 * 1024 else { throw DictionaryFailure("limit-exceeded") }
        catalog.sources[i].mdx = s.mdx; catalog.sources[i].title = s.title
        catalog.sources[i].index = name; catalog.sources[i].indexBytes = bytes.uint64Value
        catalog.sources[i].status = "ready"; catalog.sources[i].code = nil
        operation?["phase"] = "complete"; try persist(); published = true
      }
      cleanIndexes()
    } catch {
      try? locked {
        if let i = catalog.sources.firstIndex(where: { $0.id == id }), catalog.sources[i].revision == s.revision {
          let code = dictionaryError(error)
          catalog.sources[i].status = ["missing", "permission-required", "unsupported"].contains(code) ? code : "error"
          catalog.sources[i].code = code == "cancelled" ? "read-failed" : code; try persist()
        }
      }
      throw error
    }
  }
  private func cleanIndexes() {
    locked {
      let active = Set(catalog.sources.compactMap(\.index)).union(buildingIndexes)
      guard let children = try? FileManager.default.contentsOfDirectory(at: indexes, includingPropertiesForKeys: nil) else { return }
      for url in children where url.lastPathComponent.hasSuffix(".index") && !active.contains(url.lastPathComponent) { try? FileManager.default.removeItem(at: url) }
    }
  }
  func read(_ r: DictionaryJSON, work: DictionaryWork) throws -> DictionaryJSON {
    let s = try source(dictionaryString(r, "installationId"))
    guard s.enabled, s.status == "ready" else { throw DictionaryFailure(s.code ?? "unsupported") }
    let op = try dictionaryString(r, "operation")
    var command: DictionaryJSON = ["operation": op]
    if let index = s.index { command["index"] = indexes.appendingPathComponent(index).path }
    if op == "lookup" { command["query"] = r["query"]; command["offset"] = r["offset"] }
    else {
      let documentID = try dictionaryString(r, "documentId")
      guard let ref = locked({ references[documentID] }), ref.sourceID == s.id, ref.revision == s.revision, r["revision"] as? String == s.revision else { throw DictionaryFailure("source-changed") }
      command["ordinal"] = ref.ordinal
    }
    let result = try native(s, record: s.mdx, command: command, work: work).0
    return try locked {
      try reconcile(s, work: work)
      recoveryAttempts.remove(s.id)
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
    let s = try source(id); guard s.revision == revision else { throw DictionaryFailure("source-changed") }
    try reconcile(s, work: work)
    try withFolder(s.folderID) { root in try readFile(root, s.mdx.path) { fd in guard try identity(fd, path: s.mdx.path).identity == s.mdx.identity else { throw DictionaryFailure("source-changed") } } }
    return (s.root, s.theme == "dictionary")
  }
  func resource(_ id: String, revision: String, path: String, work: DictionaryWork) throws -> Data {
    guard dictionaryPath(path) else { throw DictionaryFailure("resource-missing") }
    let s = try source(id); guard s.revision == revision else { throw DictionaryFailure("source-changed") }
    _ = try presentation(id, revision: revision, work: work)
    var bytes: Data?
    if s.allows(path) && !path.lowercased().hasSuffix(".mdx") && !path.lowercased().hasSuffix(".mdd") {
      do {
        bytes = try withFolder(s.folderID) { root in try readFile(root, path) { fd in
          let before = try identity(fd, path: path)
          if let expected = s.resources.first(where: { $0.path == path }), expected.identity != before.identity { throw DictionaryFailure("source-changed") }
          let max = path.lowercased().hasSuffix(".css") ? 256 * 1024 : 8 * 1024 * 1024
          guard before.size <= max else { throw DictionaryFailure("limit-exceeded") }
          var data = Data(count: Int(before.size))
          try data.withUnsafeMutableBytes { buffer in
            var position = 0
            while position < buffer.count { try work.check(); let n = pread(fd, buffer.baseAddress?.advanced(by: position), buffer.count - position, off_t(position)); guard n > 0 else { throw DictionaryFailure("read-failed") }; position += n }
          }
          guard try identity(fd, path: path).identity == before.identity else { throw DictionaryFailure("source-changed") }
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
  func request(_ r: DictionaryJSON, work: DictionaryWork) throws -> DictionaryJSON? {
    try restore(); try work.check()
    let op = try dictionaryString(r, "operation")
    if op == "catalog" { return try snapshot() }
    if op == "lookup" || op == "document" { return try read(r, work: work) }
    if op == "retire" { retire(); return nil }
    if op == "refresh" { try scan(dictionaryString(r, "folderId"), requestID: dictionaryString(r, "requestId"), work: work); return try snapshot() }
    if op == "rebuild" { try prepare(dictionaryString(r, "installationId"), requestID: dictionaryString(r, "requestId"), work: work, recover: true); return try snapshot() }
    if op == "resources-list" { return try resourceList(r, work: work) }
    if op == "resources-assign" {
      let s = try source(dictionaryString(r, "installationId")), assignments = try dictionaryAssignments(r["assignments"])
      guard s.grantRevision == r["grantRevision"] as? String else { throw DictionaryFailure("source-changed") }
      try withFolder(s.folderID) { root in for a in assignments { _ = try resolved(root, a.path, directory: a.kind == "directory"); try work.check() } }
      try locked { guard let i = catalog.sources.firstIndex(where: { $0.id == s.id }) else { throw DictionaryFailure("missing") }; catalog.sources[i].assignments = assignments; catalog.sources[i].automaticResources = false; catalog.sources[i].grantRevision = dictionaryID(); catalog.sources[i].revision = dictionaryID(); retire(); try persist() }
      try scan(s.folderID, requestID: dictionaryString(r, "requestId"), work: work); return try snapshot()
    }
    var prepareID: String?
    try locked {
      switch op {
      case "unlink":
        let id = try dictionaryString(r, "folderId")
        for s in catalog.sources where s.folderID == id { recoveryWork[s.id]?.cancel(); recoveryAttempts.remove(s.id) }
        catalog.folders.removeAll { $0.id == id }; catalog.sources.removeAll { $0.folderID == id }; retire()
      case "order":
        let ids = r["installationIds"] as? [String] ?? []
        guard Set(ids) == Set(catalog.sources.map(\.id)) else { throw DictionaryFailure("invalid-request") }
        for i in catalog.sources.indices { catalog.sources[i].order = ids.firstIndex(of: catalog.sources[i].id)! }
      case "enabled", "theme":
        let id = try dictionaryString(r, "installationId")
        guard let i = catalog.sources.firstIndex(where: { $0.id == id }) else { throw DictionaryFailure("missing") }
        if op == "theme" { catalog.sources[i].theme = try dictionaryString(r, "themeMode") }
        else {
          recoveryWork[id]?.cancel(); recoveryAttempts.remove(id)
          catalog.sources[i].enabled = r["enabled"] as? Bool ?? false; retire()
          if catalog.sources[i].enabled && catalog.sources[i].index == nil { prepareID = id }
        }
      default: throw DictionaryFailure("invalid-request")
      }
      try persist()
    }
    if let id = prepareID { try prepare(id, requestID: r["requestId"] as? String ?? dictionaryID(), work: work) }
    if op == "unlink" { cleanIndexes() }
    return try snapshot()
  }
  private func resourceList(_ r: DictionaryJSON, work: DictionaryWork) throws -> DictionaryJSON {
    let s = try source(dictionaryString(r, "installationId")), path = try dictionaryString(r, "directory")
    let entries: [DictionaryJSON] = try withFolder(s.folderID) { root in
      let url = try resolved(root, path, directory: true)
      var enumerationError: Error?
      guard let enumerator = FileManager.default.enumerator(at: url, includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey], options: [.skipsSubdirectoryDescendants, .skipsHiddenFiles], errorHandler: { _, error in enumerationError = error; return false }) else { throw DictionaryFailure("read-failed") }
      var rows: [DictionaryJSON] = []
      for case let child as URL in enumerator {
        try work.check(); guard rows.count < 20_000 else { throw DictionaryFailure("limit-exceeded") }
        let p = path.isEmpty ? child.lastPathComponent : path + "/" + child.lastPathComponent
        let v = try child.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        if dictionaryPath(p) && v.isSymbolicLink != true { rows.append(["kind": v.isDirectory == true ? "directory" : "file", "path": p]) }
      }
      if let error = enumerationError { throw error }
      return rows.sorted { ($0["path"] as? String ?? "") < ($1["path"] as? String ?? "") }
    }
    let offset = (r["offset"] as? NSNumber)?.intValue ?? 0
    var response: DictionaryJSON = ["installationId": s.id, "directory": path, "grantRevision": s.grantRevision,
      "assignments": s.assignments?.map { ["kind": $0.kind, "path": $0.path] } ?? [], "entries": Array(entries.dropFirst(offset).prefix(128))]
    if offset + 128 < entries.count { response["nextOffset"] = offset + 128 }; return response
  }
}

private func dictionaryOwnsDocumentsURL(_ url: URL) -> Bool {
  // An app's own Documents folder needs no security-scope extension. This is
  // still native-only picker authority, not a JS-provided filesystem path.
  let root = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].resolvingSymlinksInPath().standardizedFileURL.path
  let path = url.resolvingSymlinksInPath().standardizedFileURL.path
  return path == root || path.hasPrefix(root + "/")
}
private func boundedData(_ url: URL, max: Int) throws -> Data {
  let handle = try FileHandle(forReadingFrom: url); defer { try? handle.close() }
  guard let data = try handle.read(upToCount: max + 1), data.count <= max else { throw DictionaryFailure("limit-exceeded") }
  return data
}

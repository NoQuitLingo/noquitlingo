import Foundation
import Darwin

struct DictionaryGenerationPointer: Codable {
  var version = 1
  let generation: String
}
struct DictionaryGenerationSnapshot: Codable {
  var version = 1
  let generation: String
  var catalog: DictionaryCatalog
}
func dictionaryLookupGroup() throws -> (String, URL) {
  guard let group = Bundle.main.object(forInfoDictionaryKey: "NoQuitLingoStandaloneLookupAppGroup") as? String,
    let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { throw DictionaryFailure("unsupported") }
  return (group, container.appendingPathComponent("StandaloneLookup", isDirectory: true))
}
func dictionaryBoundedData(_ url: URL, max: Int) throws -> Data {
  let fd = Darwin.open(url.path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
  guard fd >= 0 else { throw DictionaryFailure("missing") }; defer { Darwin.close(fd) }
  var info = stat()
  guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
    info.st_size >= 0, info.st_size <= max else { throw DictionaryFailure("limit-exceeded") }
  var data = Data(count: Int(info.st_size))
  try data.withUnsafeMutableBytes { buffer in
    var offset = 0
    while offset < buffer.count {
      let count = pread(fd, buffer.baseAddress?.advanced(by: offset), buffer.count - offset, off_t(offset))
      guard count > 0 else { throw DictionaryFailure("read-failed") }; offset += count
    }
  }
  return data
}
func dictionaryGenerationPointer(_ area: URL, name: String = "current.json") throws -> String {
  let pointer = try JSONDecoder().decode(DictionaryGenerationPointer.self, from: dictionaryBoundedData(area.appendingPathComponent(name), max: 4096))
  guard pointer.version == 1, dictionaryIsID(pointer.generation), pointer.generation.count == 32 else { throw DictionaryFailure("invalid-request") }
  return pointer.generation
}
func validateDictionaryReadCatalog(_ catalog: DictionaryCatalog) throws {
  guard catalog.version == 1, catalog.folders.count <= 8, catalog.sources.count <= 32,
    Set(catalog.folders.map(\.id)).count == catalog.folders.count,
    Set(catalog.sources.map(\.id)).count == catalog.sources.count else { throw DictionaryFailure("invalid-request") }
  for folder in catalog.folders {
    guard dictionaryIsID(folder.id), folder.bookmark.count <= 64 * 1024, folder.label.count <= 256 else { throw DictionaryFailure("invalid-request") }
  }
  var total: UInt64 = 0
  for source in catalog.sources {
    guard dictionaryIsID(source.id), dictionaryIsID(source.revision), dictionaryIsID(source.grantRevision),
      catalog.folders.contains(where: { $0.id == source.folderID }), (0..<32).contains(source.order),
      source.title.count <= 256, source.resources.count <= 10000, ["app", "dictionary"].contains(source.theme),
      source.indexBytes <= 512 * 1024 * 1024 else { throw DictionaryFailure("invalid-request") }
    for file in [source.mdx] + source.resources { guard dictionaryPath(file.path), file.identity.count == 64 else { throw DictionaryFailure("invalid-request") } }
    if let assignments = source.assignments { _ = try dictionaryAssignments(assignments.map { ["kind": $0.kind, "path": $0.path] }) }
    if let index = source.index {
      guard index.hasSuffix(".index"), dictionaryIsID(String(index.dropLast(6))) else { throw DictionaryFailure("invalid-request") }
    } else { guard source.indexBytes == 0 else { throw DictionaryFailure("invalid-request") } }
    total += source.indexBytes; guard total <= 2 * 1024 * 1024 * 1024 else { throw DictionaryFailure("limit-exceeded") }
  }
}

/// A kernel advisory lock, not a process-local mutex. The app never removes a
/// generation while any process owns its shared lease. Reader jobs retain their
/// backing (and this descriptor) until actual I/O returns, not just cancellation.
final class DictionaryGenerationLease {
  let area: URL
  let directory: URL
  let snapshot: DictionaryGenerationSnapshot
  private let descriptor: Int32
  private init(area: URL, directory: URL, descriptor: Int32, snapshot: DictionaryGenerationSnapshot) {
    self.area = area; self.directory = directory; self.descriptor = descriptor; self.snapshot = snapshot
  }
  deinit { _ = flock(descriptor, LOCK_UN); Darwin.close(descriptor) }
  static func acquire(_ area: URL) throws -> DictionaryGenerationLease {
    // A publisher may replace the pointer between our first read and lock.
    // Retry only this catalog acquisition, never a retired selected-text query.
    for _ in 0..<2 {
      let id = try dictionaryGenerationPointer(area)
      guard try dictionaryGenerationPointer(area, name: "admission.json") == id else { throw DictionaryFailure("source-changed") }
      let directory = area.appendingPathComponent("generations", isDirectory: true).appendingPathComponent(id, isDirectory: true)
      let fd = Darwin.open(directory.appendingPathComponent(".lease").path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
      guard fd >= 0 else { continue }
      var transferred = false
      defer { if !transferred { _ = flock(fd, LOCK_UN); Darwin.close(fd) } }
      guard flock(fd, LOCK_SH | LOCK_NB) == 0 else { continue }
      guard try dictionaryGenerationPointer(area) == id,
        try dictionaryGenerationPointer(area, name: "admission.json") == id else { continue }
      let value = try JSONDecoder().decode(DictionaryGenerationSnapshot.self, from: dictionaryBoundedData(directory.appendingPathComponent("catalog.json"), max: 2 * 1024 * 1024))
      guard value.version == 1, value.generation == id else { throw DictionaryFailure("invalid-request") }
      try validateDictionaryReadCatalog(value.catalog)
      for source in value.catalog.sources {
        if let index = source.index {
          let attributes = try directory.appendingPathComponent("indexes", isDirectory: true).appendingPathComponent(index).resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
          guard attributes.isRegularFile == true, attributes.isSymbolicLink != true,
            attributes.fileSize.map({ UInt64($0) == source.indexBytes }) == true else { throw DictionaryFailure("source-changed") }
        }
      }
      transferred = true
      return DictionaryGenerationLease(area: area, directory: directory, descriptor: fd, snapshot: value)
    }
    throw DictionaryFailure("source-changed")
  }
  func check() throws {
    guard try dictionaryGenerationPointer(area) == snapshot.generation,
      try dictionaryGenerationPointer(area, name: "admission.json") == snapshot.generation else { throw DictionaryFailure("source-changed") }
  }
  static func collect(_ area: URL, keeping: String) {
    let generations = area.appendingPathComponent("generations", isDirectory: true)
    guard let children = try? FileManager.default.contentsOfDirectory(at: generations, includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey]) else { return }
    for directory in children where directory.lastPathComponent != keeping && directory.lastPathComponent.count == 32 && dictionaryIsID(directory.lastPathComponent) {
      guard let values = try? directory.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey]), values.isDirectory == true, values.isSymbolicLink != true else { continue }
      let fd = Darwin.open(directory.appendingPathComponent(".lease").path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
      guard fd >= 0 else { continue }
      defer { _ = flock(fd, LOCK_UN); Darwin.close(fd) }
      // Includes opens racing with cleanup: a reader must acquire its SH lock
      // before it reads the manifest/index, otherwise it retries the new head.
      guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { continue }
      try? FileManager.default.removeItem(at: directory)
    }
  }
}

/// No mutable catalog, discovery, recovery, index building or app singleton.
/// A fresh extension session obtains a read-only immutable generation lease.
final class SharedDictionaryReader: DictionaryReading, DictionaryReadBacking {
  let lease: DictionaryGenerationLease
  private var engineStorage: DictionaryReadEngine?
  private let lock = NSLock()
  private var engine: DictionaryReadEngine {
    lock.lock(); defer { lock.unlock() }
    if let value = engineStorage { return value }
    let value = DictionaryReadEngine(backing: self, includeDisabledSources: true); engineStorage = value; return value
  }
  private var jobs: [String: DictionaryWork] = [:]
  private var retired = false
  var isAvailable: Bool {
    guard #available(iOS 18.4, *) else { return false }
    return Bundle.main.object(forInfoDictionaryKey: "NoQuitLingoLinkedDictionariesEnabled") as? Bool != false
  }
  init(lease: DictionaryGenerationLease) { self.lease = lease }
  var sources: [DictionarySource] {
    guard isAvailable else { return [] }
    // Enabled sources retain priority in Share, but linking is the grant.
    return lease.snapshot.catalog.sources.sorted {
      if $0.enabled != $1.enabled { return $0.enabled }
      return $0.order < $1.order
    }
  }
  func admit(_ id: String) throws -> DictionaryWork {
    lock.lock(); defer { lock.unlock() }
    guard !retired, jobs[id] == nil, jobs.count < 8 else { throw DictionaryFailure("cancelled") }
    try lease.check(); let work = try DictionaryWork(); jobs[id] = work; return work
  }
  func finish(_ id: String) { lock.lock(); jobs.removeValue(forKey: id); lock.unlock() }
  func retire() { lock.lock(); retired = true; let work = Array(jobs.values); lock.unlock(); work.forEach { $0.cancel() }; engine.retire() }
  func source(_ id: String) throws -> DictionarySource {
    try lease.check()
    guard let source = sources.first(where: { $0.id == id }) else { throw DictionaryFailure("missing") }; return source
  }
  func withFolder<T>(_ id: String, _ action: (URL) throws -> T) throws -> T {
    try lease.check()
    guard let folder = lease.snapshot.catalog.folders.first(where: { $0.id == id }) else { throw DictionaryFailure("missing") }
    var stale = false
    let root = try URL(resolvingBookmarkData: folder.bookmark, options: .withoutUI, relativeTo: nil, bookmarkDataIsStale: &stale)
    guard root.isFileURL, root.startAccessingSecurityScopedResource() else { throw DictionaryFailure("permission-required") }
    defer { root.stopAccessingSecurityScopedResource() }
    // Refresh/reconnection belongs to the app. Never mutate the grant here.
    let result = try action(root.resolvingSymlinksInPath().standardizedFileURL)
    try lease.check(); return result
  }
  func indexURL(_ source: DictionarySource) -> URL? { source.index.map { lease.directory.appendingPathComponent("indexes", isDirectory: true).appendingPathComponent($0) } }
  func reconcile(_ source: DictionarySource, work: DictionaryWork) throws { try work.check(); try lease.check() }
  func sourceProblem(_ source: DictionarySource, code: String) {}
  func didRead(_ source: DictionarySource) {}
  func read(_ request: DictionaryJSON, work: DictionaryWork) throws -> DictionaryJSON { try engine.read(request, work: work) }
  func presentation(_ id: String, revision: String, work: DictionaryWork) throws -> (String, Bool) { try engine.presentation(id, revision: revision, work: work) }
  func resource(_ id: String, revision: String, path: String, work: DictionaryWork) throws -> Data { try engine.resource(id, revision: revision, path: path, work: work) }
}

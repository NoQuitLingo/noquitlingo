import Foundation
import Darwin

private final class DictionaryIndexDescriptor {
  let descriptor: Int32
  let size: UInt64
  init(url: URL, size: UInt64) throws {
    let fd = Darwin.open(url.path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
    guard fd >= 0 else { throw DictionaryFailure("read-failed") }
    var info = stat()
    guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
      info.st_size >= 0, UInt64(info.st_size) == size, size <= 512 * 1024 * 1024 else { Darwin.close(fd); throw DictionaryFailure("source-changed") }
    self.descriptor = fd; self.size = size
  }
  deinit { Darwin.close(descriptor) }
}
private final class DictionaryPublicationJob {
  let id = dictionaryID()
  let area: URL
  var catalog: DictionaryCatalog
  var indexes: [String: DictionaryIndexDescriptor] = [:]
  init(area: URL, catalog: DictionaryCatalog, indexes: URL) {
    self.area = area; self.catalog = catalog
    for i in self.catalog.sources.indices {
      let source = self.catalog.sources[i]
      // Share can read any linked source; preserve an already-built index even
      // when the source is not selected in the containing app.
      guard source.status == "ready", let name = source.index else {
        self.catalog.sources[i].index = nil; self.catalog.sources[i].indexBytes = 0; continue
      }
      do {
        guard name.hasSuffix(".index"), dictionaryIsID(String(name.dropLast(6))) else { throw DictionaryFailure("invalid-request") }
        if self.indexes[name] == nil { self.indexes[name] = try DictionaryIndexDescriptor(url: indexes.appendingPathComponent(name), size: source.indexBytes) }
      } catch {
        self.catalog.sources[i].index = nil; self.catalog.sources[i].indexBytes = 0
        self.catalog.sources[i].status = "error"; self.catalog.sources[i].code = "read-failed"
      }
    }
  }
}

/// App-only projection. Originals never move or copy; only existing derived
/// indexes are copied, off the state/UI lock, into immutable read generations.
/// Pending publications coalesce; descriptors pin an old app index even if the
/// app unlinks its pathname while the asynchronous copy is still running.
final class DictionarySharedPublication {
  static let shared = DictionarySharedPublication()
  private let queue = DispatchQueue(label: "lumoralingo.lookup-catalog-publication", qos: .utility)
  private let lock = NSLock()
  private var expected: String?
  private var pending: DictionaryPublicationJob?
  private var draining = false
  func schedule(catalog: DictionaryCatalog, indexes: URL) {
    guard let (_, area) = try? dictionaryLookupGroup() else { return }
    let job = DictionaryPublicationJob(area: area, catalog: catalog, indexes: indexes)
    lock.lock()
    do {
      try FileManager.default.createDirectory(at: area, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
      var root = area; var values = URLResourceValues(); values.isExcludedFromBackup = true; try root.setResourceValues(values)
      // Withdraw the old generation BEFORE queueing slow copies. A source
      // removal/order/grant change cannot leave old readers admitted meanwhile.
      let pointer = try JSONEncoder().encode(DictionaryGenerationPointer(generation: job.id))
      try pointer.write(to: area.appendingPathComponent("admission.json"), options: .atomic)
      expected = job.id; pending = job
      LookupSharedState.signalCatalogChange()
      if !draining { draining = true; queue.async { self.drain() } }
    } catch {
      expected = nil; pending = nil
      // A full disk must not keep an obsolete generation admitted. Removing a
      // small pointer does not allocate replacement storage; reads fail closed.
      try? FileManager.default.removeItem(at: area.appendingPathComponent("admission.json"))
    }
    lock.unlock()
  }
  private func isCurrent(_ id: String) -> Bool { lock.lock(); defer { lock.unlock() }; return expected == id }
  private func drain() {
    while true {
      lock.lock()
      guard let job = pending else { draining = false; lock.unlock(); return }
      pending = nil; lock.unlock()
      publish(job)
    }
  }
  private func publish(_ job: DictionaryPublicationJob) {
    let directory = job.area.appendingPathComponent("generations", isDirectory: true).appendingPathComponent(job.id, isDirectory: true)
    var published = false
    defer { if !published { try? FileManager.default.removeItem(at: directory) } }
    do {
      guard isCurrent(job.id) else { return }
      let indexes = directory.appendingPathComponent("indexes", isDirectory: true)
      try FileManager.default.createDirectory(at: indexes, withIntermediateDirectories: true)
      let lease = Darwin.open(directory.appendingPathComponent(".lease").path, O_CREAT | O_EXCL | O_RDONLY | O_CLOEXEC | O_NOFOLLOW, 0o600)
      guard lease >= 0 else { throw DictionaryFailure("read-failed") }; Darwin.close(lease)
      let previous = (try? dictionaryGenerationPointer(job.area)).map {
        job.area.appendingPathComponent("generations", isDirectory: true).appendingPathComponent($0, isDirectory: true).appendingPathComponent("indexes", isDirectory: true)
      }
      for (name, input) in job.indexes {
        guard isCurrent(job.id) else { throw DictionaryFailure("cancelled") }
        do {
          let destination = indexes.appendingPathComponent(name)
          // Index names identify immutable native builds. Reuse the previous
          // generation's derived inode for theme/order/catalog-only changes;
          // never re-copy a large corpus index on every app launch. Each new
          // directory owns a hard link, still protected by its generation lease.
          let old = previous?.appendingPathComponent(name)
          let values = old.flatMap { try? $0.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]) }
          if let old = old, values?.isRegularFile == true, values?.isSymbolicLink != true,
            values?.fileSize.map({ UInt64($0) == input.size }) == true,
            (try? FileManager.default.linkItem(at: old, to: destination)) != nil {}
          else { try copy(input, to: destination, current: { self.isCurrent(job.id) }) }
        }
        catch {
          guard isCurrent(job.id) else { throw DictionaryFailure("cancelled") }
          try? FileManager.default.removeItem(at: indexes.appendingPathComponent(name))
          for i in job.catalog.sources.indices where job.catalog.sources[i].index == name {
            job.catalog.sources[i].index = nil; job.catalog.sources[i].indexBytes = 0
            job.catalog.sources[i].status = "error"; job.catalog.sources[i].code = "read-failed"
          }
        }
      }
      try validateDictionaryReadCatalog(job.catalog)
      let bytes = try JSONEncoder().encode(DictionaryGenerationSnapshot(generation: job.id, catalog: job.catalog))
      guard bytes.count <= 2 * 1024 * 1024 else { throw DictionaryFailure("limit-exceeded") }
      try bytes.write(to: directory.appendingPathComponent("catalog.json"), options: .atomic)
      lock.lock()
      do {
        guard expected == job.id else { throw DictionaryFailure("cancelled") }
        let pointer = try JSONEncoder().encode(DictionaryGenerationPointer(generation: job.id))
        try pointer.write(to: job.area.appendingPathComponent("current.json"), options: .atomic)
        published = true
      } catch { lock.unlock(); throw error }
      lock.unlock()
      DictionaryGenerationLease.collect(job.area, keeping: job.id)
      LookupSharedState.signalCatalogChange()
    } catch {
      // No paths, grant payloads or publisher/query data in logs. The admission
      // pointer remains different/missing; consumers show unavailable, never an
      // obsolete catalog. The app retains normal dictionary ownership/recovery.
    }
  }
  private func copy(_ input: DictionaryIndexDescriptor, to url: URL, current: () -> Bool) throws {
    let output = Darwin.open(url.path, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC | O_NOFOLLOW, 0o600)
    guard output >= 0 else { throw DictionaryFailure("read-failed") }; defer { Darwin.close(output) }
    var buffer = [UInt8](repeating: 0, count: 64 * 1024)
    var offset: UInt64 = 0
    while offset < input.size {
      guard current() else { throw DictionaryFailure("cancelled") }
      let wanted = Int(min(UInt64(buffer.count), input.size - offset))
      let count = buffer.withUnsafeMutableBytes { pread(input.descriptor, $0.baseAddress, wanted, off_t(offset)) }
      if count < 0 && errno == EINTR { continue }
      guard count > 0 else { throw DictionaryFailure("read-failed") }
      try buffer.withUnsafeBytes { bytes in
        var written = 0
        while written < count {
          let n = Darwin.write(output, bytes.baseAddress?.advanced(by: written), count - written)
          if n < 0 && errno == EINTR { continue }
          guard n > 0 else { throw DictionaryFailure("read-failed") }; written += n
        }
      }
      offset += UInt64(count)
    }
    guard current(), fsync(output) == 0 else { throw DictionaryFailure("read-failed") }
  }
}

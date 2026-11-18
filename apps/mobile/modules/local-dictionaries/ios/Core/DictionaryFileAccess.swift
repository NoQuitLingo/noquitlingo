import Foundation
import CryptoKit
import Darwin

/// Coordinated read-only descriptor access, shared by app and extension.
enum DictionaryFileAccess {
  static func resolved(_ root: URL, _ path: String, directory: Bool = false) throws -> URL {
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
  static func readFile<T>(_ root: URL, _ path: String, _ action: (Int32) throws -> T) throws -> T {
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
  static func identity(_ fd: Int32, path: String) throws -> DictionaryFile {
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
}

import UIKit
import UniformTypeIdentifiers
import CryptoKit
import Darwin

/// Temporary, explicitly opted-in feasibility host. No React, app launch,
/// credentials, clipboard, page fetch, index builder or selected-text storage.
final class LookupAccessProbeViewController: UIViewController {
  private let stateLock = NSLock()
  private var retired = false
  private let status = UILabel()

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    let done = UIButton(type: .system)
    done.setTitle("Done", for: .normal)
    done.addTarget(self, action: #selector(finish), for: .touchUpInside)
    status.numberOfLines = 0
    status.font = .preferredFont(forTextStyle: .body)
    status.adjustsFontForContentSizeCategory = true
    status.text = "Lookup file-access feasibility check…"
    let stack = UIStackView(arrangedSubviews: [done, status])
    stack.axis = .vertical; stack.spacing = 16; stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
      stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20),
      stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
      done.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
    ])
    let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
    // A URL provider's optional text fallback is not an actual text selection.
    let acceptedText = providers.contains {
      !$0.hasItemConformingToTypeIdentifier(UTType.url.identifier) &&
      $0.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
    }
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in self?.probe(acceptedText: acceptedText) }
  }
  override func viewWillDisappear(_ animated: Bool) { super.viewWillDisappear(animated); retire() }
  private func retire() { stateLock.lock(); retired = true; stateLock.unlock() }
  private func current() -> Bool { stateLock.lock(); defer { stateLock.unlock() }; return !retired }
  @objc private func finish() { retire(); extensionContext?.completeRequest(returningItems: [], completionHandler: nil) }

  private func probe(acceptedText: Bool) {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "NoQuitLingoStandaloneLookupAppGroup") as? String,
      let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { show("App Group unavailable."); return }
    let area = container.appendingPathComponent("LookupAccessProbe", isDirectory: true)
    var receipt: [String: Any] = ["version": 1, "extensionPID": getpid(), "acceptedText": acceptedText,
      "readerJobs": 1, "directHTTPRequests": 0, "selectedTextPersisted": false]
    do {
      guard acceptedText else { throw ProbeFailure() }
      let file = try FileHandle(forReadingFrom: area.appendingPathComponent("grant.json"))
      defer { try? file.close() }
      guard let data = try file.read(upToCount: 2 * 1024 * 1024 + 1), data.count <= 2 * 1024 * 1024,
        let snapshot = try JSONSerialization.jsonObject(with: data) as? [String: Any], snapshot["version"] as? Int == 1,
        snapshot["ownerBundleID"] as? String == Bundle.main.object(forInfoDictionaryKey: "NoQuitLingoContainingBundleIdentifier") as? String,
        snapshot["externalFolder"] as? Bool == true,
        let bookmarkString = snapshot["bookmark"] as? String, let bookmark = Data(base64Encoded: bookmarkString), bookmark.count <= 64 * 1024,
        let files = snapshot["files"] as? [[String: String]], files.count == 3, Set(files.compactMap { $0["kind"] }) == Set(["mdx", "mdd", "sidecar"]) else { throw ProbeFailure() }
      receipt["ownerPID"] = snapshot["ownerPID"]
      var stale = false
      let root = try URL(resolvingBookmarkData: bookmark, options: .withoutUI, relativeTo: nil, bookmarkDataIsStale: &stale)
      guard root.isFileURL, root.startAccessingSecurityScopedResource() else { throw ProbeFailure() }
      defer { root.stopAccessingSecurityScopedResource() }
      receipt["scopeAcquired"] = true; receipt["staleBookmark"] = stale
      var reads: [[String: Any]] = []
      for item in files {
        guard current(), let path = item["path"], let expected = item["headerSHA256"] else { throw ProbeFailure() }
        let bytes = try header(root: root, path: path)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        guard digest == expected else { throw ProbeFailure() }
        reads.append(["kind": item["kind"]!, "bytes": bytes.count, "matchesMainRead": true])
      }
      receipt["reads"] = reads; receipt["passed"] = true
      guard current() else { return }
      let output = try JSONSerialization.data(withJSONObject: receipt, options: [.sortedKeys])
      try output.write(to: area.appendingPathComponent("receipt.json"), options: .atomic)
      show("MDX, MDD and sidecar: readable.\nOriginal headers match the app's read.\nExtension PID: \(getpid())\nMain-process termination is verified by the external harness.")
    } catch {
      receipt["passed"] = false
      if current(), let output = try? JSONSerialization.data(withJSONObject: receipt, options: [.sortedKeys]) {
        try? output.write(to: area.appendingPathComponent("receipt.json"), options: .atomic)
      }
      show(acceptedText ? "File access gate failed. No local-dictionary parity claim." : "No plain text selection. No lookup, clipboard access or page fetch.")
    }
  }
  private func show(_ text: String) { DispatchQueue.main.async { [weak self] in guard let self, self.current() else { return }; self.status.text = text } }

  private func header(root: URL, path: String) throws -> Data {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    guard !parts.isEmpty, parts.count <= 10, parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." && !$0.contains("\\") && !$0.contains("\0") }) else { throw ProbeFailure() }
    let canonical = root.resolvingSymlinksInPath().standardizedFileURL
    let url = canonical.appendingPathComponent(path)
    var result: Result<Data, Error>?
    var coordinationError: NSError?
    NSFileCoordinator(filePresenter: nil).coordinate(readingItemAt: url, options: .withoutChanges, error: &coordinationError) { coordinated in
      result = Result {
        guard coordinated.standardizedFileURL == url else { throw ProbeFailure() }
        var directory = Darwin.open(canonical.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW)
        guard directory >= 0 else { throw ProbeFailure() }; defer { Darwin.close(directory) }
        for part in parts.dropLast() {
          let next = openat(directory, part, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW)
          guard next >= 0 else { throw ProbeFailure() }; Darwin.close(directory); directory = next
        }
        let fd = openat(directory, parts.last!, O_RDONLY | O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW)
        guard fd >= 0 else { throw ProbeFailure() }; defer { Darwin.close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_size > 0 else { throw ProbeFailure() }
        var bytes = [UInt8](repeating: 0, count: min(64, Int(info.st_size)))
        let count = bytes.withUnsafeMutableBytes { pread(fd, $0.baseAddress, $0.count, 0) }
        guard count == bytes.count else { throw ProbeFailure() }
        return Data(bytes)
      }
    }
    if let coordinationError { throw coordinationError }
    guard let result else { throw ProbeFailure() }; return try result.get()
  }
}
private struct ProbeFailure: Error {}

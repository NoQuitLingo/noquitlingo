import XCTest
import WebKit
@testable import LocalDictionaries

final class DictionaryTests: XCTestCase {
  private func corpus() throws -> URL {
    let root = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("DictionaryTest-" + UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    for name in ["example.mdx", "example.mdd", "example.css"] {
      guard let source = Bundle(for: Self.self).url(forResource: (name as NSString).deletingPathExtension, withExtension: (name as NSString).pathExtension) else { throw DictionaryFailure("missing") }
      try FileManager.default.copyItem(at: source, to: root.appendingPathComponent(name))
    }
    addTeardownBlock { try? FileManager.default.removeItem(at: root) }
    return root
  }
  private func firstSource(_ catalog: DictionaryJSON) throws -> DictionaryJSON {
    try XCTUnwrap((catalog["sources"] as? [DictionaryJSON])?.first)
  }
  private func lookup(_ store: DictionaryStore, id: String, word: String, work: DictionaryWork) throws -> DictionaryJSON {
    try store.read(["operation": "lookup", "installationId": id, "query": word, "offset": 0], work: work)
  }
  private func documentID(_ lookup: DictionaryJSON) throws -> String {
    let body = try XCTUnwrap(lookup["body"] as? DictionaryJSON)
    return try XCTUnwrap((body["documents"] as? [DictionaryJSON])?.first?["documentId"] as? String)
  }
  private func waitUntilReady(_ store: DictionaryStore) throws -> DictionaryJSON {
    let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
      guard let catalog = try? store.snapshot(), let source = try? self.firstSource(catalog) else { return false }
      return source["status"] as? String == "ready"
    }, object: nil)
    wait(for: [ready], timeout: 20)
    return try firstSource(store.snapshot())
  }
  private func saveStaleIdentity(_ area: URL, enabled: Bool) throws {
    let url = area.appendingPathComponent("catalog.json")
    var catalog = try dictionaryObject(Data(contentsOf: url))
    var sources = try XCTUnwrap(catalog["sources"] as? [DictionaryJSON])
    var mdx = try XCTUnwrap(sources[0]["mdx"] as? DictionaryJSON)
    mdx["identity"] = String(repeating: "0", count: 64)
    sources[0]["mdx"] = mdx; sources[0]["status"] = "error"; sources[0]["code"] = "source-changed"; sources[0]["enabled"] = enabled
    catalog["sources"] = sources
    try dictionaryJSON(catalog).write(to: url, options: .atomic)
  }
  func testStaleIdentityRecoversOnSourceRetryAndAutomaticallyWithoutFolderRefresh() throws {
    let root = try corpus(), area = FileManager.default.temporaryDirectory.appendingPathComponent("DictionaryState-" + UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: area) }
    let original = try Data(contentsOf: root.appendingPathComponent("example.mdx"))
    let store = DictionaryStore(area: area), work = try DictionaryWork()
    let source = try firstSource(store.link(root, reconnect: nil, requestID: "link", work: work)), id = try dictionaryString(source, "installationId")
    _ = try store.request(["operation": "enabled", "installationId": id, "enabled": true], work: work)
    _ = try store.request(["operation": "theme", "installationId": id, "themeMode": "dictionary"], work: work)
    let configured = try firstSource(store.snapshot())
    try saveStaleIdentity(area, enabled: true)
    let retry = DictionaryStore(area: area)
    guard (try? retry.request(["operation": "rebuild", "installationId": id, "requestId": "retry"], work: work)) != nil else {
      let failed = try firstSource(retry.snapshot())
      XCTFail("Source retry did not recover stale identity: \(failed["code"] as? String ?? "unknown")")
      return
    }
    XCTAssertEqual(try lookup(retry, id: id, word: "apple", work: work)["status"] as? String, "found")

    try saveStaleIdentity(area, enabled: true)
    let automatic = DictionaryStore(area: area)
    let recovered = try waitUntilReady(automatic)
    XCTAssertEqual(try lookup(automatic, id: id, word: "apple", work: work)["status"] as? String, "found")
    XCTAssertEqual(recovered["resourceGrantRevision"] as? String, configured["resourceGrantRevision"] as? String)
    XCTAssertEqual(recovered["themeMode"] as? String, "dictionary")
    XCTAssertEqual(recovered["enabled"] as? Bool, true)
    XCTAssertEqual(recovered["order"] as? Int, configured["order"] as? Int)
    XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent("example.mdx")), original)

    try saveStaleIdentity(area, enabled: false)
    let disabled = try firstSource(DictionaryStore(area: area).snapshot())
    XCTAssertEqual(disabled["enabled"] as? Bool, false)
    XCTAssertEqual(disabled["status"] as? String, "error")
  }
  func testNativeCatalogIndexResourceGrantsRestoreAndOriginals() throws {
    let root = try corpus(), area = FileManager.default.temporaryDirectory.appendingPathComponent("DictionaryState-" + UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: area) }
    let original = try Data(contentsOf: root.appendingPathComponent("example.mdx"))
    let store = DictionaryStore(area: area), work = try DictionaryWork()
    let catalog = try store.link(root, reconnect: nil, requestID: "link", work: work)
    let source = try firstSource(catalog), id = try dictionaryString(source, "installationId")
    XCTAssertEqual(source["enabled"] as? Bool, false)
    _ = try store.request(["operation": "enabled", "installationId": id, "enabled": true], work: work)
    let found = try lookup(store, id: id, word: "apple", work: work), revision = try dictionaryString(found, "revision")
    XCTAssertEqual(found["status"] as? String, "found")
    let doc = try store.read(["operation": "document", "installationId": id, "revision": revision, "documentId": documentID(found)], work: work)
    XCTAssertTrue((doc["text"] as? String ?? "").contains("Apple"))
    XCTAssertEqual(source["resourcesConfigured"] as? Bool, true)
    XCTAssertEqual(try store.resource(id, revision: revision, path: "img/test.gif", work: work).prefix(6), Data("GIF89a".utf8))
    XCTAssertFalse(try store.resource(id, revision: revision, path: "example.css", work: work).isEmpty)
    _ = try store.request(["operation": "resources-assign", "installationId": id, "grantRevision": source["resourceGrantRevision"]!, "requestId": "assign", "assignments": [["kind": "file", "path": "example.mdd"], ["kind": "file", "path": "example.css"]]], work: work)
    let current = try firstSource(store.snapshot()), currentRevision = try dictionaryString(current, "revision")
    XCTAssertThrowsError(try store.read(["operation": "document", "installationId": id, "revision": revision, "documentId": documentID(found)], work: work))
    XCTAssertEqual(try store.resource(id, revision: currentRevision, path: "img/test.gif", work: work).prefix(6), Data("GIF89a".utf8))
    let wave = try store.resource(id, revision: currentRevision, path: "audio/test.spx", work: work)
    XCTAssertEqual(wave.prefix(4), Data("RIFF".utf8))
    XCTAssertTrue(try dictionaryMedia("test.spx", bytes: wave).audio)
    XCTAssertThrowsError(try store.resource(id, revision: currentRevision, path: "../example.mdx", work: work))
    let restored = DictionaryStore(area: area)
    XCTAssertEqual(try firstSource(restored.snapshot())["enabled"] as? Bool, true)
    XCTAssertEqual(try restored.resource(id, revision: currentRevision, path: "img/test.gif", work: work).prefix(6), Data("GIF89a".utf8))
    XCTAssertEqual(try lookup(restored, id: id, word: "unseen", work: work)["status"] as? String, "found")
    let dup = try lookup(restored, id: id, word: "dup", work: work)
    XCTAssertEqual((dup["body"] as? DictionaryJSON)?["total"] as? Int, 2)
    _ = try restored.request(["operation": "resources-assign", "installationId": id, "grantRevision": current["resourceGrantRevision"]!, "requestId": "empty", "assignments": []], work: work)
    _ = try restored.request(["operation": "refresh", "folderId": source["folderId"]!, "requestId": "refresh"], work: work)
    let empty = try firstSource(restored.snapshot())
    XCTAssertEqual(empty["resourcesConfigured"] as? Bool, true)
    XCTAssertThrowsError(try restored.resource(id, revision: dictionaryString(empty, "revision"), path: "img/test.gif", work: work))
    _ = try restored.request(["operation": "enabled", "installationId": id, "enabled": false], work: work)
    let catalogURL = area.appendingPathComponent("catalog.json")
    var persisted = try dictionaryObject(Data(contentsOf: catalogURL))
    persisted["unusedMetadata"] = "ignored"
    try JSONSerialization.data(withJSONObject: persisted).write(to: catalogURL, options: .atomic)
    let disabled = DictionaryStore(area: area)
    XCTAssertEqual(try firstSource(disabled.snapshot())["installationId"] as? String, id)
    XCTAssertEqual(try firstSource(disabled.snapshot())["enabled"] as? Bool, false)
    XCTAssertThrowsError(try lookup(disabled, id: id, word: "apple", work: work))
    XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent("example.mdx")), original)
    _ = try disabled.request(["operation": "unlink", "folderId": source["folderId"]!], work: work)
    XCTAssertEqual(Set(try dictionaryObject(Data(contentsOf: catalogURL)).keys), Set(["version", "folders", "sources"]))
    XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("example.mdx").path))
  }
  func testChangedSourcesAreFencedThenRecoveredAndCancellationIsRejected() throws {
    let root = try corpus(), area = FileManager.default.temporaryDirectory.appendingPathComponent("DictionaryState-" + UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: area) }
    let store = DictionaryStore(area: area), work = try DictionaryWork()
    let source = try firstSource(store.link(root, reconnect: nil, requestID: "link", work: work)), id = try dictionaryString(source, "installationId")
    _ = try store.request(["operation": "enabled", "installationId": id, "enabled": true], work: work)
    let cancelled = try DictionaryWork(); cancelled.cancel()
    XCTAssertThrowsError(try lookup(store, id: id, word: "apple", work: cancelled))
    let handle = try FileHandle(forWritingTo: root.appendingPathComponent("example.mdx")); try handle.seekToEnd(); try handle.write(contentsOf: Data([0])); try handle.close()
    XCTAssertThrowsError(try lookup(store, id: id, word: "apple", work: work)) { error in XCTAssertEqual(dictionaryError(error), "source-changed") }
    _ = try waitUntilReady(store)
    XCTAssertEqual(try lookup(store, id: id, word: "apple", work: work)["status"] as? String, "found")
    // A missing linked folder must make the existing Reconnect control reachable.
    try FileManager.default.removeItem(at: root)
    let restarted = DictionaryStore(area: area)
    let folders = try XCTUnwrap(try restarted.snapshot()["folders"] as? [DictionaryJSON])
    XCTAssertNotEqual(folders.first?["status"] as? String, "ready")
  }
  func testCorruptIndexRecoversAndInvalidOriginalDoesNotCreateAnAutomaticRetryLoop() throws {
    let root = try corpus(), area = FileManager.default.temporaryDirectory.appendingPathComponent("DictionaryState-" + UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: area) }
    let store = DictionaryStore(area: area), work = try DictionaryWork()
    let source = try firstSource(store.link(root, reconnect: nil, requestID: "link", work: work)), id = try dictionaryString(source, "installationId")
    _ = try store.request(["operation": "enabled", "installationId": id, "enabled": true], work: work)
    let persisted = try dictionaryObject(Data(contentsOf: area.appendingPathComponent("catalog.json")))
    let saved = try XCTUnwrap((persisted["sources"] as? [DictionaryJSON])?.first)
    let index = area.appendingPathComponent("indexes").appendingPathComponent(try dictionaryString(saved, "index"))
    var bytes = try Data(contentsOf: index); bytes[0] ^= 127
    try bytes.write(to: index, options: .atomic)
    XCTAssertThrowsError(try lookup(store, id: id, word: "apple", work: work))
    _ = try waitUntilReady(store)
    XCTAssertEqual(try lookup(store, id: id, word: "apple", work: work)["status"] as? String, "found")

    let mdx = root.appendingPathComponent("example.mdx"), original = try Data(contentsOf: mdx)
    try Data(repeating: 0, count: 32).write(to: mdx, options: .atomic)
    XCTAssertThrowsError(try lookup(store, id: id, word: "apple", work: work))
    let failed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
      guard let catalog = try? store.snapshot(), let source = try? self.firstSource(catalog) else { return false }
      return source["status"] as? String == "error"
    }, object: nil)
    wait(for: [failed], timeout: 20)
    let revision = try dictionaryString(firstSource(store.snapshot()), "revision")
    for _ in 0..<4 {
      let source = try firstSource(store.snapshot())
      XCTAssertEqual(source["status"] as? String, "error")
      XCTAssertEqual(source["revision"] as? String, revision)
    }
    try original.write(to: mdx, options: .atomic)
    _ = try store.request(["operation": "rebuild", "installationId": id, "requestId": "retry"], work: work)
    XCTAssertEqual(try lookup(store, id: id, word: "apple", work: work)["status"] as? String, "found")
  }
  func testAutomaticResourceScopesArePublisherIndependent() throws {
    let bundles = ["First/Book.mdx", "First/publisher.css", "Second/Other.mdx"]
    let first = try XCTUnwrap(automaticDictionaryResources("First/Book.mdx", paths: bundles))
    XCTAssertEqual(first, [DictionaryAssignment(kind: "directory", path: "First")])
    XCTAssertFalse(first.contains { $0.allows("Second/publisher.css") })
    let mixed = ["Book.mdx", "Other.mdx", "Book.MDD", "Book.2.mdd", "Book.10.mdd", "Book.css", "Other.mdd", "shared.css"]
    let assignments = try XCTUnwrap(automaticDictionaryResources("Book.mdx", paths: mixed))
    XCTAssertEqual(Set(assignments.map(\.path)), Set(["Book.MDD", "Book.2.mdd", "Book.10.mdd", "Book.css"]))
    XCTAssertTrue(assignments.allSatisfy { $0.kind == "file" })
    XCTAssertNil(automaticDictionaryResources("Book.mdx", paths: ["Book.mdx", "BOOK.MDX", "Book.mdd"]))
    XCTAssertNil(automaticDictionaryResources("Book.mdx", paths: ["Book.mdx", "Other.mdx", "Book.mdd", "Book.0.mdd"]))
  }
  func testStrictBoundaryAndMediaBudgets() throws {
    XCTAssertThrowsError(try validateDictionaryRequest("{\"operation\":\"catalog\",\"path\":\"/etc/passwd\"}"))
    XCTAssertThrowsError(try validateDictionaryRequest("{\"operation\":\"enabled\",\"installationId\":\"a\",\"enabled\":1}"))
    for query in [String(repeating: "a", count: 2000), String(repeating: "😀", count: 2000)] {
      let request: DictionaryJSON = ["operation": "lookup", "installationId": "x", "requestId": "x", "offset": 0, "query": query]
      let raw = String(data: try dictionaryJSON(request), encoding: .utf8)!
      XCTAssertEqual(try validateDictionaryRequest(raw)["query"] as? String, query)
    }
    let oversized: DictionaryJSON = ["operation": "lookup", "installationId": "x", "requestId": "x", "offset": 0, "query": String(repeating: "a", count: 8193)]
    XCTAssertThrowsError(try validateDictionaryRequest(String(data: try dictionaryJSON(oversized), encoding: .utf8)!))
    XCTAssertFalse(dictionaryPath("a/../b")); XCTAssertFalse(dictionaryPath("/a")); XCTAssertFalse(dictionaryPath("a\\b"))
    XCTAssertFalse(dictionaryPath(String(repeating: "a", count: 1025)))
    XCTAssertEqual(dictionaryEntryTerm("US#sense"), "US")
    XCTAssertEqual(dictionaryEntryTerm("a%23b"), "a#b")
    XCTAssertThrowsError(try dictionaryAssignments([["kind": "directory", "path": "../"]]))
    XCTAssertThrowsError(try dictionaryMedia("bad.png", bytes: Data(repeating: 0, count: 32)))
  }
  @MainActor func testNativeWKWebViewUsesGrantedResourcesAndRetires() throws {
    let root = try corpus(), store = DictionaryStore.shared, work = try DictionaryWork()
    let source = try firstSource(store.link(root, reconnect: nil, requestID: "view-link", work: work)), id = try dictionaryString(source, "installationId")
    defer { _ = try? store.request(["operation": "unlink", "folderId": source["folderId"]!], work: work) }
    _ = try store.request(["operation": "enabled", "installationId": id, "enabled": true], work: work)
    XCTAssertEqual(source["resourcesConfigured"] as? Bool, true)
    let found = try lookup(store, id: id, word: "apple", work: work)
    let spec: DictionaryJSON = ["pageId": "testpage", "installationId": id, "revision": found["revision"]!, "documentId": try documentID(found),
      "theme": ["background": "#ffffff", "foreground": "#111111", "link": "#3366ff", "border": "#dddddd", "fontFamily": "Arial, sans-serif", "fontSize": 16, "lineHeight": 1.6, "colorScheme": "light"]]
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800)), controller = UIViewController()
    window.rootViewController = controller; window.makeKeyAndVisible()
    let view = DictionaryPublisherView(store: store); view.frame = window.bounds; controller.view.addSubview(view)
    defer { view.retired(); window.isHidden = true }
    DictionaryPages.foreground = true
    view.setPage(String(data: try dictionaryJSON(spec), encoding: .utf8)!)
    let shown = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in view.subviews.compactMap { $0 as? WKWebView }.contains { !$0.isLoading && $0.alpha == 1 } }, object: nil)
    wait(for: [shown], timeout: 20)
    let web = try XCTUnwrap(view.subviews.compactMap { $0 as? WKWebView }.first)
    let body = expectation(description: "publisher document and scoped MDD image")
    web.evaluateJavaScript("JSON.stringify({text:document.body.textContent,image:document.querySelector('img')?.naturalWidth})") { result, error in
      XCTAssertNil(error)
      let json = (result as? String).flatMap { try? dictionaryObject(Data($0.utf8)) }
      XCTAssertTrue((json?["text"] as? String ?? "").contains("Apple"))
      XCTAssertEqual(json?["image"] as? Int, 1); body.fulfill()
    }
    wait(for: [body], timeout: 5)
    view.retired(); XCTAssertFalse(view.subviews.contains { $0 is WKWebView })
  }
}

import XCTest
@testable import LocalDictionaries

final class DictionaryGenerationTests: XCTestCase {
  /// This exercises immutable generations and real descriptor locks. It does
  /// NOT substitute for the separate real extension-process Files grant gate.
  func testRetiredGenerationIsFencedButPinnedUntilReaderLeaseEnds() throws {
    let files = FileManager.default
    let area = files.temporaryDirectory.appendingPathComponent("lookup-generation-" + UUID().uuidString, isDirectory: true)
    defer { try? files.removeItem(at: area) }
    let first = dictionaryID(), second = dictionaryID()
    func directory(_ id: String) -> URL { area.appendingPathComponent("generations", isDirectory: true).appendingPathComponent(id, isDirectory: true) }
    for id in [first, second] {
      try files.createDirectory(at: directory(id).appendingPathComponent("indexes", isDirectory: true), withIntermediateDirectories: true)
      try Data().write(to: directory(id).appendingPathComponent(".lease"), options: .withoutOverwriting)
      let catalog = DictionaryGenerationSnapshot(generation: id, catalog: DictionaryCatalog())
      try JSONEncoder().encode(catalog).write(to: directory(id).appendingPathComponent("catalog.json"), options: .atomic)
    }
    func pointer(_ id: String, name: String) throws {
      try JSONEncoder().encode(DictionaryGenerationPointer(generation: id)).write(to: area.appendingPathComponent(name), options: .atomic)
    }
    try pointer(first, name: "current.json"); try pointer(first, name: "admission.json")
    var reader: DictionaryGenerationLease? = try DictionaryGenerationLease.acquire(area)
    XCTAssertEqual(reader?.snapshot.generation, first)
    // Admission changes before the slower new index/catalog publication.
    try pointer(second, name: "admission.json")
    XCTAssertThrowsError(try reader?.check())
    XCTAssertThrowsError(try DictionaryGenerationLease.acquire(area))
    try pointer(second, name: "current.json")
    DictionaryGenerationLease.collect(area, keeping: second)
    XCTAssertTrue(files.fileExists(atPath: directory(first).path))
    reader = nil
    DictionaryGenerationLease.collect(area, keeping: second)
    XCTAssertFalse(files.fileExists(atPath: directory(first).path))
    let replacement = try DictionaryGenerationLease.acquire(area)
    try replacement.check()
    XCTAssertEqual(replacement.snapshot.generation, second)
  }
}

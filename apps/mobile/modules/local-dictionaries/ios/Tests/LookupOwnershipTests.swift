import XCTest
@testable import LocalDictionaries

final class LookupOwnershipTests: XCTestCase {
  private var area: URL!
  override func setUpWithError() throws {
    area = FileManager.default.temporaryDirectory.appendingPathComponent("lookup-owner-" + dictionaryID(), isDirectory: true)
    try FileManager.default.createDirectory(at: area, withIntermediateDirectories: true)
  }
  override func tearDownWithError() throws { try FileManager.default.removeItem(at: area) }

  func testFreshGuestAndExistingSelectionAreFencedByAccountRetirement() throws {
    let url = area.appendingPathComponent("runtime-admission.json")
    let guest = LookupSharedState.ownershipFence(area)
    XCTAssertTrue(guest())
    try JSONEncoder().encode(DictionaryGenerationPointer(generation: dictionaryID())).write(to: url, options: .atomic)
    XCTAssertFalse(guest())
    let selection = LookupSharedState.ownershipFence(area)
    XCTAssertTrue(selection())
    try JSONEncoder().encode(DictionaryGenerationPointer(generation: dictionaryID())).write(to: url, options: .atomic)
    XCTAssertFalse(selection())
    try FileManager.default.removeItem(at: url)
    XCTAssertFalse(selection())
  }
  func testUnreadableAuthorityDoesNotMasqueradeAsTheAbsentGuestEpoch() throws {
    let guest = LookupSharedState.ownershipFence(area)
    try Data(repeating: 0, count: 513).write(to: area.appendingPathComponent("runtime-admission.json"), options: .atomic)
    XCTAssertFalse(guest())
    XCTAssertFalse(LookupSharedState.ownershipFence(area)())
  }
}

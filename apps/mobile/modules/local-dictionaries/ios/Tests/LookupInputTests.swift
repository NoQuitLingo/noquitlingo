import XCTest
@testable import LocalDictionaries

final class LookupInputTests: XCTestCase {
  func testStandaloneRoutingNormalizesWhitespaceButKeepsWholeExpressions() throws {
    for (raw, text, mode) in [
      (" \u{FEFF}can't\n", "can't", "dictionary"),
      ("well-known", "well-known", "dictionary"),
      ("  take\t it\nfor granted  ", "take it for granted", "explain"),
      ("one\u{0085}two", "one\u{0085}two", "dictionary"),
    ] {
      let input = try LookupInput.prepare(raw)
      XCTAssertEqual(input.text, text); XCTAssertEqual(input.mode, mode)
    }
    let exact = try LookupInput.prepare(" in spite of ", mode: "dictionary")
    XCTAssertEqual(exact.text, "in spite of"); XCTAssertEqual(exact.mode, "dictionary")
  }
  func testPlainTextProviderReturnsTheActualWholeString() {
    for raw in ["apple", String(repeating: "a", count: 2001)] {
      let complete = expectation(description: "Typed plain-text selection")
      let provider = NSItemProvider(object: raw as NSString)
      XCTAssertTrue(LookupSelection.canRead(provider))
      let progress = LookupSelection.load(provider) { result in
        switch result {
        case .success(let text): XCTAssertEqual(text, raw)
        case .failure: XCTFail("Plain text should load as the declared string object")
        }
        complete.fulfill()
      }
      XCTAssertNotNil(progress)
      wait(for: [complete], timeout: 5)
    }
  }
  func testLegacyPlainTextItemReturnsTheDecodedStringNotItsArchive() {
    let provider = NSItemProvider(item: "apple" as NSString, typeIdentifier: "public.plain-text")
    let complete = expectation(description: "Legacy selected plain text")
    LookupSelection.load(provider) { result in
      switch result {
      case .success(let text): XCTAssertEqual(text, "apple")
      case .failure: XCTFail("Legacy plain-text items must use Foundation's item decoding")
      }
      complete.fulfill()
    }
    wait(for: [complete], timeout: 5)
  }
  func testURLProviderNeverLoadsAsSelectedPlainText() {
    let provider = NSItemProvider(object: URL(string: "https://example.invalid/selection")! as NSURL)
    XCTAssertFalse(LookupSelection.canRead(provider))
    let progress = LookupSelection.load(provider) { result in
      if case .success = result { XCTFail("URL-only sharing must not become text or a fetch") }
    }
    XCTAssertNil(progress)
  }
  func testStandaloneBoundCountsRawUnicodeScalarsBeforeNormalization() throws {
    let accepted = String(repeating: "e\u{301}", count: 1000)
    XCTAssertEqual(try LookupInput.prepare(accepted).text.unicodeScalars.count, 2000)
    XCTAssertThrowsError(try LookupInput.prepare(accepted + " ")) { error in XCTAssertEqual(dictionaryError(error), "too-long") }
    XCTAssertEqual(try LookupInput.prepare(String(repeating: "😀", count: 2000)).text.unicodeScalars.count, 2000)
    XCTAssertThrowsError(try LookupInput.prepare("  \n")) { error in XCTAssertEqual(dictionaryError(error), "empty") }
  }
}

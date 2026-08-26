import { describe, expect, it } from "vitest";

import {
  buildNativePdfReaderScript,
  buildPdfLookupRequest,
  isAllowedPdfReaderUrl,
  parsePdfReaderBridgeMessage,
} from "./pdfBridge";

describe("pdfBridge", () => {
  it("accepts valid reader messages for the active source", () => {
    expect(
      parsePdfReaderBridgeMessage(
        JSON.stringify({
          type: "TEXT_SELECTED",
          sourceId: "pdf:item:0",
          pageIndex: 1,
          text: "word",
          rects: [{ left: 1, top: 2, width: 3, height: 4 }],
        }),
        "pdf:item:0",
      ),
    ).toEqual({
      type: "TEXT_SELECTED",
      sourceId: "pdf:item:0",
      pageIndex: 1,
      text: "word",
      rects: [{ left: 1, top: 2, width: 3, height: 4 }],
    });
  });

  it("rejects malformed or cross-source reader messages", () => {
    expect(parsePdfReaderBridgeMessage("not-json", "pdf:item:0")).toBeNull();
    expect(
      parsePdfReaderBridgeMessage(
        JSON.stringify({
          type: "PAGE_CHANGED",
          sourceId: "pdf:other:0",
          pageIndex: 1,
        }),
        "pdf:item:0",
      ),
    ).toBeNull();
    expect(
      parsePdfReaderBridgeMessage(
        JSON.stringify({
          type: "TEXT_SELECTED",
          sourceId: "pdf:item:0",
          pageIndex: 1,
          text: "word",
          rects: [{ left: "1" }],
        }),
        "pdf:item:0",
      ),
    ).toBeNull();
  });

  it("accepts diagnostics messages for the active source without selected text", () => {
    expect(
      parsePdfReaderBridgeMessage(
        JSON.stringify({
          type: "PDF_DIAGNOSTICS",
          sourceId: "pdf:item:0",
          mode: "read-only",
          capabilities: {
            userAgent: "Chrome/97",
            learningModeSupported: false,
            readOnlyReason: "runtime_missing_selection_api",
          },
          text: "must not be parsed",
        }),
        "pdf:item:0",
      ),
    ).toEqual({
      type: "PDF_DIAGNOSTICS",
      sourceId: "pdf:item:0",
      mode: "read-only",
      capabilities: {
        userAgent: "Chrome/97",
        learningModeSupported: false,
        readOnlyReason: "runtime_missing_selection_api",
      },
    });
  });

  it("builds injectable native-to-reader message scripts", () => {
    const script = buildNativePdfReaderScript({ type: "REFRESH_ANNOTATIONS" });

    expect(script).toContain("window.dispatchEvent");
    expect(script).toContain('\\"REFRESH_ANNOTATIONS\\"');
    expect(script.trim().endsWith("true;")).toBe(true);
  });

  it("builds dictionary lookup requests only from explicit lookup messages", () => {
    expect(
      buildPdfLookupRequest({
        type: "WORD_TAPPED",
        sourceId: "pdf:item:0",
        pageIndex: 2,
        text: "  opaque  ",
        context: "The opaque panel blocks light.",
      }),
    ).toEqual({
      lookupText: "opaque",
      contextText: "The opaque panel blocks light.",
      sourceType: "pdf",
      sourceId: "pdf:item:0",
      pageIndex: 2,
    });

    expect(
      buildPdfLookupRequest({
        type: "TEXT_SELECTED",
        sourceId: "pdf:item:0",
        pageIndex: 0,
        text: "opaque panel",
        rects: [{ left: 0, top: 0, width: 1, height: 1 }],
      }),
    ).toBeNull();

    expect(
      buildPdfLookupRequest({
        type: "TEXT_SELECTED",
        sourceId: "pdf:item:0",
        pageIndex: 0,
        text: "   ",
        rects: [],
      }),
    ).toBeNull();
  });

  it("allows auth injection only for the expected mobile PDF reader URL", () => {
    const readerUrl = "http://192.168.0.101:5173/mobile-pdf/local-book-1";

    expect(isAllowedPdfReaderUrl(readerUrl, readerUrl)).toBe(true);
    expect(
      isAllowedPdfReaderUrl(
        "http://192.168.0.101:5173/mobile-pdf/local-book-1#page=3",
        readerUrl,
      ),
    ).toBe(true);
    expect(
      isAllowedPdfReaderUrl(
        "http://192.168.0.101:5173/mobile-pdf/local-book-2",
        readerUrl,
      ),
    ).toBe(false);
    expect(
      isAllowedPdfReaderUrl("http://192.168.0.101:5173/settings", readerUrl),
    ).toBe(false);
    expect(
      isAllowedPdfReaderUrl(
        "https://evil.example/mobile-pdf/local-book-1",
        readerUrl,
      ),
    ).toBe(false);
    expect(isAllowedPdfReaderUrl("not a url", readerUrl)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { message as describeMessage } from "@lumoralingo/i18n";

import {
  buildNativePdfReaderScript,
  buildPdfLookupRequest,
  getPdfReaderErrorAction,
  getPdfReaderFailureMessage,
  getPdfReaderShellFailureAction,
  isAllowedPdfReaderMessageUrl,
  isAllowedPdfReaderUrl,
  parsePdfReaderBridgeMessage,
} from "./pdfBridge";

describe("pdfBridge", () => {
  it.each(["PDF_READY", "PDF_PAGE_RENDERED"])(
    "accepts only exact optional revision evidence on %s",
    (type) => {
      const message = {
        type,
        sourceId: "pdf:item:0",
        pageIndex: 1,
        pageCount: 3,
      };
      const parse = (documentRevision?: unknown) =>
        parsePdfReaderBridgeMessage(
          JSON.stringify({ ...message, documentRevision }),
          message.sourceId,
        );
      const revision = `sha256:${"a".repeat(64)}`;
      expect(parse(revision)).toMatchObject({ documentRevision: revision });
      for (const value of [undefined, "unversioned", "sha256:invalid", 42]) {
        const result = parse(value);
        expect(result).not.toBeNull(); // Older Web shells remain compatible.
        expect(result).not.toHaveProperty("documentRevision");
      }
      expect(
        parsePdfReaderBridgeMessage(
          JSON.stringify({
            ...message,
            sourceId: "pdf:other:0",
            documentRevision: revision,
          }),
          message.sourceId,
        ),
      ).toBeNull();
    },
  );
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
    const script = buildNativePdfReaderScript(
      {
        type: "SET_AUTH",
        accessToken: "fresh-token",
        retry: true,
      },
      {
        version: 1,
        id: "native-test-session-0001",
        scope: '["https://api.example.test","account"]',
        sourceId: "pdf:item:0",
        baseUrl: "https://api.example.test",
        displayUntil: 2_000_000_000_000,
      },
    );

    expect(script).toContain("window.dispatchEvent");
    expect(script).toContain('\\"SET_AUTH\\"');
    expect(script).toContain('\\"retry\\":true');
    expect(script.trim().endsWith("true;")).toBe(true);
  });

  it("parses structured authentication errors and rejects unknown codes", () => {
    expect(
      parsePdfReaderBridgeMessage(
        JSON.stringify({
          type: "PDF_ERROR",
          sourceId: "pdf:item:0",
          message: "Authentication required.",
          code: "auth_required",
          operation: "bundle",
          status: 401,
          retryable: true,
          fatal: true,
        }),
        "pdf:item:0",
      ),
    ).toEqual({
      type: "PDF_ERROR",
      sourceId: "pdf:item:0",
      message: "Authentication required.",
      code: "auth_required",
      operation: "bundle",
      status: 401,
      retryable: true,
      fatal: true,
    });

    expect(
      parsePdfReaderBridgeMessage(
        JSON.stringify({
          type: "PDF_ERROR",
          sourceId: "pdf:item:0",
          code: "token_contents_leaked",
        }),
        "pdf:item:0",
      ),
    ).toBeNull();
  });

  it("parses only document-bound, correlated credential requests", () => {
    const request = {
      type: "PDF_AUTH_REQUIRED",
      sourceId: "pdf:item:0",
      requestId: 7,
    };
    expect(
      parsePdfReaderBridgeMessage(JSON.stringify(request), request.sourceId),
    ).toEqual(request);
    expect(
      parsePdfReaderBridgeMessage(JSON.stringify(request), "pdf:other:0"),
    ).toBeNull();
    for (const requestId of [
      undefined,
      null,
      0,
      -1,
      1.5,
      "7",
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(
        parsePdfReaderBridgeMessage(
          JSON.stringify({ ...request, requestId }),
          request.sourceId,
        ),
      ).toBeNull();
    }
  });

  it("maps structured errors to bounded native recovery actions", () => {
    expect(
      getPdfReaderErrorAction({
        type: "PDF_ERROR",
        sourceId: "pdf:item:0",
        code: "auth_required",
        retryable: true,
      }),
      // Renewal uses PDF_AUTH_REQUIRED; a final PDF_ERROR must not renew again.
    ).toBe("show_error");
    expect(
      getPdfReaderErrorAction({
        type: "PDF_ERROR",
        sourceId: "pdf:item:0",
        code: "document_revision_changed",
        retryable: true,
      }),
    ).toBe("retry_document");
    expect(
      getPdfReaderErrorAction({
        type: "PDF_ERROR",
        sourceId: "pdf:item:0",
        code: "network_error",
        operation: "document",
        retryable: true,
        fatal: true,
      }),
    ).toBe("show_error");
    expect(
      getPdfReaderErrorAction({
        type: "PDF_ERROR",
        sourceId: "pdf:item:0",
        code: "ocr_unavailable",
        fatal: false,
      }),
    ).toBe("ignore");
    expect(
      getPdfReaderErrorAction({
        type: "PDF_ERROR",
        sourceId: "pdf:item:0",
        message: "legacy error",
      }),
    ).toBe("show_error");
  });

  it("maps reader failures to safe product copy", () => {
    expect(
      getPdfReaderFailureMessage({
        type: "PDF_ERROR",
        sourceId: "pdf:item:0",
        code: "network_error",
        message: "GET https://private.example/pdf?token=secret failed",
      }),
    ).toEqual(describeMessage("content:pdf.serverUnavailable"));
    expect(
      getPdfReaderFailureMessage({
        type: "PDF_ERROR",
        sourceId: "pdf:item:0",
        message: "C:\\private\\document.pdf",
      }),
    ).toEqual(describeMessage("content:pdf.couldNotOpenTitle"));
  });

  it("falls back only for production reader-shell failures", () => {
    expect(
      getPdfReaderShellFailureAction({
        isDevelopment: true,
        visualFallbackAvailable: true,
      }),
    ).toBe("show_error");
    expect(
      getPdfReaderShellFailureAction({
        isDevelopment: false,
        visualFallbackAvailable: true,
      }),
    ).toBe("fallback_visual");
    expect(
      getPdfReaderShellFailureAction({
        isDevelopment: false,
        visualFallbackAvailable: false,
      }),
    ).toBe("show_error");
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
    expect(isAllowedPdfReaderUrl("http://192.168.0.101:5173", readerUrl)).toBe(
      false,
    );
    expect(isAllowedPdfReaderUrl("http://192.168.0.101:5173/", readerUrl)).toBe(
      false,
    );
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

  it.each([
    "http://192.168.0.101:5173",
    "http://192.168.0.101:5173/",
    "http://192.168.0.101:5173/mobile-pdf/local-book-1",
    "http://192.168.0.101:5173/mobile-pdf/local-book-1#page=3",
  ])("accepts the native message URL form %s", (url) => {
    expect(
      isAllowedPdfReaderMessageUrl(
        url,
        "http://192.168.0.101:5173/mobile-pdf/local-book-1",
      ),
    ).toBe(true);
  });

  it.each([
    "http://192.168.0.101:5173/mobile-pdf/local-book-2",
    "http://192.168.0.101:5173/settings",
    "http://192.168.0.101:5173/?route=reader",
    "http://192.168.0.101:5173/#reader",
    "http://user:password@192.168.0.101:5173/",
    "https://192.168.0.101:5173",
    "http://192.168.0.101:8000",
    "http://192.168.0.101:5173.evil.test/",
    "https://evil.example",
    "https://evil.example/mobile-pdf/local-book-1",
    "null",
    "about:blank",
    "not a url",
  ])("rejects an unrelated or non-origin message URL %s", (url) => {
    expect(
      isAllowedPdfReaderMessageUrl(
        url,
        "http://192.168.0.101:5173/mobile-pdf/local-book-1",
      ),
    ).toBe(false);
  });

  it("rejects origin-only messages without a valid expected reader URL", () => {
    expect(
      isAllowedPdfReaderMessageUrl("https://native.test", "not a url"),
    ).toBe(false);
    expect(isAllowedPdfReaderMessageUrl("null", "about:blank")).toBe(false);
  });
});

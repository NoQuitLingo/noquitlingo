import { describe, expect, it } from "vitest";

import {
  detectPdfRuntimeCapabilities,
  isMobilePdfDiagnosticsEnabled,
} from "./pdfRuntimeCapabilities";

describe("pdfRuntimeCapabilities", () => {
  it("marks learning mode supported when required runtime APIs are present", () => {
    const capabilities = detectPdfRuntimeCapabilities({
      userAgent: "Mozilla/5.0 Chrome/97.0.4692.98 Mobile",
      hasPromiseWithResolvers: true,
      hasPromiseTry: true,
      hasUrlParse: true,
      hasReadableStreamAsyncIterator: true,
      hasArrayBufferTransferToFixedLength: true,
      hasTextSelectionApi: true,
      hasRangeClientRects: true,
      hasIntersectionObserver: true,
      hasResizeObserver: true,
      backendTextLayerFallbackAvailable: true,
      workerConfigured: true,
      pdfjsVersion: "5.4.54",
    });

    expect(capabilities.learningModeSupported).toBe(true);
    expect(capabilities.readOnlyReason).toBeUndefined();
  });

  it("falls back to read-only mode when selection APIs are unavailable", () => {
    const capabilities = detectPdfRuntimeCapabilities({
      hasTextSelectionApi: false,
      hasRangeClientRects: true,
      backendTextLayerFallbackAvailable: true,
    });

    expect(capabilities.learningModeSupported).toBe(false);
    expect(capabilities.readOnlyReason).toBe("runtime_missing_selection_api");
  });

  it("falls back to read-only mode when pdf.js runtime support is unavailable", () => {
    const capabilities = detectPdfRuntimeCapabilities({
      hasTextSelectionApi: true,
      hasRangeClientRects: true,
      hasReadableStreamAsyncIterator: false,
      backendTextLayerFallbackAvailable: true,
    });

    expect(capabilities.learningModeSupported).toBe(false);
    expect(capabilities.readOnlyReason).toBe("runtime_missing_pdfjs_feature");
  });

  it("enables diagnostics only for explicit true values", () => {
    expect(isMobilePdfDiagnosticsEnabled({ VITE_MOBILE_PDF_DIAGNOSTICS: "true" })).toBe(true);
    expect(isMobilePdfDiagnosticsEnabled({ VITE_MOBILE_PDF_DIAGNOSTICS: "1" })).toBe(true);
    expect(isMobilePdfDiagnosticsEnabled({ VITE_MOBILE_PDF_DIAGNOSTICS: "false" })).toBe(false);
    expect(isMobilePdfDiagnosticsEnabled({})).toBe(false);
  });
});

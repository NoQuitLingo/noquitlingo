import { describe, expect, it } from "vitest";

import { classifyPdfReaderError } from "./pdfReaderErrors";

describe("classifyPdfReaderError", () => {
  it("classifies authentication failures for native token recovery", () => {
    expect(
      classifyPdfReaderError(
        { status: 401, message: "Bearer token details must not cross bridge" },
        {
          operation: "bundle",
          fallbackMessage: "Failed to load PDF.",
          fatal: true,
        },
      ),
    ).toEqual({
      code: "auth_required",
      operation: "bundle",
      message: "Authentication required.",
      status: 401,
      retryable: true,
      fatal: true,
    });
  });

  it("recognizes nested revision errors and OCR unavailability", () => {
    expect(
      classifyPdfReaderError(
        {
          status: 409,
          details: { detail: { code: "pdf_revision_changed" } },
        },
        {
          operation: "document",
          fallbackMessage: "Failed to load PDF.",
          fatal: true,
        },
      ),
    ).toMatchObject({
      code: "document_revision_changed",
      retryable: true,
    });

    expect(
      classifyPdfReaderError(
        { status: 503, message: "OCR provider is disabled" },
        {
          operation: "ocr_scan",
          fallbackMessage: "OCR failed.",
          fatal: false,
        },
      ),
    ).toEqual({
      code: "ocr_unavailable",
      operation: "ocr_scan",
      message: "OCR is unavailable on this server.",
      status: 503,
      retryable: false,
      fatal: false,
    });
  });
});

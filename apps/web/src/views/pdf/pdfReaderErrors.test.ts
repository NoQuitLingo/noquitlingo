import { describe, expect, it } from "vitest";
import { message as describeMessage } from "@noquitlingo/i18n";

import { classifyPdfReaderError } from "./pdfReaderErrors";

describe("classifyPdfReaderError", () => {
  it("classifies authentication failures for native token recovery", () => {
    expect(
      classifyPdfReaderError(
        { status: 401, message: "Bearer token details must not cross bridge" },
        {
          operation: "bundle",
          fallbackMessageDescriptor: describeMessage("content:pdf.openFailed"),
          fatal: true,
        },
      ),
    ).toEqual({
      code: "auth_required",
      operation: "bundle",
      messageDescriptor: describeMessage("content:pdf.authRequired"),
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
          fallbackMessageDescriptor: describeMessage(
            "content:pdf.displayFailed",
          ),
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
          fallbackMessageDescriptor: describeMessage(
            "content:pdf.ocrPageFailed",
          ),
          fatal: false,
        },
      ),
    ).toEqual({
      code: "ocr_unavailable",
      operation: "ocr_scan",
      messageDescriptor: describeMessage("content:pdf.ocrUnavailableServer"),
      status: 503,
      retryable: false,
      fatal: false,
    });
  });
});

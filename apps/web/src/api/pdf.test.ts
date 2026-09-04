import { describe, expect, it, vi } from "vitest";

import { apiGet, apiPost, apiPut } from "./auth";
import {
  getPdfBundle,
  getPdfOcrStatus,
  getPdfProgress,
  putPdfProgress,
  scanPdfOcrPage,
} from "./pdf";

vi.mock("./auth", () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
}));

const DOCUMENT_REVISION = `sha256:${"a".repeat(64)}`;

describe("pdf api", () => {
  it("fetches PDF bundle and progress through content endpoints", async () => {
    await getPdfBundle("pdf:book-one:0");
    await getPdfProgress("pdf:book-one:0", DOCUMENT_REVISION);

    expect(apiGet).toHaveBeenCalledWith(
      "/api/content/bundle?source_id=pdf%3Abook-one%3A0",
    );
    expect(apiGet).toHaveBeenCalledWith(
      `/api/content/progress?source_type=pdf&source_id=pdf%3Abook-one%3A0&document_revision=${encodeURIComponent(DOCUMENT_REVISION)}`,
    );
  });

  it("can request PDF text-layer metadata with the bundle", async () => {
    await getPdfBundle("pdf:book-one:0", {
      includeTextLayer: true,
      textLayerMinPage: 4,
      textLayerMaxPage: 8,
    });

    expect(apiGet).toHaveBeenCalledWith(
      "/api/content/bundle?source_id=pdf%3Abook-one%3A0&include_text_layer=true&text_layer_min_page=4&text_layer_max_page=8",
    );
  });

  it("writes PDF page progress", async () => {
    await putPdfProgress("pdf:book-one:0", 3, DOCUMENT_REVISION);

    expect(apiPut).toHaveBeenCalledWith("/api/content/progress", {
      source_type: "pdf",
      source_id: "pdf:book-one:0",
      document_revision: DOCUMENT_REVISION,
      anchor: { kind: "page", index: 3 },
    });
  });

  it("checks and scans current-page PDF OCR", async () => {
    const documentRevision = `sha256:${"a".repeat(64)}`;
    const readyOcr = {
      status: "ready",
      source_id: "pdf:book-one:0",
      target: { kind: "page", id: "2", index: 2 },
    };
    vi.mocked(apiGet).mockResolvedValueOnce(readyOcr);
    vi.mocked(apiPost).mockResolvedValueOnce(readyOcr);

    await getPdfOcrStatus("pdf:book-one:0", 2, documentRevision, {
      signal: undefined,
    });
    await scanPdfOcrPage("pdf:book-one:0", 2, documentRevision, {
      signal: undefined,
    });

    expect(apiGet).toHaveBeenCalledWith(
      `/api/content/ocr?source_id=pdf%3Abook-one%3A0&target_kind=page&target_id=2&document_revision=${encodeURIComponent(documentRevision)}`,
      { signal: undefined },
    );
    expect(apiPost).toHaveBeenCalledWith(
      "/api/content/ocr/scan",
      {
        source_id: "pdf:book-one:0",
        document_revision: documentRevision,
        target: { kind: "page", id: "2", index: 2 },
        trigger: "manual_current_target",
        force: true,
      },
      { signal: undefined },
    );
  });
});

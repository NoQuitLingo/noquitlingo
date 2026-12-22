import { describe, expect, it, vi } from "vitest";

import { apiGet, apiPost, apiPut, authFetch } from "./auth";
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
  authFetch: vi.fn(),
}));

const DOCUMENT_REVISION = `sha256:${"a".repeat(64)}`;
vi.mock("../lib/webClientCache", async () => {
  const { ClientReadCache, createMemoryCacheStorage, createCacheScope } =
    await import("@noquitlingo/shared/client-cache");
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://pdf.test", "reader"));
  return { getWebClientCache: () => cache };
});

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
    vi.mocked(authFetch).mockResolvedValueOnce(
      Response.json({ metadata: { text_layer: { pages: [] } } }),
    );
    await getPdfBundle("pdf:book-one:0", {
      includeTextLayer: true,
      textLayerMinPage: 4,
      textLayerMaxPage: 6,
      documentRevision: DOCUMENT_REVISION,
    });

    expect(authFetch).toHaveBeenCalledWith(
      `/api/content/bundle?source_id=pdf%3Abook-one%3A0&include_text_layer=true&text_layer_min_page=4&text_layer_max_page=6&document_revision=${encodeURIComponent(DOCUMENT_REVISION)}`,
      { signal: expect.any(AbortSignal) },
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

  it.each([
    { textLayerMinPage: 0, textLayerMaxPage: 2 },
    {
      textLayerMinPage: -1,
      textLayerMaxPage: 1,
      documentRevision: DOCUMENT_REVISION,
    },
    {
      textLayerMinPage: 3,
      textLayerMaxPage: 2,
      documentRevision: DOCUMENT_REVISION,
    },
    {
      textLayerMinPage: 0,
      textLayerMaxPage: 3,
      documentRevision: DOCUMENT_REVISION,
    },
  ])(
    "rejects an unversioned or out-of-budget window before HTTP (%j)",
    async (options) => {
      vi.mocked(authFetch).mockClear();
      await expect(
        getPdfBundle("pdf:book-one:0", { includeTextLayer: true, ...options }),
      ).rejects.toThrow("Invalid PDF text window");
      expect(authFetch).not.toHaveBeenCalled();
    },
  );

  it("checks and scans current-page PDF OCR", async () => {
    const documentRevision = `sha256:${"a".repeat(64)}`;
    const readyOcr = {
      status: "ready",
      source_id: "pdf:book-one:0",
      target: { kind: "page", id: "2", index: 2 },
      result: {
        source_type: "pdf",
        source_id: "pdf:book-one:0",
        status: "ready",
        target: { kind: "page", id: "2", index: 2 },
        document_revision: documentRevision,
        schema_version: "content-ocr-v1",
        engine_signature: "fake-content-ocr:v1",
        normalization_signature: "content-ocr-normalizer:v1",
        generated_at: "2026-09-08T00:00:00Z",
        image_width: 100,
        image_height: 200,
        coordinate_space: "original_image_pixels",
        coordinate_unit: "pixel",
        coordinate_origin: "top_left",
        geometry_backprojected: true,
        regions: [],
      },
    };
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(readyOcr));
    vi.mocked(apiPost).mockResolvedValueOnce(readyOcr);

    await getPdfOcrStatus("pdf:book-one:0", 2, documentRevision, {
      signal: undefined,
    });
    await scanPdfOcrPage("pdf:book-one:0", 2, documentRevision, {
      signal: undefined,
    });

    expect(authFetch).toHaveBeenCalledWith(
      `/api/content/ocr?source_id=pdf%3Abook-one%3A0&retained_result=true&target_kind=page&target_id=2&document_revision=${encodeURIComponent(documentRevision)}`,
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        headers: expect.any(Headers),
      }),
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

import { describe, expect, it, vi } from "vitest";

import { apiGet, apiPost, authFetch } from "./auth";
import {
  getComicOcrItemJob,
  getComicOcrStatus,
  scanComicOcrPage,
  postComicActivity,
  refreshVisualReadingIndex,
  startComicOcrItemJob,
} from "./comic";

vi.mock("./auth", () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(async () => ({ status: "completed" })),
  apiPut: vi.fn(),
  authFetch: vi.fn(),
}));
vi.mock("../lib/webClientCache", async () => {
  const { ClientReadCache, createMemoryCacheStorage } =
    await import("@lumoralingo/shared/client-cache");
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("comic-api-test");
  return { getWebClientCache: () => cache };
});

describe("comic api", () => {
  it("binds OCR reads and scans to the document revision", async () => {
    const revision = `sha256:${"a".repeat(64)}`;
    const response = {
      source_id: "comic:book:0",
      status: "no_text",
      target: { kind: "page", id: "2", index: 2 },
      result: {
        source_type: "comic",
        source_id: "comic:book:0",
        status: "no_text",
        target: { kind: "page", id: "2", index: 2 },
        document_revision: revision,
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
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(response));
    vi.mocked(apiPost).mockResolvedValueOnce(response);
    await getComicOcrStatus("comic:book:0", 2, undefined, revision);
    expect(authFetch).toHaveBeenLastCalledWith(
      `/api/content/ocr?source_id=comic%3Abook%3A0&target_kind=page&target_id=2&document_revision=${encodeURIComponent(revision)}`,
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        headers: expect.any(Headers),
      }),
    );
    await scanComicOcrPage("comic:book:0", 2, undefined, revision);
    expect(apiPost).toHaveBeenLastCalledWith(
      "/api/content/ocr/scan",
      expect.objectContaining({ document_revision: revision }),
      undefined,
    );
  });
  it("rejects OCR returned for a different document revision", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(
      Response.json({
        source_id: "comic:book:0",
        status: "ready",
        target: { kind: "page", id: "0", index: 0 },
        result: { document_revision: `sha256:${"b".repeat(64)}` },
      }),
    );
    await expect(
      getComicOcrStatus(
        "comic:book:0",
        0,
        undefined,
        `sha256:${"a".repeat(64)}`,
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("refreshes the visual-reading index through the public endpoint", async () => {
    await refreshVisualReadingIndex();

    expect(apiPost).toHaveBeenCalledWith(
      "/api/content/index/refresh?scope=visual-reading&wait=true",
      {},
    );
  });

  it("posts Comic reading activity through the content activity contract", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 3, 30, 12, 0, 0));

    try {
      await postComicActivity("comic:book-one:0", 30);

      expect(apiPost).toHaveBeenCalledWith("/api/content/activity", {
        source_type: "comic",
        source_id: "comic:book-one:0",
        mode: "reading",
        local_date: "2026-04-30",
        active_seconds_delta: 30,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts a comic OCR item job", async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({
      job_id: 17,
      source_id: "comic:book-one:0",
      source_type: "comic",
      scope: "item",
      trigger: "manual_item_batch",
      status: "completed",
      total_targets: 4,
      processed_targets: 4,
      ready_targets: 4,
      no_text_targets: 0,
      failed_targets: 0,
      progress_percent: 100,
    });

    await startComicOcrItemJob("comic:book-one:0");

    expect(apiPost).toHaveBeenCalledWith("/api/content/ocr/jobs", {
      source_id: "comic:book-one:0",
      scope: "item",
      trigger: "manual_item_batch",
      force: true,
    });
  });

  it("fetches the latest comic OCR item job", async () => {
    vi.mocked(apiGet).mockResolvedValueOnce({ job: null });

    await getComicOcrItemJob("comic:book-one:0", { signal: undefined });

    expect(apiGet).toHaveBeenCalledWith(
      "/api/content/ocr/jobs?source_id=comic%3Abook-one%3A0&scope=item",
      { signal: undefined },
    );
  });
});

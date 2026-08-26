import { describe, expect, it, vi } from "vitest";

import { apiGet, apiPost } from "./auth";
import {
  getComicOcrItemJob,
  postComicActivity,
  refreshVisualReadingIndex,
  startComicOcrItemJob,
} from "./comic";

vi.mock("./auth", () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(async () => ({ status: "completed" })),
  apiPut: vi.fn(),
}));

describe("comic api", () => {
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

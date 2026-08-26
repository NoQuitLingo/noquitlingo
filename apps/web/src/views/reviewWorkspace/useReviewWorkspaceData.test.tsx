// @vitest-environment jsdom

import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPodcastContentReviewQueue: vi.fn(),
  getReadingReviewQueue: vi.fn(),
  getReviewQueue: vi.fn(),
  shouldUseDesktopLocalLearning: vi.fn(),
}));

vi.mock("../../utils/contentReviewAdapter", () => ({
  getPodcastContentReviewQueue: mocks.getPodcastContentReviewQueue,
}));

vi.mock("../../utils/readingReviewAdapter", () => ({
  getReadingReviewQueue: mocks.getReadingReviewQueue,
}));

vi.mock("../../utils/learningStateAdapter", () => ({
  getReviewQueue: mocks.getReviewQueue,
  shouldUseDesktopLocalLearning: mocks.shouldUseDesktopLocalLearning,
}));

import { useReviewWorkspaceData } from "./useReviewWorkspaceData";

describe("useReviewWorkspaceData", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.shouldUseDesktopLocalLearning.mockResolvedValue(false);
    mocks.getReviewQueue.mockResolvedValue({
      count: 0,
      items: [],
    });
    mocks.getPodcastContentReviewQueue.mockResolvedValue({
      due_count: 0,
      total_count: 0,
      items: [],
    });
    mocks.getReadingReviewQueue.mockResolvedValue({
      due_count: 0,
      total_count: 0,
      items: [],
    });
  });

  it("uses desktop local sentence and reading queues in Local-Only mode", async () => {
    mocks.shouldUseDesktopLocalLearning.mockResolvedValue(true);
    mocks.getReviewQueue.mockResolvedValue({
      count: 1,
      items: [
        {
          id: 7,
          sentence_text: "Local review works offline.",
          source_id: "plain_text:item:0",
        },
      ],
    });
    mocks.getReadingReviewQueue.mockResolvedValueOnce({
      due_count: 1,
      total_count: 1,
      items: [
        {
          id: 11,
          title: "Local article",
          unit_source_id: "plain_text:item:0",
          due_at: "2026-07-01T00:00:00.000Z",
        },
      ],
    });

    const { result } = renderHook(() => useReviewWorkspaceData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.error).toBeNull();
    expect(result.current.data.sentence.dueCount).toBe(1);
    expect(result.current.data.sentence.items[0]?.sentence_text).toBe(
      "Local review works offline.",
    );
    expect(result.current.data.reading.dueCount).toBe(1);
    expect(result.current.data.reading.items[0]?.title).toBe("Local article");
    expect(result.current.data.podcast.dueCount).toBe(0);
    expect(mocks.getReviewQueue).toHaveBeenCalledWith(4);
    expect(mocks.getReadingReviewQueue).toHaveBeenCalledWith(20);
  });

  it("loads remote content-review queues outside Local-Only mode", async () => {
    mocks.getReviewQueue.mockResolvedValue({
      count: 2,
      items: [{ id: 1, sentence_text: "Remote sentence." }],
    });
    mocks.getReadingReviewQueue.mockResolvedValueOnce({
      due_count: 1,
      total_count: 3,
      items: [
        {
          id: 11,
          title: "Article",
          unit_source_id: "epub:book:0",
          due_at: "2026-07-03T00:00:00.000Z",
        },
      ],
    });
    mocks.getPodcastContentReviewQueue.mockResolvedValueOnce({
      due_count: 1,
      total_count: 2,
      items: [
        {
          id: 21,
          title: "Podcast",
          content_scope_id: "podcast:episode:0",
          current_stage: 1,
          next_due_at: "2026-07-03T00:00:00.000Z",
        },
      ],
    });

    const { result } = renderHook(() => useReviewWorkspaceData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.data.sentence.dueCount).toBe(2);
    expect(result.current.data.reading.dueCount).toBe(1);
    expect(result.current.data.podcast.dueCount).toBe(1);
    expect(mocks.getReadingReviewQueue).toHaveBeenCalledWith(20);
    expect(mocks.getPodcastContentReviewQueue).toHaveBeenCalledWith(20);
  });
});

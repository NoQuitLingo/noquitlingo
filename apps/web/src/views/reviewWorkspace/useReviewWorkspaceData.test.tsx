// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPodcastInventory: vi.fn(),
  getReadingReviewQueue: vi.fn(),
  getReviewQueue: vi.fn(),
  shouldUseDesktopLocalLearning: vi.fn(),
}));

vi.mock("@lumoralingo/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/api")>();
  return {
    ...actual,
    podcastReviewApi: {
      ...actual.podcastReviewApi,
      getInventory: mocks.getPodcastInventory,
    },
  };
});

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
    mocks.getPodcastInventory.mockResolvedValue({
      due_count: 0,
      new_count: 0,
      preparing_count: 0,
      failed_count: 0,
      first_due_clip: null,
      first_new_clip: null,
    });
    mocks.getReadingReviewQueue.mockResolvedValue({
      due_count: 0,
      total_count: 0,
      items: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
    mocks.getPodcastInventory.mockResolvedValueOnce({
      due_count: 1,
      new_count: 1,
      preparing_count: 0,
      failed_count: 0,
      first_due_clip: {
        id: "clip-21",
        episode_id: 21,
        title: "Podcast Clip",
        source_title: "Podcast",
        asset_url: "/api/podcast-review/clips/clip-21/asset",
      },
      first_new_clip: null,
    });

    const { result } = renderHook(() => useReviewWorkspaceData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.data.sentence.dueCount).toBe(2);
    expect(result.current.data.reading.dueCount).toBe(1);
    expect(result.current.data.podcast.dueCount).toBe(1);
    expect(mocks.getReadingReviewQueue).toHaveBeenCalledWith(20);
    expect(mocks.getPodcastInventory).toHaveBeenCalledOnce();
  });

  it("shows safe recovery copy and retries when every queue fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const privateFailure = new Error(
      "GET https://private.example/reviews?token=secret failed",
    );
    mocks.getReviewQueue.mockRejectedValueOnce(privateFailure);
    mocks.getReadingReviewQueue.mockRejectedValueOnce(privateFailure);
    mocks.getPodcastInventory.mockRejectedValueOnce(privateFailure);

    const { result } = renderHook(() => useReviewWorkspaceData());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toEqual({
      id: "learning:reviewHub.unavailableMessage",
    });
    expect(JSON.stringify(result.current.error)).not.toMatch(
      /private\.example|token=secret/i,
    );

    act(() => result.current.retry());

    await waitFor(() => expect(result.current.error).toBeNull());
    expect(mocks.getReviewQueue).toHaveBeenCalledTimes(2);
    expect(mocks.getReadingReviewQueue).toHaveBeenCalledTimes(2);
    expect(mocks.getPodcastInventory).toHaveBeenCalledTimes(2);
  });

  it("keeps sentence and reading data when podcast inventory fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const podcastError = new Error("Podcast inventory unavailable");
    mocks.getReviewQueue.mockResolvedValue({
      count: 2,
      items: [{ id: 1, sentence_text: "Remote sentence." }],
    });
    mocks.getReadingReviewQueue.mockResolvedValue({
      due_count: 1,
      total_count: 3,
      items: [],
    });
    mocks.getPodcastInventory.mockRejectedValueOnce(podcastError);

    const { result } = renderHook(() => useReviewWorkspaceData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.error).toBeNull();
    expect(result.current.data.sentence.dueCount).toBe(2);
    expect(result.current.data.reading.dueCount).toBe(1);
    expect(result.current.data.podcast.dueCount).toBe(0);
    warn.mockRestore();
  });
});

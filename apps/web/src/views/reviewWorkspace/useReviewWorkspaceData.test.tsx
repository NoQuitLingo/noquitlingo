// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPodcastInventory: vi.fn(),
  getReadingReviewQueue: vi.fn(),
  getReviewQueue: vi.fn(),
}));

vi.mock("../../api/auth", () => ({
  authFetch: async (path: string) =>
    Response.json(
      await (path.startsWith("/api/review/queue")
        ? mocks.getReviewQueue(4)
        : path.startsWith("/api/reading-review/queue")
          ? mocks.getReadingReviewQueue(20)
          : path === "/api/podcast-review/inventory"
            ? mocks.getPodcastInventory()
            : Promise.reject(new Error("Unexpected review request"))),
    ),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => cache,
  getWebClientReadQueryClient: () => queries.client,
}));

import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import { createClientReadQueryClient } from "@noquitlingo/shared";
import { useReviewWorkspaceData } from "./useReviewWorkspaceData";
import {
  createWebLocalFixture,
  type WebLocalFixture,
} from "../../test/localDataFixture";
let local: WebLocalFixture;
let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;

describe("useReviewWorkspaceData", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    Object.values(mocks).forEach((mock) => mock.mockReset());
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(createCacheScope("https://hub.test", "a"));
    queries = createClientReadQueryClient(cache);
    local = await createWebLocalFixture(cache);
    mocks.getReviewQueue.mockResolvedValue({
      count: 0,
      items: [],
    });
    mocks.getPodcastInventory.mockResolvedValue({
      due_count: 0,
      new_count: 0,
      pending_sync_count: 0,
      upload_failed_count: 0,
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
    cleanup();
    local.dispose();
    queries.dispose();
    cache.dispose();
    vi.restoreAllMocks();
  });

  it("uses desktop local sentence and reading queues in Local-Only mode", async () => {
    cache.setScope(createCacheScope("https://local.test", "local-profile-a"));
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

    const { result } = renderHook(() =>
      useReviewWorkspaceData(undefined, false),
    );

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
    expect(mocks.getPodcastInventory).not.toHaveBeenCalled();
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
    mocks.getPodcastInventory.mockResolvedValue({
      due_count: 1,
      new_count: 1,
      pending_sync_count: 0,
      upload_failed_count: 0,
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
    expect(mocks.getPodcastInventory).toHaveBeenCalledTimes(2);
  });

  it("shows safe recovery copy and retries when every queue fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const privateFailure = new Error(
      "GET https://private.example/reviews?token=secret failed",
    );
    mocks.getReviewQueue.mockRejectedValue(privateFailure);
    mocks.getReadingReviewQueue.mockRejectedValue(privateFailure);
    mocks.getPodcastInventory.mockRejectedValue(privateFailure);

    const { result } = renderHook(() => useReviewWorkspaceData());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toEqual({
      id: "learning:reviewHub.unavailableMessage",
    });
    expect(JSON.stringify(result.current.error)).not.toMatch(
      /private\.example|token=secret/i,
    );

    mocks.getReviewQueue.mockResolvedValue({ count: 0, items: [] });
    mocks.getReadingReviewQueue.mockResolvedValue({
      due_count: 0,
      total_count: 0,
      items: [],
    });
    mocks.getPodcastInventory.mockResolvedValue({
      due_count: 0,
      new_count: 0,
      pending_sync_count: 0,
      upload_failed_count: 0,
      first_due_clip: null,
      first_new_clip: null,
    });
    act(() => {
      void result.current.retry();
    });

    await waitFor(() => expect(result.current.error).toBeNull());
    expect(mocks.getReviewQueue).toHaveBeenCalledTimes(2);
    expect(mocks.getReadingReviewQueue).toHaveBeenCalledTimes(2);
    expect(mocks.getPodcastInventory).toHaveBeenCalledTimes(4);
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
    mocks.getPodcastInventory.mockRejectedValue(podcastError);

    const { result } = renderHook(() => useReviewWorkspaceData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    await waitFor(() => expect(result.current.errors?.podcast).toBeTruthy());
    expect(result.current.error).toBeNull();
    expect(result.current.errors?.sentence).toBeNull();
    expect(result.current.errors?.reading).toBeNull();
    expect(result.current.data.sentence.dueCount).toBe(2);
    expect(result.current.data.reading.dueCount).toBe(1);
    expect(result.current.ready.podcast).toBe(false);
    warn.mockRestore();
  });
});

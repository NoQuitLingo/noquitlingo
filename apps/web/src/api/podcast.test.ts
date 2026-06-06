import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth", () => ({
  apiDelete: vi.fn(),
  apiGet: vi.fn(),
  apiPatch: vi.fn(),
  apiPost: vi.fn(),
  authFetch: vi.fn(),
}));

import { apiDelete, apiGet, apiPatch, apiPost } from "./auth";
import {
  createPodcastPlaylist,
  deletePodcastPlaylist,
  getRecentlyPlayed,
  getSubscriptions,
  getPodcastPlaylists,
  importPodcastPlaylists,
  renamePodcastPlaylist,
  resetPodcastApiRequestCacheForTest,
  startListeningSessionV2,
} from "./podcast";
import type { PodcastPlaybackSourceOrder } from "./podcast";

const mockedApiDelete = vi.mocked(apiDelete);
const mockedApiGet = vi.mocked(apiGet);
const mockedApiPatch = vi.mocked(apiPatch);
const mockedApiPost = vi.mocked(apiPost);

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, reject, resolve };
}

describe("podcast API request dedupe", () => {
  beforeEach(() => {
    mockedApiDelete.mockReset();
    mockedApiGet.mockReset();
    mockedApiPatch.mockReset();
    mockedApiPost.mockReset();
    resetPodcastApiRequestCacheForTest();
  });

  it("deduplicates concurrent subscription fetches", async () => {
    const feeds = [{ id: 1, title: "Feed" }];
    const deferred = createDeferred<typeof feeds>();
    mockedApiGet.mockReturnValueOnce(deferred.promise);

    const first = getSubscriptions();
    const second = getSubscriptions();

    expect(mockedApiGet).toHaveBeenCalledTimes(1);
    expect(mockedApiGet).toHaveBeenCalledWith("/api/podcast/feeds");

    deferred.resolve(feeds);
    await expect(Promise.all([first, second])).resolves.toEqual([feeds, feeds]);
  });

  it("deduplicates concurrent recently played fetches per limit", async () => {
    const items = [{ episode: { id: 1 }, feed: { id: 2 } }];
    const deferred = createDeferred<typeof items>();
    mockedApiGet.mockReturnValueOnce(deferred.promise);

    const first = getRecentlyPlayed(5);
    const second = getRecentlyPlayed(5);

    expect(mockedApiGet).toHaveBeenCalledTimes(1);
    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/podcast/recently-played?limit=5",
    );

    deferred.resolve(items);
    await expect(Promise.all([first, second])).resolves.toEqual([items, items]);
  });

  it("retries subscription fetches after an in-flight failure", async () => {
    const error = new Error("network");
    mockedApiGet.mockRejectedValueOnce(error).mockResolvedValueOnce([]);

    await expect(getSubscriptions()).rejects.toThrow("network");
    await expect(getSubscriptions()).resolves.toEqual([]);

    expect(mockedApiGet).toHaveBeenCalledTimes(2);
  });

  it("calls server-backed playlist endpoints", async () => {
    mockedApiGet.mockResolvedValueOnce([]);
    mockedApiPost.mockResolvedValueOnce({ id: "pl_1", name: "Focus", items: [] });
    mockedApiPatch.mockResolvedValueOnce({ id: "pl_1", name: "Commute", items: [] });
    mockedApiDelete.mockResolvedValueOnce({ success: true });

    await expect(getPodcastPlaylists()).resolves.toEqual([]);
    await expect(createPodcastPlaylist("Focus")).resolves.toMatchObject({
      id: "pl_1",
    });
    await expect(renamePodcastPlaylist("pl_1", "Commute")).resolves.toMatchObject({
      name: "Commute",
    });
    await expect(deletePodcastPlaylist("pl_1")).resolves.toEqual({
      success: true,
    });

    expect(mockedApiGet).toHaveBeenCalledWith("/api/podcast/playlists");
    expect(mockedApiPost).toHaveBeenCalledWith("/api/podcast/playlists", {
      name: "Focus",
    });
    expect(mockedApiPatch).toHaveBeenCalledWith("/api/podcast/playlists/pl_1", {
      name: "Commute",
    });
    expect(mockedApiDelete).toHaveBeenCalledWith("/api/podcast/playlists/pl_1");
  });

  it("imports legacy playlists", async () => {
    const legacy = [
      {
        id: "pl_old",
        name: "Old",
        created_at: "2026-05-22T08:00:00Z",
        updated_at: "2026-05-22T08:00:00Z",
        items: [{ episode_id: 42, added_at: "2026-05-22T08:00:00Z" }],
      },
    ];
    mockedApiPost.mockResolvedValueOnce(legacy);

    await expect(importPodcastPlaylists(legacy)).resolves.toEqual(legacy);

    expect(mockedApiPost).toHaveBeenCalledWith("/api/podcast/playlists/import", {
      playlists: legacy,
    });
  });

  it("serializes channel playback source order", async () => {
    const response = {
      session_id: 1,
      session_token: "token",
      tracking_version: 2,
      started_at: "2026-06-06T00:00:00Z",
    };
    mockedApiPost.mockResolvedValueOnce(response);

    await expect(
      startListeningSessionV2(42, "normal", {
        mode: "channel",
        feedId: 7,
        feedTitle: "Focus Feed",
        sourceOrder: { progress_filter: "unfinished", query: "focus" },
      }),
    ).resolves.toEqual(response);

    expect(mockedApiPost).toHaveBeenCalledWith("/api/podcast/session/start-v2", {
      episode_id: 42,
      listening_mode: "normal",
      playback_mode: "channel",
      playlist_id: null,
      source_type: "channel",
      source_id: "7",
      source_name: "Focus Feed",
      order_mode: "ordered",
      source_order: { progress_filter: "unfinished", query: "focus" },
    });
  });

  it("ignores invalid runtime source order values", async () => {
    const response = {
      session_id: 1,
      session_token: "token",
      tracking_version: 2,
      started_at: "2026-06-06T00:00:00Z",
    };
    const unsafeSourceOrder = {
      progress_filter: "stale-filter",
      query: 42,
    } as unknown as PodcastPlaybackSourceOrder;
    mockedApiPost.mockResolvedValueOnce(response);

    await expect(
      startListeningSessionV2(42, "normal", {
        mode: "channel",
        feedId: 7,
        sourceOrder: unsafeSourceOrder,
      }),
    ).resolves.toEqual(response);

    expect(mockedApiPost.mock.calls[0][1]).not.toHaveProperty("source_order");
  });
});

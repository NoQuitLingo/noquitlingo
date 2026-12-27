import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Both the Web adapter and shared endpoint transport use these primitives.
vi.mock("../../../../packages/api/src/auth", async (original) => ({
  ...(await original<typeof import("../../../../packages/api/src/auth")>()),
  apiDelete: vi.fn(),
  apiGet: vi.fn(),
  apiPatch: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock("./auth", async (original) => {
  const { apiDelete, apiGet, apiPatch, apiPost } =
    await import("@noquitlingo/api");
  return {
    ...(await original<typeof import("./auth")>()),
    apiDelete,
    apiGet,
    apiPatch,
    apiPost,
    authFetch: vi.fn(),
  };
});
vi.mock("../lib/webClientCache", async () => {
  const { ClientReadCache, createMemoryCacheStorage } =
    await import("@noquitlingo/shared/client-cache");
  const { createClientReadQueryClient } =
    await import("@noquitlingo/shared/client-cache/react-query");
  const cache = new ClientReadCache(createMemoryCacheStorage());
  const queries = createClientReadQueryClient(cache);
  return {
    getWebClientCache: () => cache,
    getWebClientReadQueryClient: () => queries.client,
  };
});

import { apiDelete, apiGet, apiPatch, apiPost, authFetch } from "./auth";
import { authService, subscribeApiMutations } from "@noquitlingo/api";
import {
  createPodcastPlaylist,
  deletePodcastPlaylist,
  failPodcastTranscriptionJob,
  getEpisodesBatch,
  getFavoriteEpisodeIds,
  getRecentlyPlayed,
  getSubscriptions,
  getCategories,
  getPodcastPlaylists,
  getPodcastTranscriptionJobsBatch,
  importPodcastPlaylists,
  renamePodcastPlaylist,
  resetPodcastApiRequestCacheForTest,
  saveTranscriptionJobResult,
  startPodcastTranscriptionJob,
  startListeningSessionV2,
  getTrendingPodcasts,
  searchPodcasts,
  importOPMLStreaming,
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
  afterEach(() => authService.setSessionScope(null));
  it("does not join an obsolete batch after A to B to A or delete the newer flight", async () => {
    authService.setSessionScope("account-a");
    const old = createDeferred<unknown[]>();
    const current = createDeferred<unknown[]>();
    mockedApiPost
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(current.promise);
    const first = getEpisodesBatch([42]);
    const rejected = expect(first).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    authService.setSessionScope("account-b");
    authService.setSessionScope("account-a");
    const second = getEpisodesBatch([42]);
    expect(mockedApiPost).toHaveBeenCalledTimes(2);
    old.resolve([{ episode: { id: 42, title: "Obsolete" } }]);
    await rejected;
    const third = getEpisodesBatch([42]);
    expect(mockedApiPost).toHaveBeenCalledTimes(2);
    const fresh = [{ episode: { id: 42, title: "Current" } }];
    current.resolve(fresh);
    await expect(Promise.all([second, third])).resolves.toEqual([fresh, fresh]);
  });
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

  it("normalizes favorite IDs through the direct endpoint owner", async () => {
    const response = { episode_ids: [42] };
    const deferred = createDeferred<typeof response>();
    mockedApiGet.mockReturnValue(deferred.promise);

    const first = getFavoriteEpisodeIds();
    const second = getFavoriteEpisodeIds();

    expect(mockedApiGet).toHaveBeenCalledTimes(2);
    expect(mockedApiGet).toHaveBeenCalledWith("/api/podcast/favorites/ids");

    deferred.resolve(response);
    await expect(Promise.all([first, second])).resolves.toEqual([[42], [42]]);
  });

  it("deduplicates concurrent episode batch fetches with the same IDs", async () => {
    const response = [{ episode: { id: 42 } }];
    const deferred = createDeferred<typeof response>();
    mockedApiPost.mockReturnValueOnce(deferred.promise);

    const first = getEpisodesBatch([42, 43]);
    const second = getEpisodesBatch([42, 43]);

    expect(mockedApiPost).toHaveBeenCalledTimes(1);
    expect(mockedApiPost).toHaveBeenCalledWith(
      "/api/podcast/episodes/batch",
      { episode_ids: [42, 43] },
      undefined,
    );

    deferred.resolve(response);
    await expect(Promise.all([first, second])).resolves.toEqual([
      response,
      response,
    ]);
  });

  it("delegates large metadata collections to the shared chunked endpoint", async () => {
    const ids = Array.from({ length: 201 }, (_, index) => index + 1);
    mockedApiPost.mockImplementation(async (_path, payload) =>
      (payload as { episode_ids: number[] }).episode_ids.map((id) => ({
        episode: { id, title: `Episode ${id}` },
        feed: { id: 7, title: "Shared feed" },
      })),
    );

    const items = await getEpisodesBatch(ids);

    expect(items.map((item) => item.episode.id)).toEqual(ids);
    expect(items[200].episode.feed_title).toBe("Shared feed");
    expect(
      mockedApiPost.mock.calls.map(
        (call) => (call[1] as { episode_ids: number[] }).episode_ids.length,
      ),
    ).toEqual([200, 1]);
  });

  it("forwards cancellation without joining or retiring a default batch flight", async () => {
    const ordinary = createDeferred<unknown[]>();
    const cancellable = createDeferred<unknown[]>();
    mockedApiPost
      .mockReturnValueOnce(ordinary.promise)
      .mockReturnValueOnce(cancellable.promise);
    const first = getEpisodesBatch([42]);
    const controller = new AbortController();
    const second = getEpisodesBatch([42], { signal: controller.signal });
    const rejected = expect(second).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(mockedApiPost).toHaveBeenCalledTimes(2);
    expect(mockedApiPost).toHaveBeenLastCalledWith(
      "/api/podcast/episodes/batch",
      { episode_ids: [42] },
      { signal: controller.signal },
    );

    controller.abort();
    cancellable.resolve([]);
    await rejected;
    const fresh = [{ episode: { id: 42, title: "Current" } }];
    ordinary.resolve(fresh);
    await expect(first).resolves.toEqual(fresh);
  });

  it("deduplicates concurrent transcription job batch fetches", async () => {
    const response = { jobs: {} };
    const deferred = createDeferred<typeof response>();
    mockedApiPost.mockReturnValueOnce(deferred.promise);

    const first = getPodcastTranscriptionJobsBatch([42, 43]);
    const second = getPodcastTranscriptionJobsBatch([42, 43]);

    expect(mockedApiPost).toHaveBeenCalledTimes(1);
    expect(mockedApiPost).toHaveBeenCalledWith(
      "/api/podcast/transcription-jobs/batch",
      { episode_ids: [42, 43] },
    );

    deferred.resolve(response);
    await expect(Promise.all([first, second])).resolves.toEqual([
      response,
      response,
    ]);
  });

  it("calls provider-neutral discovery and supplement endpoints", async () => {
    mockedApiGet
      .mockResolvedValueOnce([{ id: "education", slug: "education" }])
      .mockResolvedValueOnce([{ title: "Trending" }])
      .mockResolvedValueOnce([{ title: "Search result" }]);

    await expect(getCategories()).resolves.toEqual([
      { id: "education", slug: "education" },
    ]);
    await expect(
      getTrendingPodcasts({ category: "education", limit: 4 }),
    ).resolves.toEqual([{ title: "Trending" }]);
    await expect(
      searchPodcasts("science", { category: "education", limit: 3 }),
    ).resolves.toEqual([{ title: "Search result" }]);
    expect(mockedApiGet).toHaveBeenNthCalledWith(1, "/api/podcast/categories", {
      signal: expect.any(AbortSignal),
    });
    expect(mockedApiGet).toHaveBeenNthCalledWith(
      2,
      "/api/podcast/trending?limit=4&country=US&category=education",
      { signal: expect.any(AbortSignal) },
    );
    expect(mockedApiGet).toHaveBeenNthCalledWith(
      3,
      "/api/podcast/search?q=science&limit=3&country=US&category=education",
    );
  });

  it("calls server-backed playlist endpoints", async () => {
    mockedApiGet.mockResolvedValueOnce([]);
    mockedApiPost.mockResolvedValueOnce({
      id: "pl_1",
      name: "Focus",
      items: [],
    });
    mockedApiPatch.mockResolvedValueOnce({
      id: "pl_1",
      name: "Commute",
      items: [],
    });
    mockedApiDelete.mockResolvedValueOnce({ success: true });

    await expect(getPodcastPlaylists()).resolves.toEqual([]);
    await expect(createPodcastPlaylist("Focus")).resolves.toMatchObject({
      id: "pl_1",
    });
    await expect(
      renamePodcastPlaylist("pl_1", "Commute"),
    ).resolves.toMatchObject({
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

    expect(mockedApiPost).toHaveBeenCalledWith(
      "/api/podcast/playlists/import",
      {
        playlists: legacy,
      },
    );
  });

  it("calls podcast transcription job endpoints", async () => {
    const batchResponse = {
      jobs: {
        42: { id: "job-42", episode_id: 42, status: "running" },
      },
    };
    mockedApiPost
      .mockResolvedValueOnce({ status: "pending", job_id: "job-42" })
      .mockResolvedValueOnce(batchResponse)
      .mockResolvedValueOnce({ status: "completed", job_id: "job-42" })
      .mockResolvedValueOnce({ status: "failed", job_id: "job-42" });

    await expect(
      startPodcastTranscriptionJob(42, {
        force: true,
        executor: "desktop_local",
      }),
    ).resolves.toEqual({ status: "pending", job_id: "job-42" });
    await expect(getPodcastTranscriptionJobsBatch([42, 43])).resolves.toEqual(
      batchResponse,
    );
    await expect(
      saveTranscriptionJobResult({
        jobId: "job-42",
        episodeId: 42,
        fullText: "hello world",
        segments: [{ start_time: 0, end_time: 1, text: "hello world" }],
      }),
    ).resolves.toEqual({ status: "completed", job_id: "job-42" });
    await expect(
      failPodcastTranscriptionJob({ jobId: "job-42" }),
    ).resolves.toEqual({ status: "failed", job_id: "job-42" });

    expect(mockedApiPost).toHaveBeenNthCalledWith(
      1,
      "/api/podcast/episode/42/transcription-job",
      { force: true, executor: "desktop_local" },
    );
    expect(mockedApiPost).toHaveBeenNthCalledWith(
      2,
      "/api/podcast/transcription-jobs/batch",
      { episode_ids: [42, 43] },
    );
    expect(mockedApiPost).toHaveBeenNthCalledWith(
      3,
      "/api/podcast/transcription-jobs/job-42/result",
      {
        full_text: "hello world",
        segments: [{ start_time: 0, end_time: 1, text: "hello world" }],
      },
    );
    expect(mockedApiPost).toHaveBeenNthCalledWith(
      4,
      "/api/podcast/transcription-jobs/job-42/failure",
      {},
    );
  });

  it("reports structured desktop transcription failures", async () => {
    mockedApiPost.mockResolvedValueOnce({ status: "failed", job_id: "job-42" });

    await failPodcastTranscriptionJob({
      jobId: "job-42",
      errorCode: "ffmpeg_required_for_audio_recovery",
      errorMessage: "Install FFmpeg and retry transcription.",
    });

    expect(mockedApiPost).toHaveBeenCalledWith(
      "/api/podcast/transcription-jobs/job-42/failure",
      {
        error_code: "ffmpeg_required_for_audio_recovery",
        error_message: "Install FFmpeg and retry transcription.",
      },
    );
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
      startListeningSessionV2(
        42,
        "normal",
        {
          mode: "channel",
          feedId: 7,
          feedTitle: "Focus Feed",
          sourceOrder: { progress_filter: "unfinished", query: "focus" },
        },
        "Asia/Shanghai",
      ),
    ).resolves.toEqual(response);

    expect(mockedApiPost).toHaveBeenCalledWith(
      "/api/podcast/session/start-v2",
      {
        episode_id: 42,
        listening_mode: "normal",
        timezone: "Asia/Shanghai",
        playback_mode: "channel",
        playlist_id: null,
        source_type: "channel",
        source_id: "7",
        source_name: "Focus Feed",
        order_mode: "ordered",
        source_order: { progress_filter: "unfinished", query: "focus" },
      },
    );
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

describe("OPML completion cache invalidation", () => {
  it("waits for complete, publishes once and retains the importing account scope", async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller;
      },
    });
    vi.mocked(authFetch).mockResolvedValueOnce(
      new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
    );
    const scope = vi
      .spyOn(authService, "getSessionScope")
      .mockReturnValue("import-account");
    const notified = vi.fn();
    const remove = subscribeApiMutations(notified);
    try {
      const pending = importOPMLStreaming(
        new File(["<opml/>"], "subscriptions.opml"),
      );
      await Promise.resolve();
      expect(notified).not.toHaveBeenCalled();
      scope.mockReturnValue("new-account");
      const complete = 'data: {"type":"complete","imported":1,"total":1}\n\n';
      stream.enqueue(new TextEncoder().encode(complete + complete));
      stream.close();
      await expect(pending).resolves.toMatchObject({ imported: 1 });
      expect(notified).toHaveBeenCalledExactlyOnceWith({
        scope: "import-account",
        method: "POST",
        path: "/api/podcast/opml/import/stream",
      });
    } finally {
      remove();
      scope.mockRestore();
    }
  });

  it("does not report success or completed invalidation on an interrupted stream", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(
      new Response('data: {"type":"start"}\n\n', {
        headers: { "Content-Type": "text/event-stream" },
      }),
    );
    const notified = vi.fn();
    const remove = subscribeApiMutations(notified);
    try {
      await expect(
        importOPMLStreaming(new File(["<opml/>"], "subscriptions.opml")),
      ).rejects.toThrow();
      expect(notified).not.toHaveBeenCalled();
    } finally {
      remove();
    }
  });
});

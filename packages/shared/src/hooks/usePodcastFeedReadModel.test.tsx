import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
import { podcastFeedLocalResource } from "../localData/features/podcast";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
let local: Awaited<ReturnType<typeof createHookLocalDataFixture>>;
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { usePodcastFeedReadModel } from "./usePodcastFeedReadModel";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const options = { feedId: 7, locale: "en-US", pageSize: 2 };
const body = (offset = 0, firstId = 1) => ({
  feed: { id: 7, title: "Feed", rss_url: "https://feed.test/rss" },
  total_episodes: 4,
  is_subscribed: true,
  episodes: [0, 1].map((i) => ({
    id: offset + firstId + i,
    guid: String(offset + firstId + i),
    title: `Episode ${offset + firstId + i}`,
    audio_url: "https://media.test/audio.mp3",
    transcript_status: i ? "running" : "completed",
    position_seconds: 30,
    progress_percent: 30,
    is_finished: false,
  })),
});
let renderer: ReactTestRenderer | undefined;
let cache: ClientReadCache;
let runtime: ReturnType<typeof createClientReadQueryClient>;
let request: ReturnType<
  typeof vi.fn<(path: string, init?: RequestInit) => Promise<Response>>
>;
let model: ReturnType<typeof usePodcastFeedReadModel>;
let filter: "all" | "finished" | "unfinished";
let pollEpisodeImport: boolean;
function View() {
  model = usePodcastFeedReadModel({
    ...options,
    cache,
    request,
    progressFilter: filter,
    pollEpisodeImport,
    queryClient: runtime.client,
  });
  return <>{model.data.episodes.map((episode) => episode.title).join(",")}</>;
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  await act(async () => {
    renderer = create(<View />);
  });
  await flush();
}
beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  filter = "all";
  pollEpisodeImport = true;
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://backend.test", "account-a"));
  local = await createHookLocalDataFixture(cache);
  runtime = createClientReadQueryClient(cache);
  request = vi.fn(async (path) =>
    Response.json(
      body(
        Number(
          new URL(path, "https://backend.test").searchParams.get("offset"),
        ),
      ),
    ),
  );
});
afterEach(async () => {
  await act(async () => {
    renderer?.unmount();
  });
  renderer = undefined;
  runtime.dispose();
  local.dispose();
  cache.dispose();
  vi.useRealTimers();
});

describe("podcast feed read model", () => {
  it("waits for the initial local read before reporting a failed acquisition", async () => {
    let release!: () => void;
    const restoration = new Promise<void>((resolve) => {
      release = resolve;
    });
    const query = local.storage.query.bind(local.storage);
    vi.spyOn(local.storage, "query").mockImplementation(
      async (scope, options) => {
        await restoration;
        return query(scope, options);
      },
    );
    request.mockRejectedValue(new TypeError("offline"));
    try {
      await mount();
      expect(request).toHaveBeenCalled();
      expect(model.data.isLoading).toBe(true);
      expect(model.data.failure).toBeNull();
      await act(async () => release());
      await flush();
      expect(model.data.isLoading).toBe(false);
      expect(model.data.failure).toMatchObject({ code: "unavailable" });
    } finally {
      release();
    }
  });

  it("refreshes pending first imports until committed episodes are available", async () => {
    const ready = body();
    request.mockResolvedValueOnce(
      Response.json({
        ...ready,
        feed: { ...ready.feed, episode_import_status: "pending" },
        episodes: [],
        total_episodes: 0,
      }),
    );
    request.mockImplementation(async () =>
      Response.json({
        ...ready,
        feed: { ...ready.feed, episode_import_status: "ready" },
      }),
    );

    pollEpisodeImport = false;
    await mount();
    expect(model.data.feed?.episode_import_status).toBe("pending");
    expect(model.data.isSubscribed).toBe(true);
    expect(model.data.episodes).toEqual([]);
    const initialReads = request.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(request).toHaveBeenCalledTimes(initialReads);

    pollEpisodeImport = true;
    await act(async () => renderer?.update(<View />));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    await flush();
    expect(model.data.feed?.episode_import_status).toBe("ready");
    expect(model.data.episodes.map(({ id }) => id)).toEqual([2, 1]);
    const reads = request.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(request).toHaveBeenCalledTimes(reads);
  });

  it("keeps episodes visible during an expanded local read without another transport request", async () => {
    const full = body();
    full.total_episodes = 6;
    full.episodes = Array.from({ length: 6 }, (_, index) => ({
      ...full.episodes[0],
      id: index + 1,
      guid: String(index + 1),
      title: `Episode ${index + 1}`,
    }));
    request.mockImplementation(async () => Response.json(full));
    await mount();
    expect(model.data.episodes.map((row) => row.id)).toEqual([6, 5]);
    const transportCount = request.mock.calls.length;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = local.storage.query.bind(local.storage);
    const windows: number[] = [];
    vi.spyOn(local.storage, "query").mockImplementation(
      async (scope, query) => {
        if (query.collection === "podcast-episodes") {
          windows.push(query.limit);
          await pending;
        }
        return read(scope, query);
      },
    );
    try {
      await act(async () => {
        await model.actions.loadMore();
      });
      await flush();
      expect(model.data.episodes.map((row) => row.id)).toEqual([6, 5]);
      expect(renderer!.toJSON()).toBe("Episode 6,Episode 5");
      expect(model.data.feed?.title).toBe("Feed");
      expect(model.data.isLoading).toBe(false);
      expect(model.data.isLoadingMore).toBe(true);
      await act(async () => {
        await Promise.all(
          Array.from({ length: 10 }, () => model.actions.loadMore()),
        );
      });
      await flush();
      expect(windows).toEqual([5]);
      await act(async () => {
        release();
      });
      await flush();
      expect(model.data.episodes.map((row) => row.id)).toEqual([6, 5, 4, 3]);
      expect(model.data.isLoadingMore).toBe(false);
      expect(request).toHaveBeenCalledTimes(transportCount);
    } finally {
      release();
    }
  });
  it("withdraws committed metadata on an overdue acquisition denial until explicit retry", async () => {
    await mount();
    await act(async () => renderer?.unmount());
    renderer = undefined;
    runtime.dispose();
    // A new runtime restores committed records and independently revalidates.
    local.runtime.dispose();
    cache.dispose();
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(createCacheScope("https://backend.test", "account-a"));
    await local.rebind(cache);
    await vi.advanceTimersByTimeAsync(6_000);
    runtime = createClientReadQueryClient(cache);
    request
      .mockClear()
      .mockImplementation(async () => new Response(null, { status: 403 }));
    await mount();
    expect(request).toHaveBeenCalledOnce();
    expect(model.data.feed).toBeUndefined();
    expect(model.data.episodes).toEqual([]);
    expect(model.data.failure).toMatchObject({ code: "forbidden" });
    await flush();
    expect(request).toHaveBeenCalledOnce();
    request.mockImplementation(async () => Response.json(body()));
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.feed?.title).toBe("Feed");
  });

  it("restores saved metadata and progress previews during a held synchronization without treating them as live playback authority", async () => {
    await local.runtime.synchronize(
      podcastFeedLocalResource(request, {
        feedId: options.feedId,
        query: "",
        filter: "all",
        limit: options.pageSize,
      }),
    );
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    const waiting: Array<(response: Response) => void> = [];
    request
      .mockReset()
      .mockImplementation(() => new Promise((done) => waiting.push(done)));
    await mount();
    expect(waiting).toHaveLength(1);
    expect(model.data.feed?.title).toBe("Feed");
    expect(model.data.episodes.map((episode) => episode.title)).toEqual([
      "Episode 2",
      "Episode 1",
    ]);
    expect(model.data.episodes[0].preview?.position_seconds).toBe(30);
    expect(model.data.isSubscribed).toBe(true);
    expect(model.data.episodes[0].transcript_available).toBe(false);
    expect(model.data.episodes[1].transcript_available).toBe(true);
    expect(model.data.isLoading).toBe(false);
    await act(async () => {
      waiting.forEach((done) => done(Response.json(body())));
    });
    await flush();
    expect(model.data.episodes[0].preview?.position_seconds).toBe(30);
    expect(model.data.isSubscribed).toBe(true);
  });

  it("joins repeated pagination requests and matches short-lived progress by episode ID", async () => {
    await mount();
    const waiting: Array<(response: Response) => void> = [];
    request
      .mockClear()
      .mockImplementation(() => new Promise((done) => waiting.push(done)));
    let a!: Promise<void>;
    let b!: Promise<void>;
    await act(async () => {
      a = model.actions.loadMore();
      b = model.actions.loadMore();
    });
    await flush();
    expect(waiting).toHaveLength(1);
    await act(async () => {
      waiting.forEach((done) => done(Response.json(body(2))));
      await Promise.all([a, b]);
    });
    await flush();
    expect(model.data.episodes.map((episode) => episode.id)).toEqual([
      4, 3, 2, 1,
    ]);
    expect(
      model.data.episodes.every(
        (episode) => episode.preview?.id === episode.id,
      ),
    ).toBe(true);
    expect(model.data.hasNextPage).toBe(false);
  });

  it("retains a saved tail when a refreshed offset page omits it without an authoritative deletion", async () => {
    await mount();
    await act(async () => {
      await model.actions.loadMore();
    });
    await flush();
    expect(model.data.episodes).toHaveLength(4);
    const waiting: Array<(response: Response) => void> = [];
    request.mockImplementation(async (path) => {
      const offset = Number(
        new URL(path, "https://backend.test").searchParams.get("offset"),
      );
      return offset === 0
        ? Response.json(body(0, 10))
        : new Promise<Response>((done) => waiting.push(done));
    });
    let refreshed!: ReturnType<typeof model.actions.refresh>;
    await act(async () => {
      refreshed = model.actions.refresh();
    });
    await flush();
    expect(model.data.episodes.map((episode) => episode.id)).toEqual([
      11, 10, 4, 3,
    ]);
    await act(async () => {
      waiting.forEach((done) => done(Response.json(body(2, 10))));
      await refreshed;
    });
    await flush();
    await act(async () => {
      await model.actions.loadMore();
    });
    await flush();
    expect(model.data.episodes.map((episode) => episode.id)).toEqual([
      11, 10, 4, 3, 2, 1,
    ]);
  });

  it("bounds a stalled filter request and ignores its response after retry", async () => {
    const saved = body();
    saved.episodes[0].is_finished = true;
    request.mockResolvedValueOnce(Response.json(saved));
    await mount();
    let release!: (response: Response) => void;
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    filter = "unfinished";
    await act(async () => renderer!.update(<View />));
    await flush();
    expect(model.data.episodes.map(({ id }) => id)).toEqual([2]);
    expect(model.data.hasProvisionalEpisodes).toBe(true);
    expect(model.data.coverage).toBe("partial");
    expect(model.data.hasNextPage).toBe(false);
    expect(model.data.failure).toBeNull();
    const signal = request.mock.calls.at(-1)?.[1]?.signal;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await flush();
    expect(signal?.aborted).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
    expect(model.data.failure).toMatchObject({ code: "unavailable" });
    expect(model.data.isRefreshing).toBe(false);
    expect(model.data.episodes.map(({ id }) => id)).toEqual([2]);

    request.mockResolvedValueOnce(Response.json(body(0, 10)));
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.failure).toBeNull();
    expect(model.data.hasProvisionalEpisodes).toBe(false);
    expect(model.data.hasNextPage).toBe(true);
    expect(model.data.episodes.map(({ id }) => id)).toEqual([11, 10]);
    await act(async () => release(Response.json(body(0, 20))));
    await flush();
    expect(model.data.episodes.map(({ id }) => id)).toEqual([11, 10]);
  });

  it("cancels a stalled body and exposes its failure to a new observer during cooldown", async () => {
    await mount();
    const cancel = vi.fn();
    request.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    filter = "finished";
    await act(async () => renderer!.update(<View />));
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    await flush();
    expect(cancel).toHaveBeenCalledOnce();
    await act(async () => renderer!.unmount());
    await mount();
    expect(request).toHaveBeenCalledTimes(2);
    expect(model.data.failure).toMatchObject({ code: "unavailable" });
    expect(model.data.episodes).toEqual([]);
  });

  it("reports an offline cold filter with no matches and recovers on reconnect", async () => {
    const saved = body();
    saved.episodes.forEach((episode) => {
      episode.is_finished = true;
    });
    request.mockResolvedValueOnce(Response.json(saved));
    await mount();
    local.runtime.setAvailable(false);
    filter = "unfinished";
    await act(async () => renderer!.update(<View />));
    await flush();
    expect(model.data.feed?.title).toBe("Feed");
    expect(model.data.episodes).toEqual([]);
    expect(model.data.failure).toMatchObject({ code: "unavailable" });
    expect(request).toHaveBeenCalledOnce();
    await act(async () => local.runtime.setAvailable(true));
    await flush();
    expect(model.data.failure).toBeNull();
    expect(model.data.episodes.map(({ id }) => id)).toEqual([2, 1]);
  });

  it("keeps only the same feed's header while replacement filters wait for local data", async () => {
    await mount();
    request.mockReturnValue(new Promise(() => undefined));
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const query = local.storage.query.bind(local.storage);
    const storageRead = vi
      .spyOn(local.storage, "query")
      .mockImplementation(async (...args) => {
        await pending;
        return query(...args);
      });
    try {
      filter = "finished";
      await act(async () => renderer!.update(<View />));
      await flush();
      expect(model.data.isLoading).toBe(true);
      expect(model.data.feed?.title).toBe("Feed");
      expect(model.data.isSubscribed).toBe(true);
      expect(model.data.episodes).toEqual([]);

      await act(async () =>
        cache.setScope(createCacheScope("https://backend.test", "account-b")),
      );
      await flush();
      expect(model.data.feed).toBeUndefined();
      expect(model.data.isSubscribed).toBeUndefined();
      expect(model.data.episodes).toEqual([]);
    } finally {
      storageRead.mockRestore();
      await act(async () => release());
      await flush();
    }
  });

  it("does not publish a same-account retired filter failure into the current window", async () => {
    let rejectOld!: (reason: unknown) => void;
    request.mockImplementation(async (path) => {
      if (
        !new URL(path, "https://backend.test").searchParams.has(
          "progress_filter",
        )
      )
        return new Promise<Response>((_resolve, reject) => {
          rejectOld = reject;
        });
      const response = body();
      response.episodes.forEach((episode) => {
        episode.is_finished = true;
      });
      return Response.json(response);
    });
    await mount();
    filter = "finished";
    await act(async () => renderer!.update(<View />));
    await flush();
    expect(model.data.episodes).toHaveLength(2);
    await act(async () => {
      rejectOld(new TypeError("private old transport"));
    });
    await flush();
    expect(model.data.failure).toBeNull();
    expect(model.data.episodes).toHaveLength(2);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("keeps metadata on transient state failure and clears denied core until explicit retry", async () => {
    await mount();
    request.mockRejectedValue(new TypeError("offline"));
    await act(async () => {
      await model.actions.refresh();
    });
    await flush();
    expect(model.data.feed?.title).toBe("Feed");
    expect(model.data.failure).toMatchObject({ code: "unavailable" });
    request.mockImplementation(async () => new Response(null, { status: 403 }));
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.feed).toBeUndefined();
    expect(model.data.episodes).toEqual([]);
    expect(model.data.isSubscribed).toBeUndefined();
    const count = request.mock.calls.length;
    await flush();
    expect(request).toHaveBeenCalledTimes(count);
    request.mockImplementation(async () => Response.json(body()));
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.episodes).toHaveLength(2);
  });
});

import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import {
  podcastFeedPageResource,
  podcastFeedStatePageResource,
} from "../clientCache/resources/podcastFeed";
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
let filter: "all" | "finished";
function View() {
  model = usePodcastFeedReadModel({
    ...options,
    cache,
    request,
    progressFilter: filter,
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
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  filter = "all";
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account-a");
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
  cache.dispose();
  vi.useRealTimers();
});

describe("podcast feed read model", () => {
  it("retires still-fresh core when only short-lived state confirms denial", async () => {
    await mount();
    await act(async () => renderer?.unmount());
    renderer = undefined;
    runtime.dispose();
    // Catalog is fresh for five minutes; only state requires a network read.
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

  it("shows cached episodes while both validations wait and does not invent expired progress or subscription state", async () => {
    await cache.read(
      podcastFeedPageResource(request, { ...options, index: 0, offset: 0 }),
    );
    await cache.read(
      podcastFeedStatePageResource(request, {
        ...options,
        index: 0,
        offset: 0,
      }),
    );
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    const waiting: Array<(response: Response) => void> = [];
    request
      .mockReset()
      .mockImplementation(() => new Promise((done) => waiting.push(done)));
    await mount();
    expect(waiting).toHaveLength(2);
    expect(model.data.feed?.title).toBe("Feed");
    expect(model.data.episodes.map((episode) => episode.title)).toEqual([
      "Episode 1",
      "Episode 2",
    ]);
    expect(model.data.episodes[0].preview).toBeUndefined();
    expect(model.data.isSubscribed).toBeUndefined();
    expect(model.data.episodes[0].transcript_available).toBe(true);
    expect(model.data.episodes[1].transcript_available).toBe(false);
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
    expect(waiting).toHaveLength(2);
    await act(async () => {
      waiting.forEach((done) => done(Response.json(body(2))));
      await Promise.all([a, b]);
    });
    await flush();
    expect(model.data.episodes.map((episode) => episode.id)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(
      model.data.episodes.every(
        (episode) => episode.preview?.id === episode.id,
      ),
    ).toBe(true);
    expect(model.data.hasNextPage).toBe(false);
  });

  it("removes an old live tail as soon as the refreshed first page changes", async () => {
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
    expect(model.data.episodes.map((episode) => episode.id)).toEqual([10, 11]);
    await act(async () => {
      waiting.forEach((done) => done(Response.json(body(2, 10))));
      await refreshed;
    });
    await flush();
    expect(model.data.episodes.every((episode) => episode.id >= 10)).toBe(true);
  });

  it("does not carry another filter or account's pages while replacement reads wait", async () => {
    await mount();
    request.mockReturnValue(new Promise(() => undefined));
    filter = "finished";
    await act(async () => {
      renderer!.update(<View />);
    });
    await flush();
    expect(model.data.episodes).toEqual([]);
    expect(model.data.isSubscribed).toBeUndefined();
    await act(async () => {
      cache.setScope("account-b");
    });
    await flush();
    expect(model.data.feed).toBeUndefined();
    expect(model.data.episodes).toEqual([]);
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

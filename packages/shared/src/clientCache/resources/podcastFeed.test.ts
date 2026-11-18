import { describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientReadCache";
import { createMemoryCacheStorage } from "../memoryStorage";
import { createCacheKey } from "../identity";
import {
  podcastFeedPageResource,
  podcastFeedStatePageResource,
} from "./podcastFeed";

const options = {
  feedId: 7,
  pageSize: 1,
  offset: 0,
  index: 0,
  locale: "en-US",
};
const body = (episodeId = 1) => ({
  feed: {
    id: 7,
    title: "Feed",
    rss_url: "https://feed.test/rss",
    author: "Host",
  },
  total_episodes: 4,
  is_subscribed: true,
  episodes: [
    {
      id: episodeId,
      guid: `episode-${episodeId}`,
      title: `Episode ${episodeId}`,
      audio_url: "https://media.test/audio?signature=private",
      image_url: "https://media.test/cover.png",
      artwork: {
        thumbnail_url: "/api/podcast/episode/1/artwork?variant=thumb",
        version: "cover1",
      },
      duration_seconds: 100,
      file_size: 1234,
      published_at: "2026-09-01T00:00:00Z",
      transcript_status: "running",
      job_id: "private-job",
      provider_error: "private error",
      chapters: [{ title: "not part of a finite list preview" }],
      position_seconds: 30,
      progress_percent: 30,
      is_finished: false,
    },
  ],
});
const request = (value: unknown) =>
  vi.fn(async (_path: string, _init?: RequestInit) => Response.json(value));
const context = { signal: new AbortController().signal, validators: {} };

describe("podcast finite feed resources", () => {
  it("removes credential-bearing GUID URLs while preserving opaque identifiers", async () => {
    const value = body();
    value.episodes[0].guid = "https://media.test/audio?signature=private";
    const core = podcastFeedPageResource(request(value), options);
    const result = await core.fetch(context);
    if (result.status !== "modified") throw new Error("Expected core");
    expect(result.data.episodes[0].guid).toBe("");
    expect(core.validate(result.data)).toBe(true);
  });
  it("handles Unicode edits and bounds searchable page identity", () => {
    const resource = podcastFeedPageResource(request(body()), {
      ...options,
      query: "\ud800",
    });
    expect(() => createCacheKey(resource)).not.toThrow();
    expect(() =>
      createCacheKey(
        podcastFeedPageResource(request(body()), {
          ...options,
          query: "汉".repeat(256),
        }),
      ),
    ).not.toThrow();
    expect(() =>
      podcastFeedPageResource(request(body()), {
        ...options,
        query: "a".repeat(257),
      }),
    ).toThrow();
  });
  it("separates stable metadata from progress, subscription state, jobs and signed URLs", async () => {
    const core = podcastFeedPageResource(request(body()), options);
    const result = await core.fetch(context);
    expect(result.status).toBe("modified");
    if (result.status !== "modified") return;
    expect(core.validate(result.data)).toBe(true);
    expect(result.data.episodes[0]).toMatchObject({
      id: 1,
      title: "Episode 1",
      audio_url: "",
      feed_title: "Feed",
      transcript_available: false,
      file_size: 1234,
      artwork: { version: "cover1" },
    });
    expect(JSON.stringify(result.data)).not.toMatch(
      /private|is_subscribed|position_seconds|progress_percent|is_finished|chapters|job_id/,
    );
    const state = podcastFeedStatePageResource(request(body()), options);
    const preview = await state.fetch(context);
    if (preview.status !== "modified") throw new Error("Expected state");
    expect(state.validate(preview.data)).toBe(true);
    expect(preview.data).toEqual({
      offset: 0,
      total_episodes: 4,
      is_subscribed: true,
      episodes: [
        {
          id: 1,
          position_seconds: 30,
          progress_percent: 30,
          is_finished: false,
        },
      ],
    });
    expect(JSON.stringify(preview.data)).not.toMatch(
      /audio_url|transcript|job|Feed|private/,
    );
  });

  it("preserves completed transcript availability without reviving provider jobs", async () => {
    const data = body();
    data.episodes[0].transcript_status = "completed";
    const resource = podcastFeedPageResource(request(data), options);
    const result = await resource.fetch(context);
    if (result.status !== "modified") throw new Error("Expected core");
    expect(result.data.episodes[0].transcript_available).toBe(true);
    expect(resource.validate(result.data)).toBe(true);
  });

  it("includes locale, progress membership and literal search text in the family but not offset", async () => {
    const transport = request(body());
    const core = podcastFeedPageResource(transport, {
      ...options,
      query: " https://title.test/a?q=one ",
    });
    expect(() => createCacheKey(core)).not.toThrow();
    await core.fetch(context);
    expect(
      new URL(
        transport.mock.calls[0][0],
        "https://backend.test",
      ).searchParams.get("q"),
    ).toBe("https://title.test/a?q=one");
    expect(
      podcastFeedPageResource(transport, {
        ...options,
        progressFilter: "finished",
      }).domain,
    ).toBe("user-state-preview");
    expect(podcastFeedPageResource(transport, options).domain).toBe(
      "podcast-catalog",
    );
    const next = podcastFeedPageResource(transport, {
      ...options,
      offset: 1,
      index: 1,
      revision: 1,
      query: "https://title.test/a?q=one",
    });
    expect(next.parameters).toEqual(core.parameters);
    expect(
      createCacheKey(
        podcastFeedPageResource(transport, { ...options, locale: "ja-JP" }),
      ),
    ).not.toBe(createCacheKey(podcastFeedPageResource(transport, options)));
  });

  it("rejects another feed, duplicate episodes, invalid progress and oversized pages", async () => {
    const wrong = body();
    wrong.feed.id = 8;
    await expect(
      podcastFeedPageResource(request(wrong), options).fetch(context),
    ).rejects.toMatchObject({ code: "invalid-response" });
    const duplicated = body();
    duplicated.episodes.push(duplicated.episodes[0]);
    await expect(
      podcastFeedPageResource(request(duplicated), {
        ...options,
        pageSize: 2,
      }).fetch(context),
    ).rejects.toMatchObject({ code: "invalid-response" });
    await expect(
      podcastFeedPageResource(request(duplicated), options).fetch(context),
    ).rejects.toMatchObject({ code: "invalid-response" });
    const invalidState = body();
    invalidState.episodes[0].progress_percent = 101;
    await expect(
      podcastFeedStatePageResource(request(invalidState), options).fetch(
        context,
      ),
    ).rejects.toMatchObject({ code: "invalid-response" });
  });

  it("retains core metadata after the progress display window expires", async () => {
    let now = 1_000_000;
    const cache = new ClientReadCache(createMemoryCacheStorage(), {
      now: () => now,
    });
    cache.setScope("account");
    const transport = request(body());
    const core = podcastFeedPageResource(transport, options);
    const state = podcastFeedStatePageResource(transport, options);
    await cache.read(core);
    await cache.read(state);
    now += 16 * 60_000;
    transport.mockRejectedValue(new TypeError("offline"));
    expect((await cache.read(core)).data.episodes[0].title).toBe("Episode 1");
    await expect(cache.read(state)).rejects.toMatchObject({
      code: "unavailable",
    });
    cache.dispose();
  });

  it("restores at most three episode pages and never persists the fourth", async () => {
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope("account");
    const transport = vi.fn(async (path: string) =>
      Response.json(
        body(
          Number(
            new URL(path, "https://backend.test").searchParams.get("offset"),
          ) + 1,
        ),
      ),
    );
    const head = await cache.read(podcastFeedPageResource(transport, options));
    for (let index = 1; index < 4; index++)
      await cache.read(
        podcastFeedPageResource(transport, {
          ...options,
          index,
          offset: index,
          revision: head.pageRevision,
        }),
      );
    transport.mockRejectedValue(new TypeError("offline"));
    for (let index = 0; index < 3; index++) {
      const restored = await cache.read(
        podcastFeedPageResource(transport, {
          ...options,
          index,
          offset: index,
          ...(index ? { revision: head.pageRevision } : {}),
        }),
      );
      expect(restored.data.episodes[0].id).toBe(index + 1);
    }
    await expect(
      cache.read(
        podcastFeedPageResource(transport, {
          ...options,
          index: 3,
          offset: 3,
          revision: head.pageRevision,
        }),
      ),
    ).rejects.toMatchObject({ code: "unavailable" });
    cache.dispose();
  });
});

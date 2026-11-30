import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientReadCache";
import { createMemoryCacheStorage } from "../memoryStorage";
import { createCacheKey } from "../identity";
import {
  podcastTrendingResource,
  podcastCategoriesResource,
  podcastFavoritesResource,
  podcastPlaylistsResource,
  podcastPlaylistResource,
  podcastLibraryEpisodesResource,
  projectPodcastTrending,
  projectPodcastFavorites,
} from "./podcastLibrary";

const playlist = {
  id: "learning",
  name: "Learning",
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
  items: [{ episode_id: 42, added_at: "2026-09-01T00:00:00Z" }],
};
const episode = {
  episode: {
    id: 42,
    guid: "42",
    title: "Saved episode",
    audio_url: "https://cdn.test/audio.mp3?token=secret",
    transcript_status: "processing",
    position_seconds: 90,
    is_finished: true,
    artwork: { thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb" },
  },
  feed: { id: 7, title: "Saved feed", rss_url: "https://feed.test/rss" },
  favorited_at: "2026-09-01T00:00:00Z",
};
const trending = [
  {
    title: "Trending",
    rss_url: "https://feed.test/rss",
    categories: [],
    is_subscribed: false,
    artwork_url: "https://cdn.test/cover.jpg",
    artwork: {
      thumbnail_url: "/api/podcast/discovery/artwork?token=secret",
      image_url: "https://cdn.test/cover.jpg",
    },
  },
];
let owners: ClientReadCache[] = [];
afterEach(() => {
  owners.forEach((cache) => cache.dispose());
  owners = [];
});

const DAY_MS = 24 * 60 * 60_000;
const discoveryRestoreAge = 7 * DAY_MS - 1;
const scenarios = [
  [
    "Trending",
    (load: () => Promise<unknown>) =>
      podcastTrendingResource(load, { locale: "en-US", limit: 20 }),
    trending,
    discoveryRestoreAge,
  ],
  [
    "Categories",
    (load: () => Promise<unknown>) => podcastCategoriesResource(load, "en-US"),
    [{ id: "1", slug: "science", name: "Science" }],
    discoveryRestoreAge,
  ],
  [
    "Favorites",
    (load: () => Promise<unknown>) =>
      podcastFavoritesResource(load, {
        locale: "en-US",
        limit: 200,
        offset: 0,
      }),
    [episode],
  ],
  ["Playlists", podcastPlaylistsResource, [playlist]],
  [
    "Playlist detail",
    (load: () => Promise<unknown>) => podcastPlaylistResource(load, "learning"),
    playlist,
  ],
  [
    "Playlist episodes",
    (load: () => Promise<unknown>) =>
      podcastLibraryEpisodesResource(load, [42]),
    [episode],
  ],
] as const;

describe("persistent podcast library previews", () => {
  it.each(scenarios)(
    "restores %s after restart and failed refresh without extending age",
    async (_name, build, value, restoreAge = 6 * 60_000) => {
      let now = 1_000_000;
      const storage = createMemoryCacheStorage();
      const makeOwner = () => {
        const cache = new ClientReadCache(storage, { now: () => now });
        cache.setScope("account-a");
        owners.push(cache);
        return cache;
      };
      const load = vi.fn(async () => value);
      const resource = build(load) as ReturnType<
        typeof podcastPlaylistsResource
      >;
      const first = makeOwner();
      const saved = await first.read(resource);
      await vi.waitFor(async () =>
        expect((await storage.usage()).entries).toBe(1),
      );
      first.dispose();
      now += restoreAge;
      load.mockRejectedValue(new TypeError("offline"));
      const restarted = makeOwner();
      const onCached = vi.fn();
      const restored = await restarted.read(resource, { onCached });
      expect(restored).toMatchObject({
        data: saved.data,
        source: "disk",
        refreshFailed: true,
        updatedAt: 1_000_000,
      });
      expect(onCached).toHaveBeenCalled();
      restarted.setScope("account-b");
      await expect(restarted.read(resource)).rejects.toMatchObject({
        code: "unavailable",
      });
    },
  );

  it("strips capabilities, signed playback URLs, provider errors and live job/progress state", () => {
    const chart = projectPodcastTrending(trending);
    expect(chart[0].artwork?.thumbnail_url).toBeNull();
    expect(chart[0].artwork_url).toBe("https://cdn.test/cover.jpg");
    const favorites = projectPodcastFavorites([
      { ...episode, error: "private/path" },
    ]);
    expect(favorites[0].episode).toMatchObject({
      audio_url: "",
      transcript_status: "none",
      position_seconds: 0,
      is_finished: false,
    });
    expect(JSON.stringify([chart, favorites])).not.toMatch(
      /secret|private\/path|processing/,
    );
    expect(favorites[0].episode).toHaveProperty(
      "artwork.thumbnail_url",
      "/api/podcast/feed/7/artwork?variant=thumb",
    );
  });

  it("keys chart variants and episode membership separately while ignoring batch order", () => {
    const load = vi.fn();
    const base = { locale: "en-US", limit: 20 };
    const variants = [
      base,
      { ...base, category: "science" },
      { ...base, limit: 50 },
      { ...base, locale: "zh-CN" },
    ];
    expect(
      new Set(
        variants.map((options) =>
          createCacheKey(podcastTrendingResource(load, options)),
        ),
      ).size,
    ).toBe(4);
    expect(createCacheKey(podcastLibraryEpisodesResource(load, [42, 43]))).toBe(
      createCacheKey(podcastLibraryEpisodesResource(load, [43, 42])),
    );
  });

  it("withdraws a restored chart on access denial and refuses expired offline snapshots", async () => {
    let now = 1_000_000;
    const storage = createMemoryCacheStorage();
    const cache = new ClientReadCache(storage, { now: () => now });
    owners.push(cache);
    cache.setScope("account-a");
    const load = vi.fn(async () => trending);
    const resource = podcastTrendingResource(load, {
      locale: "en-US",
      limit: 20,
    });
    await cache.read(resource);
    now += 6 * 60_000;
    load.mockRejectedValue({ status: 403 });
    await expect(cache.read(resource)).rejects.toMatchObject({
      code: "forbidden",
    });
    load.mockResolvedValue(trending);
    await cache.read(resource, { force: true });
    await vi.waitFor(async () =>
      expect((await storage.usage()).entries).toBe(1),
    );
    now += 7 * DAY_MS;
    load.mockRejectedValue(new TypeError("offline"));
    const onCached = vi.fn();
    await expect(cache.read(resource, { onCached })).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(onCached).not.toHaveBeenCalled();
  });
});

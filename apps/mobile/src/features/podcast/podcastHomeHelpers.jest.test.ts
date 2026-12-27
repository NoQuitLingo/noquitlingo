import { createTestI18nRuntime } from "@noquitlingo/i18n/testing";
import type { PodcastHomeHelpersLocalization } from "./podcastHomeHelpers";
import {
  buildDownloadCoverImageMap,
  filterRecentlyPlayedItems,
  formatClockTime,
  formatDownloadSize as formatDownloadSizeLocalized,
  getRecentlyPlayedProgressPercent,
  groupFavoritesByFeed as groupFavoritesByFeedLocalized,
  getVisibleFavoriteFeedSections,
  isSamePodcastEpisodeIdentity,
  normalizeDownloadEpisodeMetadata,
  normalizeRecentlyPlayedItems as normalizeRecentlyPlayedItemsLocalized,
  resolvePodcastEpisodeArtworkImageUrl,
  resolvePodcastArtworkImageUrl,
  resolvePodcastArtworkImageUrls,
  resolveDownloadedEpisodeCoverImageUrl,
  resolveDownloadedEpisodeCoverImageUrls,
  normalizeTopTab,
  readStringParam,
  resolvePodcastFavoritePlaybackBadgeState,
  sortFavoritesByFavoriteTime,
} from "./podcastHomeHelpers";

let localization: PodcastHomeHelpersLocalization;

beforeAll(async () => {
  const runtime = await createTestI18nRuntime("en-US");
  localization = {
    formatter: runtime.formatter,
    t: runtime.t.bind(runtime),
  };
});

const formatDownloadSize = (bytes: number) =>
  formatDownloadSizeLocalized(bytes, localization.formatter);
const normalizeRecentlyPlayedItems = (
  payload: unknown,
  resolver?: Parameters<typeof normalizeRecentlyPlayedItemsLocalized>[2],
) => normalizeRecentlyPlayedItemsLocalized(payload, localization, resolver);
const groupFavoritesByFeed = (
  items: Parameters<typeof groupFavoritesByFeedLocalized>[0],
) => groupFavoritesByFeedLocalized(items, localization.formatter.compare);

describe("podcastHomeHelpers under Jest", () => {
  it("normalizes route params and top tabs", () => {
    expect(readStringParam(["downloads", "search"])).toBe("downloads");
    expect(readStringParam(undefined)).toBe("");
    expect(normalizeTopTab("favorites")).toBe("favorites");
    expect(normalizeTopTab("unknown")).toBe("library");
  });

  it("keeps favorite playing and buffering states distinct", () => {
    expect(
      resolvePodcastFavoritePlaybackBadgeState({
        isCurrent: true,
        isPlaying: true,
        isBuffering: false,
      }),
    ).toBe("playing");
    expect(
      resolvePodcastFavoritePlaybackBadgeState({
        isCurrent: true,
        isPlaying: true,
        isBuffering: true,
      }),
    ).toBe("buffering");
    expect(
      resolvePodcastFavoritePlaybackBadgeState({
        isCurrent: false,
        isPlaying: true,
        isBuffering: true,
      }),
    ).toBe("idle");
  });

  it("formats download sizes and clock durations", () => {
    expect(formatDownloadSize(1024 * 1024 * 12.34)).toBe("12.3 MB");
    expect(formatClockTime(65)).toBe("1:05");
    expect(formatClockTime(-1)).toBe("0:00");
  });

  it("normalizes and filters recently played items", () => {
    const normalized = normalizeRecentlyPlayedItems([
      {
        episode: {
          id: 1,
          title: "",
          duration_seconds: 10,
          position_seconds: 8,
        },
        feed: { id: 10, title: "" },
      },
      {
        episode: {
          id: 2,
          title: "Episode 2",
          duration_seconds: 10,
          position_seconds: 6,
        },
        feed: { id: 20, title: "Feed 2" },
      },
      {
        episode: {
          id: 4,
          title: "Episode 4",
          duration_seconds: 10,
          position_seconds: 4,
          is_finished: true,
        },
        feed: { id: 40, title: "Feed 4" },
      },
      { episode: { id: 3 } },
    ]);

    expect(normalized).toHaveLength(3);
    expect(normalized[0]?.episode.title).toBe("Episode 1");
    expect(normalized[0]?.feed.title).toBe("Unknown Feed");
    expect(
      filterRecentlyPlayedItems(normalized).map((item) => item.episode.id),
    ).toEqual([2]);
  });

  it("normalizes empty recently played data and preserves null image URLs", () => {
    expect(normalizeRecentlyPlayedItems(null)).toEqual([]);
    expect(normalizeRecentlyPlayedItems({ items: [] })).toEqual([]);

    const normalized = normalizeRecentlyPlayedItems([
      {
        episode: { id: 1, title: "Episode", image_url: null },
        feed: { id: 10, title: "Feed", image_url: null },
      },
    ]);

    expect(normalized[0]?.episode.image_url).toBeNull();
    expect(normalized[0]?.feed.image_url).toBeNull();
  });

  it("normalizes recently played artwork thumbnails before original image URLs", () => {
    const resolver = (value?: string | null) =>
      value?.startsWith("/") ? `https://api.test${value}` : value?.trim();

    const normalized = normalizeRecentlyPlayedItems(
      [
        {
          episode: {
            id: 1,
            title: "Episode",
            image_url: "https://cdn.example.com/episode-large.jpg",
            artwork: {
              thumbnail_url: "/api/podcast/episode/1/artwork?variant=thumb",
              image_url: "https://cdn.example.com/episode-large.jpg",
            },
          },
          feed: {
            id: 10,
            title: "Feed",
            image_url: "https://cdn.example.com/feed-large.jpg",
            artwork: {
              thumbnail_url: "/api/podcast/feed/10/artwork?variant=thumb",
              image_url: "https://cdn.example.com/feed-large.jpg",
            },
          },
        },
      ],
      resolver,
    );

    expect(normalized[0]?.episode.image_url).toBe(
      "https://api.test/api/podcast/episode/1/artwork?variant=thumb",
    );
    expect(normalized[0]?.feed.image_url).toBe(
      "https://api.test/api/podcast/feed/10/artwork?variant=thumb",
    );
  });

  it("reuses feed thumbnail when recently played episode artwork source matches feed", () => {
    const resolver = (value?: string | null) =>
      value?.startsWith("/") ? `https://api.test${value}` : value?.trim();

    const normalized = normalizeRecentlyPlayedItems(
      [
        {
          episode: {
            id: 1,
            title: "Episode",
            image_url: "https://cdn.example.com/shared.jpg",
            artwork: {
              thumbnail_url: "/api/podcast/episode/1/artwork?variant=thumb",
              image_url: "https://cdn.example.com/shared.jpg",
            },
          },
          feed: {
            id: 10,
            title: "Feed",
            image_url: "https://cdn.example.com/shared.jpg",
            artwork: {
              thumbnail_url: "/api/podcast/feed/10/artwork?variant=thumb",
              image_url: "https://cdn.example.com/shared.jpg",
            },
          },
        },
      ],
      resolver,
    );

    expect(normalized[0]?.episode.image_url).toBe(
      "https://api.test/api/podcast/feed/10/artwork?variant=thumb",
    );
  });

  it("computes recently played progress", () => {
    expect(
      getRecentlyPlayedProgressPercent({
        id: 1,
        title: "Episode",
        progress_percent: 150,
      }),
    ).toBe(100);
    expect(
      getRecentlyPlayedProgressPercent({
        id: 1,
        title: "Episode",
        duration_seconds: 200,
        position_seconds: 33,
      }),
    ).toBe(16.5);
  });

  it("sorts and groups favorites by existing ordering rules", () => {
    const items = [
      {
        favorited_at: "2024-01-01T00:00:00Z",
        episode: { id: 1 },
        feed: { id: 1, title: "B" },
      },
      {
        favorited_at: "2024-02-01T00:00:00Z",
        episode: { id: 2 },
        feed: { id: 2, title: "A" },
      },
      {
        favorited_at: "2024-03-01T00:00:00Z",
        episode: { id: 3 },
        feed: { id: 1, title: "B" },
      },
    ];

    expect(
      sortFavoritesByFavoriteTime(items).map((item) => item.episode.id),
    ).toEqual([3, 2, 1]);
    expect(groupFavoritesByFeed(items).map((group) => group.feedId)).toEqual([
      1, 2,
    ]);
    expect(
      groupFavoritesByFeed(items)[0]?.data.map((item) => item.episode.id),
    ).toEqual([3, 1]);
  });

  it("sorts favorites with invalid or missing timestamps as oldest", () => {
    const items = [
      {
        favorited_at: "bad-date",
        episode: { id: 1 },
        feed: { id: 1, title: "B" },
      },
      { episode: { id: 2 }, feed: { id: 2, title: "A" } },
      {
        favorited_at: "2024-03-01T00:00:00Z",
        episode: { id: 3 },
        feed: { id: 3, title: "C" },
      },
    ];

    expect(
      sortFavoritesByFavoriteTime(items).map((item) => item.episode.id),
    ).toEqual([3, 1, 2]);
    expect(groupFavoritesByFeed(items).map((group) => group.feedId)).toEqual([
      3, 2, 1,
    ]);
  });

  it("uses feed artwork when refreshing downloaded episode metadata without episode artwork", () => {
    const metadata = normalizeDownloadEpisodeMetadata({
      episode: {
        id: 42,
        title: "Downloaded episode",
        image_url: "   ",
      },
      feed: {
        image_url: "  https://example.com/feed.jpg  ",
      },
    });

    expect(metadata).toMatchObject({
      id: 42,
      title: "Downloaded episode",
      image_url: "https://example.com/feed.jpg",
    });
  });

  it("prefers structured episode thumbnail artwork for downloaded episode metadata", () => {
    const metadata = normalizeDownloadEpisodeMetadata({
      episode: {
        id: 42,
        title: "Downloaded episode",
        image_url: "https://example.com/episode-large.jpg",
        artwork: {
          thumbnail_url: "  /api/podcast/episode/42/artwork?variant=thumb  ",
          image_url: "https://example.com/episode-artwork.jpg",
          version: "v2",
        },
      } as any,
      feed: {
        image_url: "https://example.com/feed.jpg",
      },
    });

    expect(metadata.image_url).toBe(
      "/api/podcast/episode/42/artwork?variant=thumb",
    );
  });

  it("keeps favorite feed headers visible while hiding collapsed feed episodes", () => {
    const items = [
      {
        favorited_at: "2024-01-01T00:00:00Z",
        episode: { id: 1 },
        feed: { id: 1, title: "B" },
      },
      {
        favorited_at: "2024-02-01T00:00:00Z",
        episode: { id: 2 },
        feed: { id: 2, title: "A" },
      },
      {
        favorited_at: "2024-03-01T00:00:00Z",
        episode: { id: 3 },
        feed: { id: 1, title: "B" },
      },
    ];

    const sections = getVisibleFavoriteFeedSections(
      groupFavoritesByFeed(items),
      new Set([1]),
    );

    expect(sections.map((section) => section.feedId)).toEqual([1, 2]);
    expect(sections[0]?.data).toEqual([]);
    expect(sections[0]?.itemCount).toBe(2);
    expect(sections[1]?.data.map((item) => item.episode.id)).toEqual([2]);
    expect(sections[1]?.itemCount).toBe(1);
  });

  it("uses feed thumbnail for downloaded metadata when episode artwork source matches feed", () => {
    const metadata = normalizeDownloadEpisodeMetadata({
      episode: {
        id: 42,
        title: "Downloaded episode",
        image_url: "https://example.com/shared.jpg",
        artwork: {
          thumbnail_url: "  /api/podcast/episode/42/artwork?variant=thumb  ",
          image_url: "https://example.com/shared.jpg",
        },
      } as any,
      feed: {
        image_url: "https://example.com/shared.jpg",
        artwork: {
          thumbnail_url: "  /api/podcast/feed/7/artwork?variant=thumb  ",
          image_url: "https://example.com/shared.jpg",
        },
      } as any,
    });

    expect(metadata.image_url).toBe(
      "/api/podcast/feed/7/artwork?variant=thumb",
    );
  });

  it("prefers structured feed thumbnail artwork for download cover maps", () => {
    const coverMap = buildDownloadCoverImageMap([
      {
        episode: {
          id: 42,
          image_url: "   ",
        },
        feed: {
          image_url: "https://example.com/feed-large.jpg",
          artwork: {
            thumbnail_url: "  /api/podcast/feed/7/artwork?variant=thumb  ",
            image_url: "https://example.com/feed-artwork.jpg",
            version: "v2",
          },
        } as any,
      },
    ]);

    expect(coverMap).toEqual({
      42: "/api/podcast/feed/7/artwork?variant=thumb",
    });
  });

  it("prefers structured thumbnails before direct artwork urls", () => {
    expect(
      resolvePodcastArtworkImageUrl({
        artwork_url: "https://itunes.example.com/direct.jpg",
        artwork: {
          thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb",
        },
      }),
    ).toBe("/api/podcast/feed/7/artwork?variant=thumb");
  });

  it("keeps episode thumbnail when episode artwork source differs from feed", () => {
    expect(
      resolvePodcastEpisodeArtworkImageUrl(
        {
          image_url: "https://cdn.example.com/episode.jpg",
          artwork: {
            thumbnail_url: "/api/podcast/episode/42/artwork?variant=thumb",
            image_url: "https://cdn.example.com/episode.jpg",
          },
        },
        {
          image_url: "https://cdn.example.com/feed.jpg",
          artwork: {
            thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb",
            image_url: "https://cdn.example.com/feed.jpg",
          },
        },
      ),
    ).toBe("/api/podcast/episode/42/artwork?variant=thumb");
  });

  it("builds an ordered unique artwork fallback chain from thumbnail to originals", () => {
    const resolver = (value?: string | null) =>
      value?.startsWith("/") ? `https://api.test${value}` : value?.trim();

    expect(
      resolvePodcastArtworkImageUrls(
        {
          artwork_url: "https://cdn.example.com/feed-original.jpg",
          image_url: "https://cdn.example.com/feed-original.jpg",
          artwork: {
            thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb",
            image_url: "https://cdn.example.com/artwork-original.jpg",
          },
        },
        resolver,
      ),
    ).toEqual([
      "https://api.test/api/podcast/feed/7/artwork?variant=thumb",
      "https://cdn.example.com/artwork-original.jpg",
      "https://cdn.example.com/feed-original.jpg",
    ]);
  });

  it("resolves relative podcast artwork urls through the supplied asset resolver", () => {
    const resolver = (value?: string | null) =>
      value?.startsWith("/") ? `https://api.test${value}` : value?.trim();

    expect(
      resolvePodcastArtworkImageUrl(
        {
          artwork: {
            thumbnail_url: " /api/podcast/feed/7/artwork?variant=thumb ",
          },
        },
        resolver,
      ),
    ).toBe("https://api.test/api/podcast/feed/7/artwork?variant=thumb");

    expect(
      buildDownloadCoverImageMap(
        [
          {
            episode: { id: 42, image_url: " " },
            feed: {
              artwork: {
                thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb",
              },
            } as any,
          },
        ],
        resolver,
      ),
    ).toEqual({
      42: "https://api.test/api/podcast/feed/7/artwork?variant=thumb",
    });
  });

  it("resolves downloaded covers from hydrated feed artwork before falling back to placeholder", () => {
    const coverMap = buildDownloadCoverImageMap([
      {
        episode: {
          id: 42,
          image_url: "   ",
        },
        feed: {
          image_url: "  https://example.com/feed-cover.jpg  ",
        },
      },
    ]);

    expect(coverMap).toEqual({
      42: "https://example.com/feed-cover.jpg",
    });
    expect(
      resolveDownloadedEpisodeCoverImageUrl(
        " ",
        coverMap[42],
        "https://example.com/placeholder.jpg",
      ),
    ).toBe("https://example.com/feed-cover.jpg");
  });

  it("tries hydrated downloaded artwork before stale persisted episode artwork", () => {
    const urls = resolveDownloadedEpisodeCoverImageUrls(
      "https://cdn.example.com/stale-or-blocked.jpg",
      "/api/podcast/feed/7/artwork?variant=thumb",
      "",
      (value?: string | null) =>
        value?.startsWith("/") ? `https://api.test${value}` : value?.trim(),
    );

    expect(urls).toEqual([
      "https://api.test/api/podcast/feed/7/artwork?variant=thumb",
      "https://cdn.example.com/stale-or-blocked.jpg",
    ]);
    expect(
      resolveDownloadedEpisodeCoverImageUrl(
        "https://cdn.example.com/stale-or-blocked.jpg",
        "/api/podcast/feed/7/artwork?variant=thumb",
        "",
        (value?: string | null) =>
          value?.startsWith("/") ? `https://api.test${value}` : value?.trim(),
      ),
    ).toBe("https://api.test/api/podcast/feed/7/artwork?variant=thumb");
  });

  it("matches current podcast episodes by id plus guid or audio url", () => {
    expect(
      isSamePodcastEpisodeIdentity(
        { id: 42, guid: "episode-guid", audio_url: "https://a.test/1.mp3" },
        { id: 42, guid: "episode-guid", audio_url: "https://b.test/1.mp3" },
      ),
    ).toBe(true);

    expect(
      isSamePodcastEpisodeIdentity(
        { id: 42, audio_url: "https://a.test/1.mp3" },
        { id: 42, audio_url: "https://a.test/1.mp3" },
      ),
    ).toBe(true);

    expect(
      isSamePodcastEpisodeIdentity(
        { id: 42, guid: "account-a", audio_url: "https://a.test/1.mp3" },
        { id: 42, guid: "account-b", audio_url: "https://a.test/1.mp3" },
      ),
    ).toBe(false);

    expect(
      isSamePodcastEpisodeIdentity(
        { id: 42, audio_url: "https://a.test/1.mp3" },
        { id: 42, audio_url: "https://b.test/1.mp3" },
      ),
    ).toBe(false);
  });
});

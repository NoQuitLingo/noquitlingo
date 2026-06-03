import { describe, expect, it, vi } from "vitest";
import type { SourceDiscoverItem } from "@lumoralingo/api";

vi.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  Headphones: () => null,
  Play: () => null,
  Radio: () => null,
  Subtitles: () => null,
  Target: () => null,
}));

vi.mock("../../utils/navHelpers", () => ({
  interleave: <T,>(groups: T[][]) => groups.flat(),
  isBuiltinLocalSource: (sourceId: string) => sourceId.startsWith("builtin:"),
  safeTitle: (value?: string, fallback = "Untitled") => value || fallback,
  titleGlyph: (value?: string) => (value || "EN").slice(0, 2).toUpperCase(),
}));

import {
  buildCollectionSources,
  buildContinueItems,
  buildDiscoverMarqueeItems,
  buildSourceSummaryPreviewSources,
  buildSourceModes,
  shouldShowSourceLoadingState,
} from "./navDashboardBuilders";

const emptySourceInput = {
  downloads: [],
  subscriptions: [],
  shelfBySubscription: {},
  podcastFeeds: [],
  comicCatalogItems: [],
  epubCoverByItemId: {},
  epubCatalogMetaByItemId: {},
  epubDetails: {},
  assetUrlResolver: (value?: string | null) => value || undefined,
};

describe("mobile nav visual reading builders", () => {
  it("marks failed local EPUB conversions in Reading Sources", () => {
    const sources = buildCollectionSources({
      ...emptySourceInput,
      epubCatalogMetaByItemId: {
        "local-book-drm": {
          indexStatus: "failed",
          sourceFormat: "azw3",
        },
      },
      subscriptions: [
        {
          subscription_id: 17,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local Reading",
          supports: [],
        },
      ],
      shelfBySubscription: {
        17: [
          {
            item_db_id: 91,
            item_id: "local-book-drm",
            title: "DRM Book",
            item_type: "book",
            mode_capabilities: {},
          },
        ],
      },
    });

    expect(sources.reading[0]).toMatchObject({
      id: "epub:17:local-book-drm",
      subtitle: "Local Reading",
      stat: "Conversion failed",
      isProblem: true,
      problemText: "AZW3 conversion failed. Import a DRM-free EPUB instead.",
    });
  });

  it("omits local reading books with unsupported reading capabilities", () => {
    const sources = buildCollectionSources({
      ...emptySourceInput,
      subscriptions: [
        {
          subscription_id: 17,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local Reading",
          supports: [],
        },
      ],
      shelfBySubscription: {
        17: [
          {
            item_db_id: 91,
            item_id: "local-book-epub",
            title: "Ready EPUB",
            item_type: "book",
            mode_capabilities: { reading: "native", sentence_study: "native" },
          },
          {
            item_db_id: 92,
            item_id: "local-book-pdf",
            title: "PDF Book",
            item_type: "book",
            mode_capabilities: {
              reading: "unsupported",
              sentence_study: "unsupported",
            },
          },
        ],
      },
    });

    expect(sources.reading.map((item) => item.itemId)).toEqual([
      "local-book-epub",
    ]);
  });

  it("prefers structured shelf thumbnails for reading source cards", () => {
    const sources = buildCollectionSources({
      ...emptySourceInput,
      subscriptions: [
        {
          subscription_id: 17,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local Reading",
          supports: [],
        },
      ],
      shelfBySubscription: {
        17: [
          {
            item_db_id: 91,
            item_id: "local-book-thumb",
            title: "Ready EPUB",
            item_type: "book",
            cover_url:
              "/api/content/asset?source_id=local-book:local-book-thumb:0&path=cover",
            cover: {
              thumbnail_url:
                "/api/content/asset?source_id=local-book:local-book-thumb:0&path=cover-thumb&v=v1",
            },
            mode_capabilities: { reading: "native", sentence_study: "native" },
          },
        ],
      },
    });

    expect(sources.reading[0].coverImage).toContain("path=cover-thumb");
    expect(sources.reading[0].coverImage).toContain("v=v1");
  });

  it("prefers structured podcast thumbnail artwork for library source cards", () => {
    const sources = buildCollectionSources({
      ...emptySourceInput,
      podcastFeeds: [
        {
          id: 7,
          title: "Cached Artwork Feed",
          rss_url: "https://example.com/rss.xml",
          image_url: "https://example.com/feed-large.jpg",
          artwork: {
            thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb",
            image_url: "https://example.com/feed-artwork.jpg",
            version: "v2",
          },
        } as any,
      ],
    });

    expect(sources.podcast[0].coverImage).toBe(
      "/api/podcast/feed/7/artwork?variant=thumb",
    );
  });

  it("builds Visual Reading source cards from comic catalog items", () => {
    const sources = buildCollectionSources({
      ...emptySourceInput,
      comicCatalogItems: [
        {
          id: "comic-id",
          filename: "bobby_make_believe.zip",
          title: "bobby_make_believe",
          format: "zip",
          page_count: 4,
          thumbnail_url: "/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
          metadata: {},
        },
      ],
    });

    expect(sources["visual-reading"]).toEqual([
      expect.objectContaining({
        id: "comic:comic-id",
        sourceType: "comic",
        itemId: "comic-id",
        collectionId: "visual-reading",
        title: "bobby_make_believe",
        subtitle: "ZIP comic",
        summary: "Image-based stories and comics with saved page progress.",
        stat: "4 pages",
        coverImage: "/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
      }),
    ]);
  });

  it("keeps invalid comic archives visible as problem cards", () => {
    const sources = buildCollectionSources({
      ...emptySourceInput,
      comicCatalogItems: [
        {
          id: "bad-id",
          filename: "bad.cbz",
          title: "bad",
          format: "cbz",
          page_count: 0,
          metadata: { error: "not a zip" },
        },
      ],
    });

    expect(sources["visual-reading"][0]).toMatchObject({
      id: "comic:bad-id",
      stat: "Unreadable archive",
      isProblem: true,
      problemText: "not a zip",
    });
  });

  it("maps comic continue records to Visual Reading cards", () => {
    const items = buildContinueItems({
      assetUrlResolver: (value?: string | null) => value || undefined,
      continueRecords: [
        {
          id: "comic:comic-id",
          source_type: "comic",
          content_id: "comic-id",
          source_id: "comic:comic-id:0",
          mode: "visual_reading",
          title: "bobby_make_believe",
          subtitle: "Resume Visual Reading - Page 2/4",
          cover_image_url: "/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
          progress_percent: 50,
          native_progress_label: "Page 2/4",
          path: "/comic/comic-id",
          source_collection_id: "visual-reading",
          source_card_id: "comic:comic-id",
        },
      ],
    });

    expect(items[0]).toMatchObject({
      type: "Visual Reading",
      modeBadge: "Comic",
      subtitle: "Page 2/4",
      progress: 50,
      path: "/comic/comic-id",
      sourceCollectionId: "visual-reading",
      sourceId: "comic:comic-id",
    });
  });

  it("maps podcast playlist continue records to queue card signals", () => {
    const items = buildContinueItems({
      assetUrlResolver: (value?: string | null) => value || undefined,
      continueRecords: [
        {
          id: "podcast:42",
          source_type: "podcast",
          content_id: "42",
          source_id: "podcast:7",
          mode: "podcast_normal",
          title: "Current Episode",
          subtitle: "Resume in Podcast",
          cover_image_url: null,
          progress_percent: 20,
          updated_at: "2026-05-05T09:30:00+00:00",
          path: "/podcast/feed/7?resume_episode=42&source_type=playlist&source_id=pl_deep&source_name=Deep%20Listening",
          source_collection_id: "podcast",
          source_card_id: "podcast:7",
          playback_mode: "playlist",
          playlist_id: "pl_deep",
          playlist_name: "Deep Listening",
          next_episode_id: 43,
          next_episode_title: "Next Episode",
        },
      ],
    });

    expect(items[0]).toMatchObject({
      modeBadge: "PLAYLIST",
      subtitle: "Next: Next Episode",
      path: "/podcast/feed/7?resume_episode=42&source_type=playlist&source_id=pl_deep&source_name=Deep%20Listening",
    });
  });

  it("maps podcast single continue records to single card signals", () => {
    const items = buildContinueItems({
      assetUrlResolver: (value?: string | null) => value || undefined,
      continueRecords: [
        {
          id: "podcast:42",
          source_type: "podcast",
          content_id: "42",
          source_id: "podcast:7",
          mode: "podcast_normal",
          title: "Current Episode",
          subtitle: "Resume in Podcast",
          cover_image_url: null,
          progress_percent: 20,
          updated_at: "2026-05-05T09:30:00+00:00",
          path: "/podcast/feed/7?resume_episode=42",
          source_collection_id: "podcast",
          source_card_id: "podcast:7",
          playback_mode: "single",
        },
      ],
    });

    expect(items[0]).toMatchObject({
      modeBadge: "SINGLE",
      subtitle: "Resume in Podcast",
      path: "/podcast/feed/7?resume_episode=42",
    });
  });

  it("prefers summary thumbnail URLs for source preview cards", () => {
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: (value?: string | null) => value || undefined,
      summary: {
        schema_version: "1.0",
        collections: {
          reading: {
            count: 1,
            previews: [
              {
                id: "epub:17:local-book-thumb",
                source_type: "epub",
                item_id: "local-book-thumb",
                title: "Ready EPUB",
                cover_url:
                  "/api/content/asset?source_id=local-book:local-book-thumb:0&path=cover",
                thumbnail_url:
                  "/api/content/asset?source_id=local-book:local-book-thumb:0&path=cover-thumb&v=v1",
              },
            ],
          },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      },
    });

    expect(sources.reading[0].coverImage).toContain("path=cover-thumb");
    expect(sources.reading[0].coverImage).toContain("v=v1");
  });

  it("prefers discover marquee thumbnails over original cover urls", () => {
    const items = buildDiscoverMarqueeItems({
      assetUrlResolver: (value?: string | null) =>
        value ? `resolved:${value}` : undefined,
      discoverRail: {
        readingSources: [
          {
            source_id: "reading:remote",
            source_type: "reading",
            title: "Remote Reading",
            summary: "Remote source",
            cover_url: "/covers/original.jpg",
            thumbnail_url: "/covers/thumb.jpg",
            supports: ["reading"],
          } as SourceDiscoverItem & { thumbnail_url: string },
        ],
        audiobookSources: [],
        podcastSources: [],
        errorMessage: null,
      },
      subscribedDiscoverSourceIds: new Set(),
      subscribedNow: {},
    });

    expect(items[0].coverImage).toBe("resolved:/covers/thumb.jpg");
  });

  it("opens readable comics through the native visual reader mode", () => {
    const modes = buildSourceModes({
      activeSource: {
        id: "comic:comic-id",
        sourceType: "comic",
        itemId: "comic-id",
        collectionId: "visual-reading",
        title: "Comic",
        subtitle: "ZIP comic",
        summary: "Image pages",
        stat: "4 pages",
        coverGlyph: "CO",
        toneIndex: 0,
      },
      epubDetails: {},
    });

    expect(modes).toEqual([
      expect.objectContaining({
        id: "visual-reader",
        title: "Visual Reader",
        path: "/comic/comic-id",
      }),
    ]);
  });

  it("does not offer study modes for failed EPUB source cards", () => {
    const modes = buildSourceModes({
      activeSource: {
        id: "epub:17:local-book-drm",
        sourceType: "epub",
        itemId: "local-book-drm",
        collectionId: "reading",
        title: "DRM Book",
        subtitle: "AZW3 conversion failed",
        summary: "Import a DRM-free EPUB instead.",
        stat: "Conversion failed",
        coverGlyph: "DR",
        toneIndex: 0,
        isProblem: true,
      },
      epubDetails: {},
    });

    expect(modes).toEqual([]);
  });
});

describe("mobile source summary preview builders", () => {
  it("builds source cards from lightweight summary previews", () => {
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: (value?: string | null) =>
        value ? `resolved:${value}` : undefined,
      summary: {
        schema_version: "v1",
        collections: {
          reading: { count: 0, previews: [] },
          podcast: {
            count: 1,
            previews: [
              {
                id: "podcast:feed:42",
                source_type: "podcast",
                item_id: "42",
                title: "Daily English",
                subtitle: "Podcast channel",
                summary: "Short daily episodes",
                stat: "18 episodes",
                cover_url: "/covers/daily.jpg",
              },
            ],
          },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      },
    });

    expect(sources.podcast).toEqual([
      expect.objectContaining({
        id: "podcast:feed:42",
        sourceType: "podcast",
        itemId: "42",
        collectionId: "podcast",
        title: "Daily English",
        subtitle: "Podcast channel",
        summary: "Short daily episodes",
        stat: "18 episodes",
        coverImage: "resolved:/covers/daily.jpg",
        toneIndex: 0,
      }),
    ]);
    expect(sources.reading).toEqual([]);
  });

  it("prefers podcast summary thumbnails over original cover urls", () => {
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: (value?: string | null) =>
        value ? `resolved:${value}` : undefined,
      summary: {
        schema_version: "v1",
        collections: {
          reading: { count: 0, previews: [] },
          podcast: {
            count: 1,
            previews: [
              {
                id: "podcast:feed:42",
                source_type: "podcast",
                item_id: "42",
                title: "Daily English",
                cover_url: "https://example.com/original.jpg",
                thumbnail_url: "/api/podcast/feed/42/artwork?variant=thumb",
              },
            ],
          },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      },
    });

    expect(sources.podcast[0].coverImage).toBe(
      "resolved:/api/podcast/feed/42/artwork?variant=thumb",
    );
  });

  it("preserves failed conversion state from summary previews", () => {
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: (value?: string | null) => value || undefined,
      summary: {
        schema_version: "v1",
        collections: {
          reading: {
            count: 1,
            previews: [
              {
                id: "epub:21:local-book-drm",
                source_type: "epub",
                item_id: "local-book-drm",
                title: "DRM Book",
                subtitle: "Local EPUB Library",
                summary: "AZW3 conversion failed. Import a DRM-free EPUB instead.",
                stat: "Conversion failed",
                is_problem: true,
                problem_label: "Conversion failed",
                problem_detail:
                  "AZW3 conversion failed. Import a DRM-free EPUB instead.",
              },
            ],
          },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      },
    });

    expect(sources.reading[0]).toMatchObject({
      id: "epub:21:local-book-drm",
      stat: "Conversion failed",
      isProblem: true,
      problemTitle: "Conversion failed",
      problemText: "AZW3 conversion failed. Import a DRM-free EPUB instead.",
    });
  });
});

describe("mobile source loading state", () => {
  it("keeps source view in loading state until full source data can resolve the active source", () => {
    expect(
      shouldShowSourceLoadingState({
        activeSource: null,
        hasFullSourceData: false,
        isSourceDataLoading: true,
        view: "source",
      }),
    ).toBe(true);
  });

  it("does not show source loading once the active source is available or full data has settled", () => {
    const activeSource = {
      id: "epub:1:book-a",
      sourceType: "epub" as const,
      itemId: "book-a",
      collectionId: "reading" as const,
      title: "Book A",
      subtitle: "Local Library",
      summary: "Ready",
      stat: "Ready",
      coverGlyph: "BA",
      toneIndex: 0,
    };

    expect(
      shouldShowSourceLoadingState({
        activeSource,
        hasFullSourceData: false,
        isSourceDataLoading: true,
        view: "source",
      }),
    ).toBe(false);
    expect(
      shouldShowSourceLoadingState({
        activeSource: null,
        hasFullSourceData: true,
        isSourceDataLoading: false,
        view: "source",
      }),
    ).toBe(false);
  });
});

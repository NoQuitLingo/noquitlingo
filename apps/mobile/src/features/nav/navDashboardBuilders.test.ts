import type { I18nRuntime, LocaleFormatter } from "@lumoralingo/i18n";
import { createTestI18nRuntime } from "@lumoralingo/i18n/testing";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  FileText: () => null,
  Headphones: () => null,
  Play: () => null,
  Radio: () => null,
  Subtitles: () => null,
  Target: () => null,
}));

vi.mock("../../utils/navHelpers", () => ({
  isBuiltinLocalSource: (sourceId: string) => sourceId.startsWith("builtin:"),
  safeTitle: (value?: string, fallback = "Untitled") => value || fallback,
  titleGlyph: (value?: string) => (value || "EN").slice(0, 2).toUpperCase(),
}));

import {
  buildCollectionSources as buildCollectionSourcesBase,
  buildContinueItems as buildContinueItemsBase,
  buildMobileCollectionCounts,
  buildReadingSourceCards as buildReadingSourceCardsBase,
  buildSourceSummaryPreviewSources as buildSourceSummaryPreviewSourcesBase,
  buildSourceModes as buildSourceModesBase,
  shouldRefreshContinueForProgressSource,
  shouldShowSourceLoadingState,
} from "./navDashboardBuilders";

let runtime: I18nRuntime;
const t: I18nRuntime["t"] = (id, values) => runtime.t(id, values);
const formatNumber: LocaleFormatter["formatNumber"] = (value, options) =>
  runtime.formatter.formatNumber(value, options);

beforeAll(async () => {
  runtime = await createTestI18nRuntime("en-US");
});

const buildCollectionSources = (
  input: Omit<
    Parameters<typeof buildCollectionSourcesBase>[0],
    "formatNumber" | "t"
  >,
) => buildCollectionSourcesBase({ ...input, formatNumber, t });
const buildContinueItems = (
  input: Omit<
    Parameters<typeof buildContinueItemsBase>[0],
    "formatNumber" | "t"
  >,
) => buildContinueItemsBase({ ...input, formatNumber, t });
const buildReadingSourceCards = (
  input: Omit<
    Parameters<typeof buildReadingSourceCardsBase>[0],
    "formatNumber" | "t"
  >,
) => buildReadingSourceCardsBase({ ...input, formatNumber, t });
const buildSourceSummaryPreviewSources = (
  input: Omit<
    Parameters<typeof buildSourceSummaryPreviewSourcesBase>[0],
    "formatNumber" | "t"
  >,
) => buildSourceSummaryPreviewSourcesBase({ ...input, formatNumber, t });
const buildSourceModes = (
  input: Omit<Parameters<typeof buildSourceModesBase>[0], "t">,
) => buildSourceModesBase({ ...input, t });

const emptySourceInput = {
  podcastFeeds: [],
  assetUrlResolver: (value?: string | null) => value || undefined,
};

describe("mobile nav visual reading builders", () => {
  it("marks failed local EPUB conversions from source summary previews", () => {
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: (value?: string | null) => value || undefined,
      summary: {
        collections: {
          reading: {
            count: 1,
            previews: [
              {
                id: "epub:local-book-drm",
                source_type: "epub",
                item_id: "local-book-drm",
                title: "DRM Book",
                subtitle: "Local Reading",
                stat: "Conversion failed",
                is_problem: true,
                problem_detail:
                  "AZW3 conversion failed. Import a DRM-free EPUB instead.",
              },
            ],
          },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      } as any,
    });

    expect(sources.reading[0]).toMatchObject({
      id: "epub:local-book-drm",
      subtitle: "Local Reading",
      stat: "DRM blocked",
      isProblem: true,
      problemText:
        "This file is protected by DRM. Add a DRM-free copy to continue.",
    });
  });

  it("prefers source summary thumbnail URLs for reading source cards", () => {
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: (value?: string | null) => value || undefined,
      summary: {
        collections: {
          reading: {
            count: 1,
            previews: [
              {
                id: "epub:local-book-thumb",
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
      } as any,
    });

    expect(sources.reading[0].coverImage).toContain("path=cover-thumb");
    expect(sources.reading[0].coverImage).toContain("v=v1");
  });

  it("keeps PDF source summary previews in Reading Sources", () => {
    const summary = {
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "pdf:design-patterns:0",
              source_type: "pdf",
              item_id: "design-patterns",
              title: "Design Patterns",
              subtitle: "Local PDF Library",
              stat: "395 pages",
              thumbnail_url:
                "/api/content/asset?source_id=pdf:design-patterns:0&path=pages/0",
            },
          ],
        },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    } as any;
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: (value?: string | null) => value || undefined,
      summary,
    });

    expect(sources.reading[0]).toMatchObject({
      id: "pdf:design-patterns:0",
      sourceType: "pdf",
      itemId: "design-patterns",
      collectionId: "reading",
      title: "Design Patterns",
      subtitle: "Local PDF Library",
      stat: "395 pages",
    });
    expect(sources["visual-reading"]).toEqual([]);
    expect(buildMobileCollectionCounts(summary)).toMatchObject({
      reading: 1,
      "visual-reading": 0,
    });
  });

  it("maps paged local EPUB and PDF items into Reading source cards", () => {
    const sources = buildReadingSourceCards({
      assetUrlResolver: (value?: string | null) => value || undefined,
      items: [
        {
          item_db_id: 1,
          item_id: "local-epub",
          title: "Local EPUB",
          item_type: "book",
          mode_capabilities: { reading: "native" },
          source_format: "epub",
          cover: { thumbnail_url: "/epub-thumb.jpg" },
        },
        {
          item_db_id: 2,
          item_id: "local-pdf",
          title: "Local PDF",
          item_type: "book",
          mode_capabilities: { reading: "native" },
          source_format: "pdf",
          cover: { thumbnail_url: "/pdf-thumb.jpg" },
        },
      ],
    });

    expect(sources).toEqual([
      expect.objectContaining({
        id: "epub:local-epub",
        sourceType: "epub",
        collectionId: "reading",
        coverImage: "/epub-thumb.jpg",
      }),
      expect.objectContaining({
        id: "pdf:local-pdf:0",
        sourceType: "pdf",
        collectionId: "reading",
        coverImage: "/pdf-thumb.jpg",
      }),
    ]);
  });

  it("preserves reading index states on paged source cards", () => {
    const sources = buildReadingSourceCards({
      assetUrlResolver: (value?: string | null) => value || undefined,
      items: [
        {
          item_db_id: 3,
          item_id: "queued-book",
          title: "Queued Book",
          item_type: "book",
          mode_capabilities: { reading: "native" },
          source_format: "epub",
          index_status: "queued",
        },
        {
          item_db_id: 4,
          item_id: "large-book",
          title: "Large Book",
          item_type: "book",
          mode_capabilities: { reading: "native" },
          source_format: "epub",
          index_status: "too_many_units",
        },
        {
          item_db_id: 5,
          item_id: "failed-book",
          title: "Failed Book",
          item_type: "book",
          mode_capabilities: { reading: "native" },
          source_format: "epub",
          index_status: "failed",
          index_error: "DRM blocked",
        },
      ],
    });

    expect(sources).toEqual([
      expect.objectContaining({ stat: "Queued" }),
      expect.objectContaining({ stat: "Too large" }),
      expect.objectContaining({
        stat: "DRM blocked",
        isProblem: true,
        problemTitle: "DRM blocked",
      }),
    ]);
    expect(sources[0]).not.toHaveProperty("isProblem");
    expect(sources[1]).not.toHaveProperty("isProblem");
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

  it("builds Visual Reading source cards from source summary previews", () => {
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: (value?: string | null) => value || undefined,
      summary: {
        schema_version: "1.0",
        collections: {
          reading: { count: 0, previews: [] },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": {
            count: 1,
            previews: [
              {
                id: "comic:comic-id",
                source_type: "comic",
                item_id: "comic-id",
                title: "bobby_make_believe",
                subtitle: "ZIP",
                summary:
                  "Image-based stories and comics with saved page progress.",
                stat: "4 pages",
                thumbnail_url:
                  "/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
              },
            ],
          },
        },
      },
    });

    expect(sources["visual-reading"]).toEqual([
      expect.objectContaining({
        id: "comic:comic-id",
        sourceType: "comic",
        itemId: "comic-id",
        collectionId: "visual-reading",
        title: "bobby_make_believe",
        subtitle: "ZIP",
        summary: "Image-based stories and comics with saved page progress.",
        stat: "4 pages",
        coverImage:
          "/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
      }),
    ]);
  });

  it("keeps invalid comic summary previews visible as problem cards", () => {
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: (value?: string | null) => value || undefined,
      summary: {
        schema_version: "1.0",
        collections: {
          reading: { count: 0, previews: [] },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": {
            count: 1,
            previews: [
              {
                id: "comic:bad-id",
                source_type: "comic",
                item_id: "bad-id",
                title: "bad",
                subtitle: "CBZ",
                stat: "Unreadable archive",
                is_problem: true,
                problem_label: "Unreadable archive",
                problem_detail: "not a zip",
              },
            ],
          },
        },
      },
    });

    expect(sources["visual-reading"][0]).toMatchObject({
      id: "comic:bad-id",
      stat: "Unreadable archive",
      isProblem: true,
      problemText:
        "LumoraLingo found this comic, but it does not contain readable image pages.",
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
          cover_image_url:
            "/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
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

  it("keeps a completed-to-next EPUB handoff atomic and actionable", () => {
    const items = buildContinueItems({
      assetUrlResolver: (value?: string | null) => value || undefined,
      continueRecords: [
        {
          id: "epub:book:chapter-2:next",
          source_type: "epub",
          content_id: "book",
          source_id: "epub:book:1",
          source_card_id: "epub:book",
          mode: "reading",
          title: "A Test Book",
          subtitle: "Next in Reading - Chapter 2",
          progress_percent: 0,
          updated_at: "2026-08-15T12:00:00Z",
          path: "/reading?source_id=epub%3Abook%3A1",
          source_collection_id: "reading",
          next_chapter_handoff: {
            kind: "completed_to_next",
            completed_source_id: "epub:book:0",
            completed_unit_index: 0,
            completed_chapter_title: "Arrival",
            completed_subtitle: "Completed - Chapter 1: Arrival",
          },
        },
      ],
    });

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      path: "/reading?source_id=epub%3Abook%3A1",
      subtitle: "Next in Reading - Chapter 2",
      progress: 0,
      chapterBadge: "Ch 2",
      stackCount: 2,
      stackTransition: "completed_to_next",
      stackedItems: [
        expect.objectContaining({
          subtitle: "Completed - Chapter 1: Arrival",
          chapterBadge: "Ch 1",
          progress: 100,
        }),
        expect.objectContaining({
          subtitle: "Next in Reading - Chapter 2",
          chapterBadge: "Ch 2",
          progress: 0,
        }),
      ],
    });
  });

  it("groups unfinished EPUB chapters into one newest-first continue slot", () => {
    const items = buildContinueItems({
      assetUrlResolver: (value?: string | null) => value || undefined,
      continueRecords: [
        {
          id: "epub:book-one@u5:1:reading",
          source_type: "epub",
          content_id: "book-one",
          source_id: "epub:book-one@u5:1",
          mode: "reading",
          title: "A Test Book",
          subtitle: "Continue in Reading - Chapter 2",
          updated_at: "2026-07-28T09:00:00Z",
          path: "/reading?source_id=chapter-2",
          source_card_id: "epub:book-one",
        },
        {
          id: "podcast:42",
          source_type: "podcast",
          content_id: "42",
          mode: "podcast_normal",
          title: "Latest Podcast",
          updated_at: "2026-07-28T12:00:00Z",
          path: "/podcast/feed/7?resume_episode=42",
          source_card_id: "podcast:7",
        },
        {
          id: "epub:book-one@u5:3:reading",
          source_type: "epub",
          content_id: "book-one",
          source_id: "epub:book-one@u5:3",
          mode: "reading",
          title: "A Test Book",
          subtitle: "Continue in Reading - Chapter 4",
          updated_at: "2026-07-28T11:00:00Z",
          path: "/reading?source_id=chapter-4",
          source_card_id: "epub:book-one",
        },
      ],
    });

    expect(items).toHaveLength(2);
    expect(items[0].id).toBe("podcast:42");
    expect(items[1]).toMatchObject({
      id: "epub:book-one@u5:3:reading",
      chapterBadge: "Ch 4",
      stackCount: 2,
      stackedItems: [
        expect.objectContaining({ chapterBadge: "Ch 4" }),
        expect.objectContaining({ chapterBadge: "Ch 2" }),
      ],
    });
  });

  it("refreshes Continue Learning for PDF progress events", () => {
    expect(shouldRefreshContinueForProgressSource("epub")).toBe(true);
    expect(shouldRefreshContinueForProgressSource("podcast")).toBe(true);
    expect(shouldRefreshContinueForProgressSource("comic")).toBe(true);
    expect(shouldRefreshContinueForProgressSource("pdf")).toBe(true);
    expect(shouldRefreshContinueForProgressSource("audiobook")).toBe(false);
  });

  it("maps PDF continue records back to Reading Sources", () => {
    const items = buildContinueItems({
      assetUrlResolver: (value?: string | null) => value || undefined,
      continueRecords: [
        {
          id: "pdf:design-patterns",
          source_type: "pdf",
          content_id: "design-patterns",
          source_id: "pdf:design-patterns:0",
          mode: "visual_reading",
          title: "Design Patterns",
          subtitle: "Resume PDF - Page 10/395",
          cover_image_url:
            "/api/content/asset?source_id=pdf:design-patterns:0&path=pages/0",
          progress_percent: 3,
          native_progress_label: "Page 10/395",
          path: "/pdf/design-patterns",
          source_collection_id: "reading",
          source_card_id: "pdf:design-patterns:0",
        },
      ],
    });

    expect(items[0]).toMatchObject({
      type: "PDF",
      subtitle: "Page 10/395",
      path: "/pdf/design-patterns",
      sourceCollectionId: "reading",
      sourceId: "pdf:design-patterns:0",
    });
    expect(items[0].modeBadge).toBeUndefined();
  });

  it("opens a readable PDF through the native PDF reader mode", () => {
    const modes = buildSourceModes({
      activeSource: {
        id: "pdf:design-patterns:0",
        sourceType: "pdf",
        itemId: "design-patterns",
        collectionId: "reading",
        title: "Design Patterns",
        subtitle: "PDF document",
        summary: "Fixed-layout PDF",
        stat: "395 pages",
        coverGlyph: "DE",
        toneIndex: 0,
      },
      epubDetails: {},
    });

    expect(modes).toEqual([
      expect.objectContaining({
        id: "pdf-reader",
        title: "PDF Reader",
        path: "/pdf/design-patterns",
      }),
    ]);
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

  it("resumes an unfinished reading chapter when no sentence-study session exists", () => {
    const modes = buildSourceModes({
      activeSource: {
        id: "epub:economics-101",
        sourceType: "epub",
        itemId: "economics-101",
        collectionId: "reading",
        title: "Economics 101",
        subtitle: "Local EPUB Library",
        summary: "A local EPUB",
        stat: "9 chapters active",
        coverGlyph: "EC",
        toneIndex: 0,
      },
      epubDetails: {
        "economics-101": {
          loading: false,
          resumeSourceId: "epub:economics-101:5",
          resumeStudySourceId: null,
          hasSentenceStudyUnits: true,
          chapterCount: 67,
          studiedCount: 9,
        },
      },
    });

    expect(modes).toContainEqual(
      expect.objectContaining({
        id: "resume-last",
        path: "/reading?source_id=epub%3Aeconomics-101%3A5",
      }),
    );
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

  it("replaces a stale EPUB catalog stat with loaded chapter activity", () => {
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: (value?: string | null) => value || undefined,
      epubDetails: {
        "economics-101": {
          loading: false,
          resumeSourceId: "epub:economics-101:5",
          resumeStudySourceId: null,
          hasSentenceStudyUnits: true,
          chapterCount: 67,
          studiedCount: 9,
        },
      },
      summary: {
        schema_version: "v1",
        collections: {
          reading: {
            count: 1,
            previews: [
              {
                id: "epub:local-book-economics",
                source_type: "epub",
                item_id: "economics-101",
                title: "Economics 101",
                subtitle: "Local EPUB Library",
                stat: "Ready",
              },
            ],
          },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      },
    });

    expect(sources.reading[0].stat).toBe("9/67 active");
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
                summary:
                  "AZW3 conversion failed. Import a DRM-free EPUB instead.",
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
      stat: "DRM blocked",
      isProblem: true,
      problemTitle: "DRM blocked",
      problemText:
        "This file is protected by DRM. Add a DRM-free copy to continue.",
    });
  });

  it("keeps a learning-migration EPUB visible without openable study modes", () => {
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: (value?: string | null) => value || undefined,
      summary: {
        schema_version: "v1",
        collections: {
          reading: {
            count: 1,
            previews: [
              {
                id: "epub:local-book-learning-migration",
                source_type: "epub",
                item_id: "local-book-learning-migration",
                title: "Saved Book",
                subtitle: "Local EPUB Library",
                stat: "Learning migration",
                is_problem: true,
                problem_label: "Learning migration",
                problem_detail:
                  "Saved reading and review positions are being migrated. Your learning data is preserved.",
              },
            ],
          },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      },
    });
    const source = sources.reading[0];

    expect(source).toMatchObject({
      stat: "Learning migration",
      isProblem: true,
      problemTitle: "Learning migration",
      problemText:
        "Saved reading and review positions are being migrated. Try again after indexing finishes.",
    });
    expect(buildSourceModes({ activeSource: source, epubDetails: {} })).toEqual(
      [],
    );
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

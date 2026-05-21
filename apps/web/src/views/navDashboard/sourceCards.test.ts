import { describe, expect, it } from "vitest";

import {
  buildCollectionSources,
  buildEpubCoverMap,
  buildSourceSummaryPreviewSources,
} from "./sourceCards";

describe("buildEpubCoverMap", () => {
  it("does not keep inline data images as catalog cover fallbacks", () => {
    expect(
      buildEpubCoverMap([
        {
          id: "book-a",
          filename: "book-a.epub",
          title: "Book A",
          thumbnail_url: "data:image/jpeg;base64,abc",
        },
      ] as any),
    ).toEqual({});
  });
});

describe("buildCollectionSources", () => {
  it("adds readable comics to the Visual Reading collection", () => {
    const sources = buildCollectionSources({
      downloads: [],
      epubCoverByItemId: {},
      epubDetails: {},
      podcastFeeds: [],
      shelfBySubscription: {},
      subscriptions: [],
      comicCatalog: [
        {
          id: "comic-id",
          filename: "sample.cbz",
          title: "Sample Comic",
          format: "cbz",
          page_count: 184,
          thumbnail_url: "/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
          metadata: {},
        },
      ],
    });

    expect(sources["visual-reading"]).toMatchObject([
      {
        id: "comic:comic-id",
        sourceType: "comic",
        itemId: "comic-id",
        collectionId: "visual-reading",
        title: "Sample Comic",
        subtitle: "CBZ comic",
        stat: "184 pages",
        isProblem: false,
      },
    ]);
  });

  it("keeps invalid comic archives as problem cards without reader action", () => {
    const sources = buildCollectionSources({
      downloads: [],
      epubCoverByItemId: {},
      epubDetails: {},
      podcastFeeds: [],
      shelfBySubscription: {},
      subscriptions: [],
      comicCatalog: [
        {
          id: "bad-id",
          filename: "bad.cbz",
          title: "bad",
          format: "cbz",
          page_count: 0,
          thumbnail_url: null,
          metadata: { error: "Comic archive is not a valid ZIP/CBZ file" },
        },
      ],
    });

    expect(sources["visual-reading"]).toMatchObject([
      {
        id: "comic:bad-id",
        sourceType: "comic",
        itemId: "bad-id",
        collectionId: "visual-reading",
        title: "bad",
        subtitle: "Unreadable archive",
        stat: "Needs attention",
        isProblem: true,
        problemDetail: "Comic archive is not a valid ZIP/CBZ file",
      },
    ]);
  });

  it("omits reading shelf items when Reading and Sentence Study are unsupported", () => {
    const sources = buildCollectionSources({
      downloads: [],
      epubCoverByItemId: {},
      epubDetails: {},
      podcastFeeds: [],
      shelfBySubscription: {
        1: [
          {
            item_db_id: 101,
            item_id: "local-book-pdf",
            title: "Local PDF",
            mode_capabilities: {
              reading: "unsupported",
              sentence_study: "unsupported",
            },
          },
          {
            item_db_id: 102,
            item_id: "local-book-epub",
            title: "Local EPUB",
            mode_capabilities: {
              reading: "native",
              sentence_study: "derivable",
            },
          },
        ],
      },
      subscriptions: [
        {
          subscription_id: 1,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
        },
      ],
      comicCatalog: [],
    });

    expect(sources.reading.map((source) => source.itemId)).toEqual([
      "local-book-epub",
    ]);
  });

  it("marks failed local EPUB conversions as problem cards", () => {
    const sources = buildCollectionSources({
      downloads: [],
      epubCoverByItemId: {},
      epubCatalogMetaByItemId: {
        "local-book-drm": {
          indexStatus: "failed",
          sourceFormat: "azw3",
        },
      },
      epubDetails: {},
      podcastFeeds: [],
      shelfBySubscription: {
        1: [
          {
            item_db_id: 101,
            item_id: "local-book-drm",
            title: "DRM Book",
            mode_capabilities: {
              reading: "derivable",
              sentence_study: "derivable",
            },
          },
        ],
      },
      subscriptions: [
        {
          subscription_id: 1,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
        },
      ],
      comicCatalog: [],
    });

    expect(sources.reading[0]).toMatchObject({
      itemId: "local-book-drm",
      stat: "Conversion failed",
      isProblem: true,
      problemLabel: "Conversion failed",
      problemDetail: "AZW3 conversion failed. Import a DRM-free EPUB instead.",
    });
  });

  it("uses item cover_url before older catalog cover fallbacks when thumbnails are missing", () => {
    const sources = buildCollectionSources({
      downloads: [],
      epubCoverByItemId: {
        "local-book": "/api/content/asset?source_id=local-book:local-book:0&path=old-cache",
      },
      epubCatalogMetaByItemId: {
        "local-book": {
          coverImage:
            "/api/content/asset?source_id=local-book:local-book:0&path=catalog-cache",
        },
      },
      epubDetails: {},
      podcastFeeds: [],
      shelfBySubscription: {
        1: [
          {
            item_db_id: 101,
            item_id: "local-book",
            title: "Local Book",
            cover_url:
              "/api/content/asset?source_id=local-book:local-book:0&path=cover",
            cover: { thumbnail_url: "   " },
            thumbnail_url: "",
            mode_capabilities: {
              reading: "native",
              sentence_study: "derivable",
            },
          },
        ],
      },
      subscriptions: [
        {
          subscription_id: 1,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
        },
      ],
      comicCatalog: [],
    });

    expect(sources.reading[0].coverImage).toContain("path=cover");
    expect(sources.reading[0].coverImage).not.toContain("catalog-cache");
    expect(sources.reading[0].coverImage).not.toContain("old-cache");
  });
});

describe("buildSourceSummaryPreviewSources", () => {
  it("builds source cards from lightweight summary previews", () => {
    const sources = buildSourceSummaryPreviewSources({
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "epub:1:book-a",
              source_type: "epub",
              item_id: "book-a",
              title: "Book A",
              subtitle: "Local Library",
              summary: "A readable book",
              stat: "3 chapters",
              cover_url: "https://example.com/book-a.jpg",
            },
          ],
        },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });

    expect(sources.reading).toEqual([
      expect.objectContaining({
        id: "epub:1:book-a",
        sourceType: "epub",
        itemId: "book-a",
        collectionId: "reading",
        title: "Book A",
        subtitle: "Local Library",
        summary: "A readable book",
        stat: "3 chapters",
        coverImage: "https://example.com/book-a.jpg",
      }),
    ]);
    expect(sources.podcast).toEqual([]);
  });

  it("prefers summary thumbnail URLs over original cover URLs", () => {
    const sources = buildSourceSummaryPreviewSources({
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "epub:1:book-a",
              source_type: "epub",
              item_id: "book-a",
              title: "Book A",
              subtitle: "Local Library",
              cover_url: "/api/content/asset?source_id=local-book:book-a:0&path=cover",
              thumbnail_url:
                "/api/content/asset?source_id=local-book:book-a:0&path=cover-thumb&v=v1",
            },
          ],
        },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });

    expect(sources.reading[0].coverImage).toContain("path=cover-thumb");
    expect(sources.reading[0].coverImage).toContain("v=v1");
  });

  it("falls back from blank summary thumbnails to original cover URLs", () => {
    const sources = buildSourceSummaryPreviewSources({
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "epub:1:book-a",
              source_type: "epub",
              item_id: "book-a",
              title: "Book A",
              subtitle: "Local Library",
              cover_url: "/api/content/asset?source_id=local-book:book-a:0&path=cover",
              thumbnail_url: "   ",
            },
          ],
        },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });

    expect(sources.reading[0].coverImage).toContain("path=cover");
  });

  it("preserves failed conversion problem state from summary previews", () => {
    const sources = buildSourceSummaryPreviewSources({
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "epub:1:local-book-drm",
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
    });

    expect(sources.reading[0]).toMatchObject({
      itemId: "local-book-drm",
      stat: "Conversion failed",
      isProblem: true,
      problemLabel: "Conversion failed",
      problemDetail: "AZW3 conversion failed. Import a DRM-free EPUB instead.",
    });
  });
});

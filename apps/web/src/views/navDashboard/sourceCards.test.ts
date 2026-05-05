import { describe, expect, it } from "vitest";

import { buildCollectionSources } from "./sourceCards";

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
});

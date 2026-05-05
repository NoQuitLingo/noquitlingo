import { describe, expect, it, vi } from "vitest";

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
  buildSourceModes,
} from "./navDashboardBuilders";

const emptySourceInput = {
  downloads: [],
  subscriptions: [],
  shelfBySubscription: {},
  podcastFeeds: [],
  epubCoverByItemId: {},
  epubDetails: {},
  assetUrlResolver: (value?: string | null) => value || undefined,
};

describe("mobile nav visual reading builders", () => {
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
});

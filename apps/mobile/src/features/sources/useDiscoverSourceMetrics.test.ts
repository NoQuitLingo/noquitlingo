import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  SourceDiscoverItem,
  SourceSubscriptionItem,
} from "@lumoralingo/api";

import { loadDiscoverSourceMetrics } from "./useDiscoverSourceMetrics";

const { getShelf, getDiscoverSourceDetail } = vi.hoisted(() => ({
  getShelf: vi.fn(),
  getDiscoverSourceDetail: vi.fn(),
}));

vi.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => {
    const trimmed = (value || "").trim();
    if (!trimmed) {
      return undefined;
    }
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      return trimmed;
    }
    if (trimmed.startsWith("/")) {
      return `http://127.0.0.1:8000${trimmed}`;
    }
    return `http://127.0.0.1:8000/${trimmed}`;
  },
}));

vi.mock("@lumoralingo/api", async () => {
  const actual = await vi.importActual<object>("@lumoralingo/api");
  return {
    ...actual,
    sourcesApi: {
      getShelf,
      getDiscoverSourceDetail,
    },
  };
});

const discoverItem = (
  overrides: Partial<SourceDiscoverItem>,
): SourceDiscoverItem =>
  ({
    source_id: "reading:demo",
    source_type: "reading",
    title: "Demo Source",
    summary: "Demo summary",
    cover_url: "/covers/demo.png",
    supports: ["reading", "sentence_study"],
    ...overrides,
  }) as SourceDiscoverItem;

const subscription = (
  overrides: Partial<SourceSubscriptionItem>,
): SourceSubscriptionItem =>
  ({
    subscription_id: 1,
    source_id: "reading:demo",
    source_type: "reading",
    title: "Demo Source",
    summary: "Demo summary",
    created_at: "2026-04-16T00:00:00Z",
    updated_at: "2026-04-16T00:00:00Z",
    ...overrides,
  }) as SourceSubscriptionItem;

describe("loadDiscoverSourceMetrics", () => {
  beforeEach(() => {
    getShelf.mockReset();
    getDiscoverSourceDetail.mockReset();
    vi.unstubAllGlobals();
  });

  it("uses subscribed shelf data for counts and preview covers", async () => {
    getShelf.mockResolvedValue({
      items: [
        { cover_url: "/covers/one.jpg" },
        { cover_url: "https://cdn.example.com/two.jpg" },
      ],
    });

    const result = await loadDiscoverSourceMetrics({
      effectiveDiscoverItems: [
        discoverItem({ source_id: "reading:subscribed" }),
      ],
      subscriptionBySourceId: new Map([
        [
          "reading:subscribed",
          subscription({ source_id: "reading:subscribed", subscription_id: 9 }),
        ],
      ]),
    });

    expect(result.discoverItemCountBySourceId).toEqual({
      "reading:subscribed": 2,
    });
    expect(
      result.discoverPreviewCoversBySourceId["reading:subscribed"],
    ).toEqual(
      expect.arrayContaining([
        "http://127.0.0.1:8000/covers/one.jpg",
        "https://cdn.example.com/two.jpg",
      ]),
    );
    expect(getShelf).toHaveBeenCalledWith(9, { includeCover: true });
  });

  it("prefers subscribed shelf thumbnail covers over original covers", async () => {
    getShelf.mockResolvedValue({
      items: [
        {
          cover_url:
            "/api/content/asset?source_id=local-book:book-one:0&path=cover",
          cover: {
            thumbnail_url:
              "/api/content/asset?source_id=local-book:book-one:0&path=cover-thumb&v=v1",
          },
        },
      ],
    });

    const result = await loadDiscoverSourceMetrics({
      effectiveDiscoverItems: [discoverItem({ source_id: "reading:subscribed" })],
      subscriptionBySourceId: new Map([
        [
          "reading:subscribed",
          subscription({ source_id: "reading:subscribed", subscription_id: 9 }),
        ],
      ]),
    });

    expect(result.discoverPreviewCoversBySourceId["reading:subscribed"][0]).toContain(
      "path=cover-thumb",
    );
    expect(result.discoverPreviewCoversBySourceId["reading:subscribed"][0]).toContain(
      "v=v1",
    );
  });

  it("preserves subscribed shelf counts when hydrated shelf has no covers", async () => {
    getShelf.mockResolvedValue({
      items: [{ cover_url: null }, { cover_url: null }],
    });
    getDiscoverSourceDetail.mockResolvedValue({
      source: {
        detail_json: {
          items_url: "https://example.com/items.json",
        },
      },
    });
    vi.stubGlobal("fetch", vi.fn());

    const result = await loadDiscoverSourceMetrics({
      effectiveDiscoverItems: [
        discoverItem({ source_id: "reading:subscribed-lightweight" }),
      ],
      subscriptionBySourceId: new Map([
        [
          "reading:subscribed-lightweight",
          subscription({
            source_id: "reading:subscribed-lightweight",
            subscription_id: 10,
          }),
        ],
      ]),
    });

    expect(result.discoverItemCountBySourceId).toEqual({
      "reading:subscribed-lightweight": 2,
    });
    expect(
      result.discoverPreviewCoversBySourceId["reading:subscribed-lightweight"],
    ).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses discover detail counts for non-podcast sources when shelf data is unavailable", async () => {
    getDiscoverSourceDetail.mockResolvedValue({
      source: {
        detail_json: {
          item_count: 12,
        },
      },
    });

    const result = await loadDiscoverSourceMetrics({
      effectiveDiscoverItems: [discoverItem({ source_id: "reading:detail" })],
      subscriptionBySourceId: new Map(),
    });

    expect(result.discoverItemCountBySourceId).toEqual({
      "reading:detail": 12,
    });
    expect(result.discoverPreviewCoversBySourceId["reading:detail"]).toEqual(
      [],
    );
  });

  it("fetches remote items_url payloads for lightweight preview covers", async () => {
    getDiscoverSourceDetail.mockResolvedValue({
      source: {
        detail_json: {
          items_url: "https://example.com/items.json",
        },
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          items: [
            { cover_url: "/covers/one.jpg" },
            { cover_url: "/covers/one.jpg" },
            { cover_url: "/covers/two.jpg" },
            { cover_url: "/covers/three.jpg" },
            { cover_url: "/covers/four.jpg" },
          ],
        }),
      }),
    );

    const result = await loadDiscoverSourceMetrics({
      effectiveDiscoverItems: [discoverItem({ source_id: "reading:remote" })],
      subscriptionBySourceId: new Map(),
    });

    expect(result.discoverItemCountBySourceId).toEqual({
      "reading:remote": 5,
    });
    expect(
      result.discoverPreviewCoversBySourceId["reading:remote"],
    ).toEqual(
      expect.arrayContaining([
        "http://127.0.0.1:8000/covers/one.jpg",
        "http://127.0.0.1:8000/covers/two.jpg",
        "http://127.0.0.1:8000/covers/three.jpg",
      ]),
    );
    expect(fetch).toHaveBeenCalledWith(
      "https://example.com/items.json",
      expect.objectContaining({ credentials: "omit" }),
    );
  });

  it("prefers remote structured thumbnails over flat thumbnails and original covers", async () => {
    getDiscoverSourceDetail.mockResolvedValue({
      source: {
        detail_json: {
          items_url: "https://example.com/items.json",
        },
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          items: [
            {
              cover_url: "/covers/original.jpg",
              thumbnail_url: "/covers/flat-thumb.jpg",
              cover: {
                thumbnail_url: "/covers/structured-thumb.jpg",
              },
            },
            {
              cover_url: "/covers/original-two.jpg",
              thumbnail_url: "/covers/flat-thumb-two.jpg",
              cover: {
                thumbnail_url: "   ",
              },
            },
          ],
        }),
      }),
    );

    const result = await loadDiscoverSourceMetrics({
      effectiveDiscoverItems: [discoverItem({ source_id: "reading:remote" })],
      subscriptionBySourceId: new Map(),
    });

    expect(result.discoverPreviewCoversBySourceId["reading:remote"]).toEqual([
      "http://127.0.0.1:8000/covers/structured-thumb.jpg",
      "http://127.0.0.1:8000/covers/flat-thumb-two.jpg",
    ]);
  });

  it("keeps discover detail counts when preview cover fetch fails", async () => {
    getDiscoverSourceDetail.mockResolvedValue({
      source: {
        detail_json: {
          item_count: 12,
          items_url: "https://example.com/items.json",
        },
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    const result = await loadDiscoverSourceMetrics({
      effectiveDiscoverItems: [
        discoverItem({ source_id: "reading:detail-with-preview" }),
      ],
      subscriptionBySourceId: new Map(),
    });

    expect(result.discoverItemCountBySourceId).toEqual({
      "reading:detail-with-preview": 12,
    });
    expect(
      result.discoverPreviewCoversBySourceId["reading:detail-with-preview"],
    ).toEqual([]);
  });

  it("skips preview covers for podcast items", async () => {
    getDiscoverSourceDetail.mockResolvedValue({
      source: {
        detail_json: {
          items_url: "https://example.com/podcast.json",
        },
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          books: [
            { cover_url: "/covers/legacy.jpg" },
            { cover_url: "/covers/legacy-2.jpg" },
          ],
        }),
      }),
    );

    const result = await loadDiscoverSourceMetrics({
      effectiveDiscoverItems: [
        discoverItem({ source_id: "podcast:rss:demo", source_type: "podcast" }),
      ],
      subscriptionBySourceId: new Map(),
    });

    expect(result.discoverItemCountBySourceId).toEqual({
      "podcast:rss:demo": null,
    });
    expect(result.discoverPreviewCoversBySourceId).toEqual({});
  });
});

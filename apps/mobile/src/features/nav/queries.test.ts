import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  authFetch: vi.fn(),
  podcastApi: {
    getSubscriptions: vi.fn(),
  },
  sourcesApi: {
    getLocalSourceLibrary: vi.fn(),
    getSourceSummary: vi.fn(),
  },
}));

const cacheMocks = vi.hoisted(() => ({
  useClientReadInfiniteQuery: vi.fn((options: unknown) => options),
}));

vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  ...apiMocks,
}));
vi.mock("@lumoralingo/shared", async (original) => ({
  ...(await original<typeof import("@lumoralingo/shared")>()),
  useClientReadInfiniteQuery: cacheMocks.useClientReadInfiniteQuery,
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({}),
}));
vi.mock("@lumoralingo/i18n/react", () => ({
  useI18n: () => ({ locale: "en-US" }),
}));

vi.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value || undefined,
}));

import * as navQueries from "./queries";

const { mobileNavQueryKeys } = navQueries;

describe("mobile nav query keys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses separate cache keys for fast continue state and collection source cards", () => {
    expect(mobileNavQueryKeys.continue("account-a")).toEqual([
      "mobile-nav",
      "account-a",
      "continue",
    ]);
    expect(mobileNavQueryKeys.sourceSummary("account-a")).toEqual([
      "mobile-nav",
      "account-a",
      "source-summary",
    ]);
    expect(
      mobileNavQueryKeys.collectionSources("account-a", "reading"),
    ).toEqual([
      "mobile-nav",
      "account-a",
      "collection-sources",
      "source-data-v2",
      "reading",
    ]);
    expect(mobileNavQueryKeys.readingSourcePages("account-a")).toEqual([
      "mobile-nav",
      "account-a",
      "collection-sources",
      "local-library-v1",
      "reading",
    ]);
    expect(mobileNavQueryKeys.continue("account-a")).not.toEqual(
      mobileNavQueryKeys.collectionSources("account-a", "reading"),
    );
  });

  it("fetches continue records without waiting for source-card requests", async () => {
    const fetchContinue = (
      navQueries as {
        fetchMobileNavContinueRecords?: () => Promise<unknown[]>;
      }
    ).fetchMobileNavContinueRecords;
    expect(fetchContinue).toEqual(expect.any(Function));

    const continueItem = {
      id: "podcast:42",
      source_type: "podcast",
      content_id: "42",
      mode: "podcast_normal",
      title: "Current episode",
      path: "/podcast/player?id=42",
    };
    apiMocks.apiGet.mockImplementation((path: string) => {
      if (path === "/api/content/continue?limit=20") {
        return Promise.resolve({ items: [continueItem] });
      }
      return new Promise(() => undefined);
    });
    apiMocks.podcastApi.getSubscriptions.mockImplementation(
      () => new Promise(() => undefined),
    );

    await expect(fetchContinue!()).resolves.toEqual([continueItem]);
    expect(apiMocks.apiGet).toHaveBeenCalledTimes(1);
    expect(apiMocks.apiGet).toHaveBeenCalledWith(
      "/api/content/continue?limit=20",
    );
    expect(apiMocks.podcastApi.getSubscriptions).not.toHaveBeenCalled();
  });

  it("fetches source summary with enough previews for home collection strips", async () => {
    const fetchSummary = (
      navQueries as {
        fetchMobileNavSourceSummary?: () => Promise<unknown>;
      }
    ).fetchMobileNavSourceSummary;
    expect(fetchSummary).toEqual(expect.any(Function));

    const summary = {
      collections: {
        reading: { count: 1, previews: [] },
        podcast: { count: 2, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    };
    apiMocks.sourcesApi.getSourceSummary.mockResolvedValue(summary);
    apiMocks.podcastApi.getSubscriptions.mockImplementation(
      () => new Promise(() => undefined),
    );

    await expect(fetchSummary!()).resolves.toBe(summary);
    expect(apiMocks.sourcesApi.getSourceSummary).toHaveBeenCalledTimes(1);
    expect(apiMocks.sourcesApi.getSourceSummary).toHaveBeenCalledWith({
      previewLimit: 12,
    });
    expect(apiMocks.podcastApi.getSubscriptions).not.toHaveBeenCalled();
  });

  it("stops Reading pagination for final, empty, and missing-source pages", () => {
    const query = navQueries.useMobileNavReadingSourcesQuery(
      "account-a",
    ) as unknown as {
      getNextPageParam: (
        page: navQueries.MobileNavReadingSourcePage,
      ) => number | undefined;
      initialPageParam: number;
    };
    const makePage = (
      itemCount: number,
      hasMoreItems: boolean,
      offset: number,
    ): navQueries.MobileNavReadingSourcePage => ({
      offset,
      source: {
        source_db_id: 21,
        source_id: "builtin:reading:local",
        source_type: "reading",
        title: "Local Reading Library",
        items: Array.from({ length: itemCount }, (_, index) => ({
          item_db_id: offset + index + 1,
          item_id: `local-book-${offset + index + 1}`,
          title: `Local Book ${offset + index + 1}`,
          item_type: "book",
          mode_capabilities: { reading: "native" },
          source_format: "epub",
        })),
        has_more_items: hasMoreItems,
      },
    });

    expect(cacheMocks.useClientReadInfiniteQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        initialPageParam: 0,
        queryKey: mobileNavQueryKeys.readingSourcePages("account-a"),
      }),
    );
    expect(query.initialPageParam).toBe(0);
    expect(query.getNextPageParam(makePage(36, true, 0))).toBe(36);
    expect(query.getNextPageParam(makePage(5, false, 36))).toBeUndefined();
    expect(query.getNextPageParam(makePage(0, true, 36))).toBeUndefined();
    expect(query.getNextPageParam({ offset: 0, source: null })).toBeUndefined();
  });

  it("fetches Reading Sources from the lightweight paged local library", async () => {
    const source = {
      source_db_id: 21,
      source_id: "builtin:reading:local",
      source_type: "reading",
      title: "Local Reading Library",
      items: [
        {
          item_db_id: 91,
          item_id: "local-book",
          title: "Local Book",
          item_type: "book",
          mode_capabilities: { reading: "native" },
          source_format: "epub",
        },
      ],
      item_count: 217,
      items_limit: 36,
      items_offset: 36,
      has_more_items: true,
    };
    apiMocks.authFetch.mockResolvedValue(
      Response.json({
        schema_version: "1.0",
        sources: [source],
      }),
    );
    const query = navQueries.useMobileNavReadingSourcesQuery(
      "account-a",
    ) as unknown as {
      resource: (page: {
        pageParam: number;
        index: number;
        revision: number;
      }) => import("@lumoralingo/shared/client-cache").CacheResource<navQueries.MobileNavReadingSourcePage>;
    };
    const resource = query.resource({ pageParam: 36, index: 1, revision: 1 });

    await expect(
      resource.fetch({ signal: new AbortController().signal, validators: {} }),
    ).resolves.toMatchObject({
      status: "modified",
      data: { offset: 36, source },
    });

    const url = new URL(
      apiMocks.authFetch.mock.calls[0][0],
      "https://backend.test",
    );
    expect(url.pathname).toBe("/api/content/local-source-library");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      source_id: "builtin:reading:local",
      items_limit: "36",
      items_offset: "36",
      include_collections: "false",
    });
    expect(resource.page).toEqual({ index: 1, revision: 1 });
    expect(apiMocks.sourcesApi.getSourceSummary).not.toHaveBeenCalled();
    expect(apiMocks.apiGet).not.toHaveBeenCalledWith(
      "/api/content/catalog/epub",
    );
  });

  it("does not request the old EPUB catalog for Reading details", async () => {
    const summary = {
      collections: {
        reading: { count: 1, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    };
    apiMocks.sourcesApi.getSourceSummary.mockResolvedValue(summary);

    await expect(
      navQueries.fetchMobileNavCollectionSourceData("reading"),
    ).resolves.toMatchObject({ sourceSummary: summary });
    expect(apiMocks.sourcesApi.getSourceSummary).toHaveBeenCalledWith({
      collection: "reading",
      previewLimit: 5000,
    });
    expect(apiMocks.apiGet).not.toHaveBeenCalledWith(
      "/api/content/catalog/epub",
    );
  });

  it("fetches Visual Reading collection details from source summary", async () => {
    const summary = {
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": {
          count: 1,
          previews: [
            {
              id: "comic:image-pages",
              source_type: "comic",
              item_id: "image-pages",
              title: "Image Pages",
              subtitle: "EPUB",
              stat: "24 pages",
            },
          ],
        },
      },
    };
    apiMocks.sourcesApi.getSourceSummary.mockResolvedValue(summary);
    apiMocks.apiGet.mockRejectedValue(new Error("catalog should not load"));

    await expect(
      navQueries.fetchMobileNavCollectionSourceData("visual-reading"),
    ).resolves.toMatchObject({
      sourceSummary: summary,
    });

    expect(apiMocks.sourcesApi.getSourceSummary).toHaveBeenCalledWith({
      collection: "visual-reading",
      previewLimit: 5000,
    });
    expect(apiMocks.apiGet).not.toHaveBeenCalledWith(
      "/api/content/catalog/comic",
    );
    expect(apiMocks.apiGet).not.toHaveBeenCalledWith(
      "/api/content/catalog/pdf",
    );
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  podcastApi: {
    getSubscriptions: vi.fn(),
    getTrending: vi.fn(),
  },
  sourcesApi: {
    discoverSources: vi.fn(),
    getSourceSummary: vi.fn(),
    getShelf: vi.fn(),
    listDownloads: vi.fn(),
    listSubscriptions: vi.fn(),
  },
}));

vi.mock("@lumoralingo/api", () => apiMocks);

vi.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value || undefined,
  safeTitle: (value?: string, fallback = "Untitled") => value || fallback,
}));

import * as navQueries from "./queries";

const { mobileNavQueryKeys } = navQueries;

describe("mobile nav query keys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("separates dashboard data by account scope", () => {
    expect(mobileNavQueryKeys.dashboard("account-a")).toEqual([
      "mobile-nav",
      "account-a",
      "dashboard",
    ]);
    expect(mobileNavQueryKeys.dashboard("account-a")).not.toEqual(
      mobileNavQueryKeys.dashboard("account-b"),
    );
  });

  it("uses separate cache keys for fast continue state and slower source cards", () => {
    expect(mobileNavQueryKeys.continue("account-a")).toEqual([
      "mobile-nav",
      "account-a",
      "continue",
    ]);
    expect(mobileNavQueryKeys.sources("account-a")).toEqual([
      "mobile-nav",
      "account-a",
      "sources",
      "source-data-v2",
    ]);
    expect(mobileNavQueryKeys.continue("account-a")).not.toEqual(
      mobileNavQueryKeys.sources("account-a"),
    );
  });

  it("separates discover rail data by account scope", () => {
    expect(mobileNavQueryKeys.discoverRail("account-a", true)).toEqual([
      "mobile-nav",
      "account-a",
      "discover-rail",
      true,
    ]);
    expect(mobileNavQueryKeys.discoverRail("account-a", true)).not.toEqual(
      mobileNavQueryKeys.discoverRail("account-b", true),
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
      if (path === "/api/content/continue") {
        return Promise.resolve({ items: [continueItem] });
      }
      return new Promise(() => undefined);
    });
    apiMocks.sourcesApi.listSubscriptions.mockImplementation(
      () => new Promise(() => undefined),
    );
    apiMocks.sourcesApi.listDownloads.mockImplementation(
      () => new Promise(() => undefined),
    );
    apiMocks.podcastApi.getSubscriptions.mockImplementation(
      () => new Promise(() => undefined),
    );

    await expect(fetchContinue!()).resolves.toEqual([continueItem]);
    expect(apiMocks.apiGet).toHaveBeenCalledTimes(1);
    expect(apiMocks.apiGet).toHaveBeenCalledWith("/api/content/continue");
    expect(apiMocks.sourcesApi.listSubscriptions).not.toHaveBeenCalled();
    expect(apiMocks.sourcesApi.listDownloads).not.toHaveBeenCalled();
    expect(apiMocks.podcastApi.getSubscriptions).not.toHaveBeenCalled();
  });

  it("fetches source summary without waiting for full source-card requests", async () => {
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
    apiMocks.sourcesApi.listSubscriptions.mockImplementation(
      () => new Promise(() => undefined),
    );
    apiMocks.sourcesApi.listDownloads.mockImplementation(
      () => new Promise(() => undefined),
    );
    apiMocks.podcastApi.getSubscriptions.mockImplementation(
      () => new Promise(() => undefined),
    );

    await expect(fetchSummary!()).resolves.toBe(summary);
    expect(apiMocks.sourcesApi.getSourceSummary).toHaveBeenCalledTimes(1);
    expect(apiMocks.sourcesApi.listSubscriptions).not.toHaveBeenCalled();
    expect(apiMocks.sourcesApi.listDownloads).not.toHaveBeenCalled();
    expect(apiMocks.podcastApi.getSubscriptions).not.toHaveBeenCalled();
  });

  it("fetches comic catalog with source data for Visual Reading", async () => {
    apiMocks.sourcesApi.listSubscriptions.mockResolvedValue({ items: [] });
    apiMocks.sourcesApi.listDownloads.mockResolvedValue({ items: [] });
    apiMocks.sourcesApi.getShelf.mockResolvedValue({ items: [] });
    apiMocks.podcastApi.getSubscriptions.mockResolvedValue([]);
    apiMocks.apiGet.mockImplementation((path: string) => {
      if (path === "/api/content/catalog/epub") {
        return Promise.resolve({ items: [] });
      }
      if (path === "/api/content/catalog/comic") {
        return Promise.resolve({
          source_type: "comic",
          items: [{ id: "comic-id", title: "Comic", page_count: 4 }],
        });
      }
      return Promise.reject(new Error(`Unexpected path ${path}`));
    });

    await expect(navQueries.fetchMobileNavSourceData()).resolves.toMatchObject({
      comicCatalogItems: [{ id: "comic-id", title: "Comic", page_count: 4 }],
    });
    expect(apiMocks.apiGet).toHaveBeenCalledWith("/api/content/catalog/comic");
  });

  it("keeps EPUB catalog failure metadata for Reading Sources", async () => {
    apiMocks.sourcesApi.listSubscriptions.mockResolvedValue({ items: [] });
    apiMocks.sourcesApi.listDownloads.mockResolvedValue({ items: [] });
    apiMocks.sourcesApi.getShelf.mockResolvedValue({ items: [] });
    apiMocks.podcastApi.getSubscriptions.mockResolvedValue([]);
    apiMocks.apiGet.mockImplementation((path: string) => {
      if (path === "/api/content/catalog/epub") {
        return Promise.resolve({
          items: [
            {
              id: "local-book-drm",
              filename: "local-cache/local-book-drm.epub",
              thumbnail_url: "/cover.jpg",
              index_status: "failed",
              source_format: "azw3",
            },
          ],
        });
      }
      if (path === "/api/content/catalog/comic") {
        return Promise.resolve({ items: [] });
      }
      return Promise.reject(new Error(`Unexpected path ${path}`));
    });

    await expect(navQueries.fetchMobileNavSourceData()).resolves.toMatchObject({
      epubCatalogMetaByItemId: {
        "local-book-drm": {
          indexStatus: "failed",
          sourceFormat: "azw3",
          coverImage: "/cover.jpg",
        },
        "local-cache/local-book-drm.epub": {
          indexStatus: "failed",
          sourceFormat: "azw3",
          coverImage: "/cover.jpg",
        },
      },
    });
  });

  it("does not request shelf data for visual-reading subscriptions", async () => {
    apiMocks.sourcesApi.listSubscriptions.mockResolvedValue({
      items: [
        {
          subscription_id: 17,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          supports: [],
        },
        {
          subscription_id: 18,
          source_id: "builtin:visual-reading:local",
          source_type: "visual-reading",
          title: "Local Comic Library",
          supports: [],
        },
      ],
    });
    apiMocks.sourcesApi.listDownloads.mockResolvedValue({ items: [] });
    apiMocks.sourcesApi.getShelf.mockResolvedValue({ items: [] });
    apiMocks.podcastApi.getSubscriptions.mockResolvedValue([]);
    apiMocks.apiGet.mockImplementation((path: string) => {
      if (path === "/api/content/catalog/epub") {
        return Promise.resolve({ items: [] });
      }
      if (path === "/api/content/catalog/comic") {
        return Promise.resolve({ items: [] });
      }
      return Promise.reject(new Error(`Unexpected path ${path}`));
    });

    await navQueries.fetchMobileNavSourceData();

    expect(apiMocks.sourcesApi.getShelf).toHaveBeenCalledWith(17);
    expect(
      apiMocks.sourcesApi.getShelf.mock.calls.some((call) => call[0] === 18),
    ).toBe(false);
  });
});

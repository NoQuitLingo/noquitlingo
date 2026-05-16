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
    expect(mobileNavQueryKeys.continue("account-a")).not.toEqual(
      mobileNavQueryKeys.collectionSources("account-a", "reading"),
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

  it("keeps EPUB catalog failure metadata for Reading Sources", async () => {
    apiMocks.sourcesApi.getSourceSummary.mockResolvedValue({
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });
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
      return Promise.reject(new Error(`Unexpected path ${path}`));
    });

    await expect(
      navQueries.fetchMobileNavCollectionSourceData("reading"),
    ).resolves.toMatchObject({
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
    expect(apiMocks.sourcesApi.listSubscriptions).not.toHaveBeenCalled();
    expect(apiMocks.sourcesApi.listDownloads).not.toHaveBeenCalled();
    expect(apiMocks.sourcesApi.getShelf).not.toHaveBeenCalled();
    expect(apiMocks.apiGet).not.toHaveBeenCalledWith(
      "/api/content/catalog/comic",
    );
  });

  it("fetches Reading collection details without per-subscription shelf fan-out", async () => {
    apiMocks.sourcesApi.getSourceSummary.mockResolvedValue({
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "epub:21:local-book",
              source_type: "epub",
              item_id: "local-book",
              title: "Local Book",
              subtitle: "Local EPUB Library",
            },
          ],
        },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });
    apiMocks.apiGet.mockImplementation((path: string) => {
      if (path === "/api/content/catalog/epub") {
        return Promise.resolve({ items: [] });
      }
      return Promise.reject(new Error(`Unexpected path ${path}`));
    });

    await navQueries.fetchMobileNavCollectionSourceData("reading");

    expect(apiMocks.sourcesApi.getSourceSummary).toHaveBeenCalledWith({
      collection: "reading",
      previewLimit: 5000,
    });
    expect(apiMocks.sourcesApi.listSubscriptions).not.toHaveBeenCalled();
    expect(apiMocks.sourcesApi.listDownloads).not.toHaveBeenCalled();
    expect(apiMocks.sourcesApi.getShelf).not.toHaveBeenCalled();
    expect(apiMocks.apiGet).toHaveBeenCalledWith("/api/content/catalog/epub");
    expect(apiMocks.apiGet).not.toHaveBeenCalledWith(
      "/api/content/catalog/comic",
    );
    expect(apiMocks.podcastApi.getSubscriptions).not.toHaveBeenCalled();
  });

  it("fetches only comic catalog for Visual Reading collection data", async () => {
    apiMocks.apiGet.mockImplementation((path: string) => {
      if (path === "/api/content/catalog/comic") {
        return Promise.resolve({ items: [{ id: "comic-id" }] });
      }
      return Promise.reject(new Error(`Unexpected path ${path}`));
    });

    await expect(
      navQueries.fetchMobileNavCollectionSourceData("visual-reading"),
    ).resolves.toMatchObject({ comicCatalogItems: [{ id: "comic-id" }] });

    expect(apiMocks.sourcesApi.listSubscriptions).not.toHaveBeenCalled();
    expect(apiMocks.sourcesApi.listDownloads).not.toHaveBeenCalled();
    expect(apiMocks.sourcesApi.getShelf).not.toHaveBeenCalled();
    expect(apiMocks.podcastApi.getSubscriptions).not.toHaveBeenCalled();
    expect(apiMocks.apiGet).toHaveBeenCalledTimes(1);
  });
});

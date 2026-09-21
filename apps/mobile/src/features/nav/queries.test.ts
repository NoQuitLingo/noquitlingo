import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  sourcesApi: { getSourceSummary: vi.fn() },
}));
const cacheMocks = vi.hoisted(() => ({
  useClientReadQuery: vi.fn((options: unknown) => options),
}));

vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  ...apiMocks,
}));
vi.mock("@lumoralingo/shared", async (original) => ({
  ...(await original<typeof import("@lumoralingo/shared")>()),
  useClientReadQuery: cacheMocks.useClientReadQuery,
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({}),
}));
vi.mock("@lumoralingo/i18n/react", () => ({
  useI18n: () => ({ locale: "en-US" }),
}));

import {
  fetchMobileNavContinueRecords,
  fetchMobileNavSourceSummary,
  mobileNavQueryKeys,
  useMobileNavContinueQuery,
  useMobileNavSourceSummaryQuery,
} from "./queries";

describe("mobile Home queries", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses only independent Continue and preview-summary keys", () => {
    expect(mobileNavQueryKeys.base("account-a")).toEqual([
      "mobile-nav",
      "account-a",
    ]);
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
    expect("collectionSources" in mobileNavQueryKeys).toBe(false);
    expect("readingSourcePages" in mobileNavQueryKeys).toBe(false);
  });

  it("fetches Continue without loading any category hub", async () => {
    const continueItem = {
      id: "podcast:42",
      source_type: "podcast",
      content_id: "42",
      mode: "podcast_normal",
      title: "Current episode",
      path: "/podcast/player?id=42",
    };
    apiMocks.apiGet.mockResolvedValue({ items: [continueItem] });

    await expect(fetchMobileNavContinueRecords()).resolves.toEqual([
      continueItem,
    ]);
    expect(apiMocks.apiGet).toHaveBeenCalledWith(
      "/api/content/continue?limit=20",
    );
    expect(apiMocks.sourcesApi.getSourceSummary).not.toHaveBeenCalled();
  });

  it("requests only lightweight Home previews from source summary", async () => {
    const summary = {
      collections: {
        reading: { count: 1, previews: [] },
        audiobook: { count: 1, previews: [] },
        podcast: { count: 1, previews: [] },
        "visual-reading": { count: 1, previews: [] },
      },
    };
    apiMocks.sourcesApi.getSourceSummary.mockResolvedValue(summary);

    await expect(fetchMobileNavSourceSummary()).resolves.toBe(summary);
    expect(apiMocks.sourcesApi.getSourceSummary).toHaveBeenCalledWith({
      previewLimit: 12,
    });
    expect(apiMocks.apiGet).not.toHaveBeenCalled();
  });

  it("disables Home reads until an account cache scope exists", () => {
    useMobileNavContinueQuery(null);
    useMobileNavSourceSummaryQuery(null);

    expect(cacheMocks.useClientReadQuery).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        enabled: false,
        queryKey: ["mobile-nav", "pending-scope", "continue"],
      }),
    );
    expect(cacheMocks.useClientReadQuery).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        enabled: false,
        queryKey: ["mobile-nav", "pending-scope", "source-summary"],
      }),
    );
  });
});

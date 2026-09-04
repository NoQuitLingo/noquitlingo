import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
}));

import { readingApi } from "./reading";

describe("readingApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("requests EPUB units through a query item id", async () => {
    apiGetMock.mockResolvedValue({ units: [] });

    await readingApi.getArticlesWithStatus(
      "01_economist/te_2026.02.28/TheEconomist.2026.02.28.epub",
    );

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/units/epub?item_id=01_economist%2Fte_2026.02.28%2FTheEconomist.2026.02.28.epub&include_status=true&mode=reading",
    );
  });

  it("keeps article detail bundle requests sentence-inclusive by default", async () => {
    apiGetMock.mockResolvedValue({ id: "epub:book:0" });

    await readingApi.getArticleDetail("epub:book:0");

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/bundle?source_id=epub%3Abook%3A0",
    );
  });

  it("can request article detail bundles without flattened sentences", async () => {
    apiGetMock.mockResolvedValue({ id: "epub:book:0" });

    await readingApi.getArticleDetail("epub:book:0", {
      includeSentences: false,
    });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/bundle?source_id=epub%3Abook%3A0&include_sentences=false",
    );
  });

  it("can request a cache-only collocation bootstrap around a client anchor", async () => {
    apiGetMock.mockResolvedValue({ id: "epub:book:0" });

    await readingApi.getArticleDetail("epub:book:0", {
      includeCollocationBootstrap: true,
      collocationAnchorIndex: 42.8,
    });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/bundle?source_id=epub%3Abook%3A0&include_collocation_bootstrap=true&collocation_anchor_index=42",
    );
  });

  it("does not send an anchor hint when collocation bootstrap is disabled", async () => {
    apiGetMock.mockResolvedValue({ id: "epub:book:0" });

    await readingApi.getArticleDetail("epub:book:0", {
      includeCollocationBootstrap: false,
      collocationAnchorIndex: 42,
    });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/bundle?source_id=epub%3Abook%3A0",
    );
  });
});

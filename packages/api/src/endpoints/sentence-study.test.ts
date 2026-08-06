import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPostMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
  apiPost: apiPostMock,
}));

import { sentenceStudyApi } from "./sentence-study";

describe("sentenceStudyApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not expose the retired article overview endpoint", () => {
    expect(sentenceStudyApi).not.toHaveProperty("getOverview");
  });

  it("surfaces batch collocation request failures so loaders can retry", async () => {
    const error = new Error("network unavailable");
    apiPostMock.mockRejectedValue(error);

    await expect(
      sentenceStudyApi.detectCollocationsBatch(["first sentence"]),
    ).rejects.toBe(error);
  });

  it("sends all foreground batch collocation sentences so backend can reject over-limit requests", async () => {
    apiPostMock.mockResolvedValue({ results: {} });
    const sentences = Array.from(
      { length: 11 },
      (_, index) => `Sentence ${index}.`,
    );

    await sentenceStudyApi.detectCollocationsBatch(sentences);

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/sentence-study/detect-collocations-batch",
      { sentences },
    );
  });

  it("keeps best-effort prefetch requests capped at five sentences", async () => {
    apiPostMock.mockResolvedValue({ status: "prefetching" });
    const sentences = Array.from(
      { length: 7 },
      (_, index) => `Prefetch sentence ${index}.`,
    );

    await sentenceStudyApi.prefetchCollocations(sentences);

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/sentence-study/prefetch-collocations",
      { sentences: sentences.slice(0, 5) },
    );
  });

  it("requests article units through a query item id", async () => {
    apiGetMock.mockResolvedValue({ units: [] });

    await sentenceStudyApi.getArticles(
      "01_economist/te_2026.02.28/TheEconomist.2026.02.28.epub",
    );

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/units/epub?item_id=01_economist%2Fte_2026.02.28%2FTheEconomist.2026.02.28.epub&include_status=true",
    );
  });
});

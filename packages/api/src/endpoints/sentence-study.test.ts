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

  it("reads summaries without HTTP caching and propagates failures", async () => {
    const signal = new AbortController().signal;
    const failure = { status: 503 };
    apiGetMock.mockRejectedValueOnce(failure);
    await expect(
      sentenceStudyApi.getStudyHighlights("plain_text:one:0", 3, { signal }),
    ).rejects.toBe(failure);
    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/sentence-study/plain_text%3Aone%3A0/study-highlights?total_sentences=3",
      { signal, cache: "no-store" },
    );
  });

  it("persists Sentence Review evidence before the study result is completed", async () => {
    apiPostMock.mockResolvedValue({
      id: 7,
      due_at: "2026-08-10T12:00:00Z",
    });
    const evidence = {
      source_id: "epub:book:1",
      sentence_index: 3,
      sentence_text: "A difficult sentence.",
      reason: "lookup" as const,
      highlighted_items: ["difficult"],
      difficulty_type: "vocabulary",
    };

    await sentenceStudyApi.recordReviewEvidence(evidence);

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/sentence-study/review-evidence",
      evidence,
    );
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
      { sentences, allow_partial_results: true },
    );
  });

  it("passes AbortSignal through foreground and prefetch requests", async () => {
    apiPostMock.mockResolvedValue({ results: {} });
    const controller = new AbortController();

    await sentenceStudyApi.detectCollocationsBatch(["Foreground sentence."], {
      signal: controller.signal,
    });
    await sentenceStudyApi.prefetchCollocations(["Prefetch sentence."], {
      signal: controller.signal,
    });

    expect(apiPostMock).toHaveBeenNthCalledWith(
      1,
      "/api/sentence-study/detect-collocations-batch",
      {
        sentences: ["Foreground sentence."],
        allow_partial_results: true,
      },
      { signal: controller.signal },
    );
    expect(apiPostMock).toHaveBeenNthCalledWith(
      2,
      "/api/sentence-study/prefetch-collocations",
      { sentences: ["Prefetch sentence."] },
      { signal: controller.signal },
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

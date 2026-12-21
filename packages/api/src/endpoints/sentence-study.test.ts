import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPostMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
}));

vi.mock("../auth", async (original) => ({
  ...(await original<typeof import("../auth")>()),
  apiGet: apiGetMock,
  apiPost: apiPostMock,
}));

import { sentenceStudyApi } from "./sentence-study";
import { bindLocalLearningAccess } from "./local-learning";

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
      "/api/sentence-study/plain_text%3Aone%3A0/study-highlights?total_sentences=3&learning_language=en",
      { signal, cache: "no-store" },
    );
  });

  it("persists Sentence Review evidence before the study result is completed", async () => {
    apiPostMock.mockResolvedValue({
      id: "33333333-1111-4111-8111-111111111111",
      learning_language: "en",
      due_at: "2026-08-10T12:00:00Z",
    });
    const evidence = {
      learning_language: "en" as const,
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
      { mutationNotification: "none" },
    );
    apiPostMock.mockResolvedValueOnce({
      id: "33333333-1111-4111-8111-111111111111",
      due_at: "2026-08-10T12:00:00Z",
      learning_language: "es",
    });
    await expect(
      sentenceStudyApi.recordReviewEvidence(evidence),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("binds both local evidence forms to the prepared language and revision", async () => {
    const save = vi
      .fn()
      .mockResolvedValue({ status: "saved-local", operation_id: "id" });
    const unbind = bindLocalLearningAccess({
      save,
      read: vi.fn(),
      start: vi.fn(),
      session: vi.fn(),
    });
    const input = {
      source_id: "epub:book:1",
      learning_language: "en" as const,
      content_revision: "rev",
      sentence_index: 0,
      sentence_text: "Look up.",
    };
    try {
      await sentenceStudyApi.recordLearning({
        ...input,
        source_type: "epub",
        initial_response: "clear",
      });
      await sentenceStudyApi.recordReviewEvidence({
        ...input,
        reason: "lookup",
      });
      for (const [index, type] of ["study.record", "study.enroll"].entries()) {
        expect(save).toHaveBeenNthCalledWith(
          index + 1,
          "study",
          input.source_id,
          {
            type,
            value: expect.objectContaining({
              learning_language: "en",
              source_id: input.source_id,
            }),
          },
          { learning_language: "en", content_revision: "rev" },
        );
        expect(save.mock.calls[index][2].value).not.toHaveProperty(
          "content_revision",
        );
      }
      expect(apiPostMock).not.toHaveBeenCalled();
    } finally {
      unbind();
    }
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
      { sentences, learning_language: "en", allow_partial_results: true },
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
        learning_language: "en",
        sentences: ["Foreground sentence."],
        allow_partial_results: true,
      },
      { signal: controller.signal },
    );
    expect(apiPostMock).toHaveBeenNthCalledWith(
      2,
      "/api/sentence-study/prefetch-collocations",
      { learning_language: "en", sentences: ["Prefetch sentence."] },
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
      { learning_language: "en", sentences: sentences.slice(0, 5) },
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

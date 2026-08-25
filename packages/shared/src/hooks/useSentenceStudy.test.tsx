import * as React from "react";
// @ts-expect-error react-test-renderer types are not installed in this workspace.
import { act, create } from "react-test-renderer";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { readingApi, sentenceStudyApi, contentProgressApi, apiPost } =
  vi.hoisted(() => ({
    readingApi: {
      getArticleDetail: vi.fn(),
    },
    sentenceStudyApi: {
      getProgress: vi.fn(),
      getStudyHighlights: vi.fn(),
      recordLearning: vi.fn(),
      recordReviewEvidence: vi.fn(),
      simplify: vi.fn(),
      detectCollocations: vi.fn(),
    },
    contentProgressApi: {
      getProgress: vi.fn(),
      putProgress: vi.fn(),
      postActivity: vi.fn(),
    },
    apiPost: vi.fn(),
  }));

vi.mock("@lumoralingo/api", () => ({
  readingApi,
  sentenceStudyApi,
  contentProgressApi,
  apiGet: vi.fn(),
  apiPost,
  authFetch: vi.fn(),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const originalConsoleLog = console.log;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      (args[0].includes("react-test-renderer is deprecated") ||
        args[0].includes("[useSentenceStudy] postActivity failed"))
    ) {
      return;
    }

    originalConsoleError(...args);
  });
const consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {});

afterAll(() => {
  consoleErrorSpy.mockRestore();
  consoleLogSpy.mockImplementation(originalConsoleLog);
  consoleLogSpy.mockRestore();
});

import { useSentenceStudy } from "./useSentenceStudy";
import { setPlatformAdapter } from "../platform/adapter";

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const article = {
  id: "article-1",
  source_id: "epub:book:1",
  title: "Tracked Study",
  full_text: "One. Two. Three.",
  sentence_count: 3,
  metadata: { capabilities: { supports_sentence_study: true } },
  blocks: [
    {
      type: "paragraph",
      sentences: ["One.", "Two.", "Three."],
    },
  ],
};

describe("useSentenceStudy content progress", () => {
  let visibilityCallback: ((isVisible: boolean) => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    readingApi.getArticleDetail.mockReset();
    sentenceStudyApi.getProgress.mockReset();
    sentenceStudyApi.getStudyHighlights.mockReset();
    sentenceStudyApi.recordLearning.mockReset();
    sentenceStudyApi.recordReviewEvidence.mockReset();
    sentenceStudyApi.simplify.mockReset();
    sentenceStudyApi.detectCollocations.mockReset();
    contentProgressApi.getProgress.mockReset();
    contentProgressApi.putProgress.mockReset();
    contentProgressApi.postActivity.mockReset();
    apiPost.mockReset();

    readingApi.getArticleDetail.mockResolvedValue(article);
    sentenceStudyApi.getProgress.mockResolvedValue({
      studied_count: 0,
      current_index: 0,
      clear_count: 0,
      unclear_count: 0,
    });
    sentenceStudyApi.getStudyHighlights.mockResolvedValue({ clear_count: 0 });
    sentenceStudyApi.recordLearning.mockResolvedValue({ success: true });
    sentenceStudyApi.recordReviewEvidence.mockResolvedValue({
      id: 1,
      due_at: "2026-01-02T00:00:00Z",
    });
    sentenceStudyApi.simplify.mockRejectedValue(
      new Error("stream unavailable"),
    );
    sentenceStudyApi.detectCollocations.mockResolvedValue({ collocations: [] });
    contentProgressApi.getProgress.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 1 },
      updated_at: "2026-01-01T00:00:00Z",
    });
    contentProgressApi.putProgress.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 2 },
      updated_at: "2026-01-01T00:00:00Z",
    });
    contentProgressApi.postActivity.mockResolvedValue({ status: "ok" });
    apiPost.mockResolvedValue({});
    visibilityCallback = null;
    setPlatformAdapter({
      visibility: {
        onVisibilityChange: (callback) => {
          visibilityCallback = callback;
          return () => {
            visibilityCallback = null;
          };
        },
      },
    });
  });

  it("restores initial currentIndex from content progress sentence anchors", async () => {
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    expect(contentProgressApi.getProgress).toHaveBeenCalledWith(
      "epub",
      "epub:book:1",
    );
    expect(study.currentIndex).toBe(1);
    expect(study.currentSentence?.text).toBe("Two.");
  });

  it("reopens final sentence anchors as completed", async () => {
    contentProgressApi.getProgress.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 2 },
      updated_at: "2026-01-01T00:00:00Z",
    });
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    expect(study.view).toBe("COMPLETED");
    expect(sentenceStudyApi.getStudyHighlights).toHaveBeenCalledWith(
      "epub:book:1",
      3,
    );
  });

  it("does not resume from legacy sentence-study current_index without content progress", async () => {
    sentenceStudyApi.getProgress.mockResolvedValue({
      studied_count: 3,
      current_index: 2,
      clear_count: 3,
      unclear_count: 0,
    });
    contentProgressApi.getProgress.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: null,
      updated_at: null,
    });
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    expect(study.currentIndex).toBe(0);
    expect(study.currentSentence?.text).toBe("One.");
    expect(study.view).toBe("STUDYING");
  });

  it("writes content progress and sentence-study activity when advancing", async () => {
    contentProgressApi.getProgress.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 1 },
      updated_at: "2026-01-01T00:00:00Z",
    });
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    act(() => {
      vi.advanceTimersByTime(4000);
    });

    await act(async () => {
      await study.handleClear();
      await flushPromises();
    });

    expect(sentenceStudyApi.recordLearning).toHaveBeenCalledWith(
      expect.objectContaining({
        source_id: "epub:book:1",
        sentence_index: 1,
        dwell_time_ms: 4000,
      }),
    );
    expect(contentProgressApi.putProgress).toHaveBeenCalledWith({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 2 },
    });
    expect(contentProgressApi.postActivity).toHaveBeenCalledWith({
      source_type: "epub",
      source_id: "epub:book:1",
      mode: "sentence_study",
      local_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      active_seconds_delta: 4,
    });
  });

  it("persists Sentence Review evidence as soon as a study word is queried", async () => {
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    await act(async () => {
      await study.handleWordClick("Two", "Two.");
    });

    expect(sentenceStudyApi.recordReviewEvidence).toHaveBeenCalledWith({
      source_id: "epub:book:1",
      sentence_index: 1,
      sentence_text: "Two.",
      reason: "lookup",
      highlighted_items: ["two"],
      difficulty_type: "vocabulary",
    });
  });

  it("does not reveal a lookup when its review evidence could not be saved", async () => {
    sentenceStudyApi.recordReviewEvidence.mockRejectedValueOnce(
      new Error("save failed"),
    );
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    let accepted = true;
    await act(async () => {
      accepted = await study.handleWordClick("Two", "Two.");
    });

    expect(accepted).toBe(false);
    expect(study.explainer.selectedWord).toBeNull();
  });

  it("persists unclear evidence before requesting sentence help", async () => {
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    await act(async () => {
      await study.handleSimplify("meaning", 1);
    });

    expect(sentenceStudyApi.recordReviewEvidence).toHaveBeenCalledWith({
      source_id: "epub:book:1",
      sentence_index: 1,
      sentence_text: "Two.",
      reason: "sentence_unclear",
      highlighted_items: [],
      difficulty_type: "meaning",
    });
    expect(
      sentenceStudyApi.recordReviewEvidence.mock.invocationCallOrder[0],
    ).toBeLessThan(sentenceStudyApi.simplify.mock.invocationCallOrder[0]);
  });

  it("does not reveal sentence help when unclear evidence could not be saved", async () => {
    sentenceStudyApi.recordReviewEvidence.mockRejectedValueOnce(
      new Error("save failed"),
    );
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      await study.handleSimplify("meaning", 1);
    });

    expect(sentenceStudyApi.simplify).not.toHaveBeenCalled();
    expect(study.simplifiedText).toBe(
      "Could not save this review item. Please try again.",
    );
  });

  it("records an assisted got-it response without misclassifying it as clear", async () => {
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    let result!: { advances: boolean; stage: number };
    await act(async () => {
      result = await study.recordAssistedResponse(true, {
        stage: 2,
        simplifyType: "meaning",
        continueAssistance: false,
      });
      await flushPromises();
    });

    expect(result).toEqual({ advances: true, stage: 2 });
    expect(sentenceStudyApi.recordLearning).toHaveBeenCalledWith(
      expect.objectContaining({
        source_id: "epub:book:1",
        sentence_index: 1,
        initial_response: "unclear",
        unclear_choice: "meaning",
        simplified_response: "got_it",
        max_simplify_stage: 2,
      }),
    );
    expect(study.currentIndex).toBe(2);
  });

  it("can persist still-unclear before a platform-owned help stream", async () => {
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    let result!: { advances: boolean; stage: number };
    await act(async () => {
      result = await study.recordAssistedResponse(false, {
        stage: 2,
        simplifyType: "meaning",
        continueAssistance: false,
      });
    });

    expect(result).toEqual({ advances: false, stage: 2 });
    expect(sentenceStudyApi.recordLearning).toHaveBeenCalledWith(
      expect.objectContaining({
        initial_response: "unclear",
        simplified_response: "still_unclear",
        max_simplify_stage: 2,
      }),
    );
    expect(sentenceStudyApi.simplify).not.toHaveBeenCalled();
    expect(study.currentIndex).toBe(1);
  });

  it("does not expose the previous sentence collocations while the next request is pending", async () => {
    const previousCollocations = [
      {
        text: "first sentence has words",
        start_word_idx: 0,
        end_word_idx: 3,
        key_word: "sentence",
      },
    ];
    readingApi.getArticleDetail.mockResolvedValue({
      ...article,
      full_text: "First sentence has words. Next.",
      sentence_count: 2,
      blocks: [
        {
          type: "paragraph",
          sentences: ["First sentence has words.", "Next."],
        },
      ],
    });
    contentProgressApi.getProgress.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 0 },
      updated_at: "2026-01-01T00:00:00Z",
    });
    sentenceStudyApi.detectCollocations.mockImplementation(
      (sentence: string) => {
        if (sentence === "First sentence has words.") {
          return Promise.resolve({ collocations: previousCollocations });
        }
        return new Promise(() => {});
      },
    );

    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    expect(study.currentSentence?.text).toBe("First sentence has words.");
    expect(study.collocations).toEqual(previousCollocations);

    await act(async () => {
      await study.handleClear();
      await flushPromises();
    });

    expect(study.currentSentence?.text).toBe("Next.");
    expect(study.collocations).toEqual([]);
  });

  it("flushes current progress and clamps study activity on unmount before advancing", async () => {
    contentProgressApi.getProgress.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 1 },
      updated_at: "2026-01-01T00:00:00Z",
    });
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<Harness />);
      await flushPromises();
    });

    act(() => {
      vi.advanceTimersByTime(400_000);
    });

    await act(async () => {
      tree.unmount();
      await flushPromises();
    });

    expect(contentProgressApi.putProgress).toHaveBeenCalledWith({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 1 },
    });
    expect(contentProgressApi.postActivity).toHaveBeenCalledWith({
      source_type: "epub",
      source_id: "epub:book:1",
      mode: "sentence_study",
      local_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      active_seconds_delta: 300,
    });
  });

  it("flushes current progress and best-effort activity when the app backgrounds", async () => {
    contentProgressApi.postActivity.mockRejectedValueOnce(new Error("offline"));
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useSentenceStudy("epub:book:1");
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    act(() => {
      vi.advanceTimersByTime(12_000);
      visibilityCallback?.(false);
    });

    await act(async () => {
      await flushPromises();
    });

    expect(contentProgressApi.putProgress).toHaveBeenCalledWith({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 1 },
    });
    expect(contentProgressApi.postActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        source_type: "epub",
        source_id: "epub:book:1",
        mode: "sentence_study",
        active_seconds_delta: 12,
      }),
    );
    expect(study.view).toBe("STUDYING");
  });
});

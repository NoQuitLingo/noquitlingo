import * as React from "react";
import { act, create as createRenderer } from "react-test-renderer";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const passiveCursorCommit = vi.hoisted(() => ({
  held: false,
  callbacks: [] as (() => void | (() => void))[],
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    useEffect: (
      effect: React.EffectCallback,
      dependencies?: React.DependencyList,
    ) => {
      actual.useEffect(() => {
        // Model the committed resume-index frame whose passive phase has not
        // run yet when the next answer succeeds. All other effects stay real.
        if (
          passiveCursorCommit.held &&
          dependencies?.length === 1 &&
          dependencies[0] === 1
        ) {
          passiveCursorCommit.callbacks.push(effect);
          return;
        }
        return effect();
      }, dependencies);
    },
  };
});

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

vi.mock("@lumoralingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/api")>()),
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
import { createCacheScope } from "../clientCache/identity";
import { createReadingProgressBinding } from "../utils/readingProgressBinding";
import { readReadingProgressOutbox } from "../utils/readingProgressOutbox";
import { combineReadingCoreState } from "../utils/readingState";
import type { SentenceStudyReadyContent } from "../utils/loadSentenceStudyContent";
const storageRows = new Map<string, string>();
const storage = {
  getItem: (key: string) => storageRows.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storageRows.set(key, value);
  },
  removeItem: (key: string) => {
    storageRows.delete(key);
  },
};
let currentRuntime = true;
const binding = createReadingProgressBinding(
  createCacheScope("https://reader.test", "a"),
  () => currentRuntime,
);
let initialContent: SentenceStudyReadyContent;
const trees: ReturnType<typeof createRenderer>[] = [];
const create: typeof createRenderer = (...args) => {
  const tree = createRenderer(...args);
  trees.push(tree);
  return tree;
};
afterEach(async () => {
  await act(async () => {
    for (const tree of trees.splice(0)) tree.unmount();
  });
  await flushPromises();
  vi.useRealTimers();
});
function useTestStudy() {
  return useSentenceStudy(initialContent, { binding });
}
function setContentProgress(value: {
  anchor: unknown;
  [key: string]: unknown;
}) {
  initialContent.article.metadata.resume_anchor =
    value.anchor as SentenceStudyReadyContent["article"]["metadata"]["resume_anchor"];
}
function setProgress(
  value: Omit<SentenceStudyReadyContent["progress"], "source_id">,
) {
  initialContent.progress = { ...value, source_id: initialContent.core.id };
}
function setArticle(value: typeof article) {
  initialContent.core = {
    ...initialContent.core,
    ...value,
    id: "epub:book:1",
  } as SentenceStudyReadyContent["core"];
  initialContent.article = {
    ...initialContent.article,
    ...value,
    id: "epub:book:1",
    metadata: { ...initialContent.article.metadata, ...value.metadata },
  };
}

const flushPromises = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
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
      type: "paragraph" as const,
      white_space: "normal" as const,
      sentences: ["One.", "Two.", "Three."],
    },
  ],
};

describe("useSentenceStudy content progress", () => {
  let visibilityCallback: ((isVisible: boolean) => void) | null = null;

  beforeEach(() => {
    passiveCursorCommit.held = false;
    passiveCursorCommit.callbacks.length = 0;
    vi.useFakeTimers();
    storageRows.clear();
    currentRuntime = true;
    const core = {
      ...article,
      id: "epub:book:1",
      requested_source_id: "epub:book:1",
      source_type: "epub",
      core_revision: "a".repeat(64),
    } as SentenceStudyReadyContent["core"];
    initialContent = {
      core,
      article: combineReadingCoreState(core, {
        requested_source_id: core.id,
        id: core.id,
        source_type: "epub",
        core_revision: core.core_revision,
        metadata: { resume_anchor: { kind: "sentence", index: 1 } },
        study_highlights: [],
        unclear_sentences: [],
        reader_bootstrap: {
          schema_version: 1,
          navigation: { previous: null, next: null },
          lookup: { count: 0, capped: false },
          revisions: { core: core.core_revision, study: "1" },
        },
      }),
      progress: {
        source_id: core.id,
        studied_count: 0,
        clear_count: 0,
        unclear_count: 0,
        current_index: 0,
      },
    };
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

    setArticle(article);
    setProgress({
      studied_count: 0,
      current_index: 0,
      clear_count: 0,
      unclear_count: 0,
    });
    sentenceStudyApi.getStudyHighlights.mockResolvedValue({
      source_id: "epub:book:1",
      word_clicks: [],
      phrase_clicks: [],
      unclear_sentences: [],
      studied_count: 0,
      clear_count: 0,
      is_complete: false,
    });
    sentenceStudyApi.recordLearning.mockResolvedValue({ success: true });
    sentenceStudyApi.recordReviewEvidence.mockResolvedValue({
      id: 1,
      due_at: "2026-01-02T00:00:00Z",
    });
    sentenceStudyApi.simplify.mockRejectedValue(
      new Error("stream unavailable"),
    );
    sentenceStudyApi.detectCollocations.mockResolvedValue({ collocations: [] });
    setContentProgress({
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
      storage,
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
      study = useTestStudy();
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    expect(contentProgressApi.getProgress).not.toHaveBeenCalled();
    expect(readingApi.getArticleDetail).not.toHaveBeenCalled();
    expect(study.currentIndex).toBe(1);
    expect(study.currentSentence?.text).toBe("Two.");
  });

  it("does not let a delayed resume-frame effect overwrite an answered cursor on denial cleanup", async () => {
    passiveCursorCommit.held = true;
    let study!: ReturnType<typeof useSentenceStudy>;
    let rejectWrite!: (reason: unknown) => void;
    let markWriteStarted!: () => void;
    let markDenied!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      markWriteStarted = resolve;
    });
    const denied = new Promise<void>((resolve) => {
      markDenied = resolve;
    });
    const response = new Promise<never>((_, reject) => {
      rejectWrite = reject;
    });
    contentProgressApi.putProgress.mockImplementationOnce(() => {
      markWriteStarted();
      return response;
    });
    function Owner({ deny }: { deny: () => void }) {
      study = useSentenceStudy(initialContent, {
        binding,
        onPermissionDenied: deny,
      });
      return null;
    }
    function Harness() {
      const [denied, setDenied] = React.useState(false);
      const deny = React.useCallback(() => {
        setDenied(true);
        markDenied();
      }, []);
      return denied ? null : <Owner deny={deny} />;
    }
    try {
      await act(async () => {
        create(<Harness />);
      });
      expect(study.view).toBe("STUDYING");
      expect(study.currentIndex).toBe(1);
      await act(async () => {
        const answer = study.handleClear();
        await writeStarted;
        expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);
        expect(
          contentProgressApi.putProgress.mock.calls[0][0].anchor.index,
        ).toBe(2);
        // Cursor 2 is already durable. Now deliver the old committed frame's
        // passive effects before the answer render or denial can commit.
        expect(
          (
            await readReadingProgressOutbox(
              storage,
              binding,
              "epub",
              initialContent.core.id,
            )
          )?.request.anchor.index,
        ).toBe(2);
        for (const callback of passiveCursorCommit.callbacks.splice(0))
          callback();
        rejectWrite({ status: 403 });
        await answer;
        await denied;
      });
      const pending = await readReadingProgressOutbox(
        storage,
        binding,
        "epub",
        initialContent.core.id,
      );
      expect(pending?.request.anchor.index).toBe(2);
      expect(
        JSON.parse(
          storageRows.get(binding.pendingKey("epub", initialContent.core.id))!,
        ).anchor.index,
      ).toBe(2);
      expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);
    } finally {
      passiveCursorCommit.held = false;
      passiveCursorCommit.callbacks.length = 0;
      rejectWrite({ status: 403 });
    }
  });

  it("uses the canonical plain-text identity for learning, activity and durable progress", async () => {
    const id = "plain_text:local-note:0";
    initialContent.core = {
      ...initialContent.core,
      id,
      source_type: "plain_text",
    };
    initialContent.article = {
      ...initialContent.article,
      id,
      source_type: "plain_text",
    };
    initialContent.progress = { ...initialContent.progress, source_id: id };
    contentProgressApi.putProgress.mockImplementation(async (request) => ({
      ...request,
      updated_at: null,
    }));
    let study!: ReturnType<typeof useSentenceStudy>;
    function Harness() {
      study = useTestStudy();
      return null;
    }
    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    await act(async () => {
      await study.handleClear();
      await flushPromises();
    });
    expect(sentenceStudyApi.recordLearning).toHaveBeenCalledWith(
      expect.objectContaining({ source_type: "plain_text", source_id: id }),
    );
    expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
      expect.objectContaining({ source_type: "plain_text", source_id: id }),
      { signal: expect.any(AbortSignal) },
    );
    expect(contentProgressApi.postActivity).toHaveBeenCalledWith(
      expect.objectContaining({ source_type: "plain_text", source_id: id }),
      { signal: expect.any(AbortSignal) },
    );
  });

  it("reopens final sentence anchors as completed", async () => {
    setContentProgress({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 2 },
      updated_at: "2026-01-01T00:00:00Z",
    });
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useTestStudy();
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
      { signal: expect.any(AbortSignal) },
    );
  });

  it("uses the structured sentence array when a confirmed core has no paragraph blocks", async () => {
    const sentences = ["One.", "Two.", "Three."].map((text, index) => ({
      text,
      index,
    }));
    initialContent.core = { ...initialContent.core, blocks: [], sentences };
    initialContent.article = {
      ...initialContent.article,
      blocks: [],
      sentences,
    };
    let study!: ReturnType<typeof useSentenceStudy>;
    function Harness() {
      study = useTestStudy();
      return null;
    }
    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    expect(study.currentSentence.text).toBe("Two.");
    expect(study.totalSentences).toBe(3);
  });

  it("does not resume from legacy sentence-study current_index without content progress", async () => {
    setProgress({
      studied_count: 3,
      current_index: 2,
      clear_count: 3,
      unclear_count: 0,
    });
    setContentProgress({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: null,
      updated_at: null,
    });
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useTestStudy();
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
    setContentProgress({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 1 },
      updated_at: "2026-01-01T00:00:00Z",
    });
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useTestStudy();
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
    expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
      {
        source_type: "epub",
        source_id: "epub:book:1",
        anchor: { kind: "sentence", index: 2 },
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(contentProgressApi.postActivity).toHaveBeenCalledWith(
      {
        source_type: "epub",
        source_id: "epub:book:1",
        mode: "sentence_study",
        local_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        active_seconds_delta: 4,
      },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("persists Sentence Review evidence as soon as a study word is queried", async () => {
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useTestStudy();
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
      content_revision: "a".repeat(64),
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
      study = useTestStudy();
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
      study = useTestStudy();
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
      content_revision: "a".repeat(64),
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
      study = useTestStudy();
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
    expect(study.simplifiedText).toBeNull();
    expect(study.simplificationErrorDescriptor).toEqual({
      id: "learning:sentenceStudy.errors.reviewItemNotSavedMessage",
    });
  });

  it("records an assisted got-it response without misclassifying it as clear", async () => {
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useTestStudy();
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
      study = useTestStudy();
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
    setArticle({
      ...article,
      full_text: "First sentence has words. Next.",
      sentence_count: 2,
      blocks: [
        {
          type: "paragraph",
          white_space: "normal",
          sentences: ["First sentence has words.", "Next."],
        },
      ],
    });
    setContentProgress({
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
      study = useTestStudy();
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
    setContentProgress({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 1 },
      updated_at: "2026-01-01T00:00:00Z",
    });
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useTestStudy();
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

    expect(contentProgressApi.putProgress).not.toHaveBeenCalled();
    expect(
      [...storageRows.values()].map((row) => JSON.parse(row).anchor),
    ).toContainEqual({ kind: "sentence", index: 1 });
    expect(contentProgressApi.postActivity).toHaveBeenCalledWith(
      {
        source_type: "epub",
        source_id: "epub:book:1",
        mode: "sentence_study",
        local_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        active_seconds_delta: 300,
      },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("flushes current progress and best-effort activity when the app backgrounds", async () => {
    contentProgressApi.postActivity.mockRejectedValueOnce(new Error("offline"));
    let study!: ReturnType<typeof useSentenceStudy>;

    function Harness() {
      study = useTestStudy();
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

    expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
      {
        source_type: "epub",
        source_id: "epub:book:1",
        anchor: { kind: "sentence", index: 1 },
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(contentProgressApi.postActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        source_type: "epub",
        source_id: "epub:book:1",
        mode: "sentence_study",
        active_seconds_delta: 12,
      }),
      { signal: expect.any(AbortSignal) },
    );
    expect(study.view).toBe("STUDYING");
  });
});

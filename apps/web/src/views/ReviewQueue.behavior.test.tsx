import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ReviewQueue from "./ReviewQueue";

const mocks = vi.hoisted(() => ({
  wordInspector: vi.fn((_props: Record<string, unknown>) => null),
  reviewQueueOptions: [] as Array<{
    onAnswerAccepted?: (event: Record<string, unknown>) => void;
  }>,
  trackEvent: vi.fn(),
  emitLearningContextEvent: vi.fn(),
  openLookup: vi.fn(),
  activityOptions: [] as Array<Record<string, unknown>>,
}));

vi.mock("react-router-dom", () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock("@lumoralingo/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/shared")>()),
  createFocusedSentenceLearningContextSurface: vi.fn(() => null),
  useCollocationLoader: () => ({
    getCollocations: vi.fn(() => []),
    loadCollocations: vi.fn(),
  }),
  useReviewQueue: (options: {
    onAnswerAccepted?: (event: Record<string, unknown>) => void;
  }) => {
    mocks.reviewQueueOptions.push(options);
    return {
      queue: [
        {
          id: 42,
          sentence_text: "The answer is opaque.",
          source_id: "epub:book:4",
          source_type: "epub",
        },
      ],
      loading: false,
      currentItem: {
        id: 42,
        sentence_text: "The answer is opaque.",
        source_id: "epub:book:4",
        source_type: "epub",
      },
      currentIndex: 0,
      isSubmitting: false,
      selectedAction: null,
      submissionError: null,
      refreshQueue: vi.fn(),
      startRandomReview: vi.fn(),
      handleAction: vi.fn(),
      handleNext: vi.fn(),
      ensureForgotBeforeAnswerHelp: vi.fn(async () => true),
      showContext: false,
      contextData: null,
      loadingContext: false,
      toggleContext: vi.fn(),
      showHelpPanel: false,
      helpContent: "",
      helpStage: 1,
      isLoadingHelp: false,
      handleForgot: vi.fn(),
      handleHelpResponse: vi.fn(),
      handleSkipHelp: vi.fn(),
      retryHelp: vi.fn(),
    };
  },
}));

vi.mock("../hooks/useReviewActivityTracker", () => ({
  useReviewActivityTracker: (options: Record<string, unknown>) => {
    mocks.activityOptions.push(options);
    return { recordInteraction: vi.fn() };
  },
}));

vi.mock("../hooks/useWordExplainer", () => ({
  useWordExplainer: () => ({
    selectedWord: "opaque",
    inspectorData: null,
    isInspecting: false,
    contextExplanation: "Difficult to understand.",
    isExplaining: false,
    isPhrase: false,
    explainStyle: "default",
    contextualLookupSession: null,
    conversation: undefined,
    openLookup: mocks.openLookup,
    closeInspector: vi.fn(),
    changeExplainStyle: vi.fn(),
    generatedImage: null,
    isGeneratingImage: false,
    imagePrompt: null,
    generateImage: vi.fn(),
  }),
}));

vi.mock("../components/reading/WordInspector", () => ({
  default: mocks.wordInspector,
}));

vi.mock("../components/ui", () => ({
  useToast: () => ({ addToast: vi.fn() }),
}));

vi.mock("../components/layout/AppTopNav", () => ({ default: () => null }));
vi.mock("./ReviewQueueSurface", () => ({ ReviewQueueSurface: () => null }));
vi.mock("./reviewWorkspace/ReviewWorkspaceHeader", () => ({
  ReviewWorkspaceHeader: () => null,
}));

vi.mock("../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: { autoPronounce: false, collocationDisplayLevel: "core" },
    },
  }),
}));

vi.mock("../context/PodcastContext", () => ({
  usePodcast: () => ({ currentEpisode: null }),
}));

vi.mock("../utils/ttsAudio", () => ({
  TtsPlaybackSession: class MockTtsPlaybackSession {
    play = vi.fn(async () => undefined);
    stop = vi.fn();
  },
}));

vi.mock("../utils/learningContext", () => ({
  emitLearningContextEvent: mocks.emitLearningContextEvent,
  useLearningContextSource: vi.fn(),
}));

vi.mock("../utils/analyticsTracker", () => ({
  trackEvent: mocks.trackEvent,
}));

describe("ReviewQueue dictionary lookup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reviewQueueOptions.length = 0;
    mocks.activityOptions.length = 0;
  });

  it("marks v2 answers as non-timing telemetry", () => {
    render(<ReviewQueue />);

    expect(mocks.activityOptions.at(-1)).toEqual({
      item: {
        reviewKind: "sentence",
        reviewItemId: "42",
        reviewMode: "due",
        sourceType: "epub",
        sourceId: "epub:book:4",
      },
    });

    const onAnswerAccepted = mocks.reviewQueueOptions.at(-1)?.onAnswerAccepted;
    expect(onAnswerAccepted).toBeTypeOf("function");
    onAnswerAccepted?.({
      kind: "answer",
      action: "remembered",
      durationMs: 4_200,
      result: {
        item_id: 42,
        rating: "Good",
        transition_id: 9,
      },
    });

    expect(mocks.trackEvent).toHaveBeenCalledWith({
      event_name: "review_submit",
      module: "review",
      action: "remembered",
      source_type: "review",
      content_id: "42",
      event_version: 2,
      attributes: {
        rating: "Good",
        transition_id: 9,
        answer_latency_ms: 4_200,
        timing_authority: "review_active_v2",
      },
    });
    expect(mocks.trackEvent.mock.calls[0]?.[0]).not.toHaveProperty(
      "duration_ms",
    );
    expect(mocks.emitLearningContextEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "review.answer_submitted.v1",
        domain: "review",
        sourceId: "web:sentence-review",
        payload: expect.objectContaining({
          reviewItemId: "42",
          action: "remembered",
          kind: "answer",
          durationMs: 4_200,
        }),
      }),
    );
  });

  it("hides vocabulary mutation actions while reviewing", () => {
    render(<ReviewQueue />);

    expect(mocks.wordInspector).toHaveBeenCalled();
    const props = mocks.wordInspector.mock.calls.at(-1)?.[0];
    expect(props?.showVocabularyActions).toBe(false);
  });

  it("publishes a Review lookup only when the lookup is accepted", async () => {
    render(<ReviewQueue />);

    const props = mocks.wordInspector.mock.calls.at(-1)?.[0];
    const onLookupTerm = props?.onLookupTerm as
      | ((term: string) => void)
      | undefined;
    expect(onLookupTerm).toBeTypeOf("function");
    onLookupTerm?.("opaque");

    await waitFor(() => {
      expect(mocks.emitLearningContextEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "review.lookup.v1",
          domain: "review",
          payload: expect.objectContaining({
            reviewItemId: "42",
            term: "opaque",
          }),
        }),
      );
    });
    expect(mocks.openLookup).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "opaque",
        sceneKind: "review",
      }),
    );
  });
});

import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ReviewQueue from "./ReviewQueue";

const mocks = vi.hoisted(() => ({
  wordInspector: vi.fn((_props: Record<string, unknown>) => null),
  reviewQueueOptions: [] as Array<{
    onAnswerAccepted?: (event: Record<string, unknown>) => void;
  }>,
  trackEvent: vi.fn(),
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
      queue: [{ id: 42, sentence_text: "The answer is opaque." }],
      loading: false,
      currentItem: { id: 42, sentence_text: "The answer is opaque." },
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
  useReviewActivityTracker: () => ({ recordInteraction: vi.fn() }),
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
    openLookup: vi.fn(),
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
  useLearningContextSource: vi.fn(),
}));

vi.mock("../utils/analyticsTracker", () => ({
  trackEvent: mocks.trackEvent,
}));

describe("ReviewQueue dictionary lookup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reviewQueueOptions.length = 0;
  });

  it("marks v2 answers as non-timing telemetry", () => {
    render(<ReviewQueue />);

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
  });

  it("hides vocabulary mutation actions while reviewing", () => {
    render(<ReviewQueue />);

    expect(mocks.wordInspector).toHaveBeenCalled();
    const props = mocks.wordInspector.mock.calls.at(-1)?.[0];
    expect(props?.showVocabularyActions).toBe(false);
  });
});

import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import ReviewScreen from "./ReviewScreen";

const reviewScreenMocks = vi.hoisted(() => ({
  canGoBack: vi.fn(),
  back: vi.fn(),
  replace: vi.fn(),
  openLookup: vi.fn(),
  closeInspector: vi.fn(),
  changeExplainStyle: vi.fn(),
  generateImage: vi.fn(),
  handleAnswer: vi.fn(),
  handleNext: vi.fn(),
  selectedAction: vi.fn(),
  submissionError: vi.fn(),
  contextError: vi.fn(),
  ensureForgotBeforeAnswerHelp: vi.fn(async () => true),
  refreshQueue: vi.fn(),
  startRandomReview: vi.fn(),
  toggleContext: vi.fn(),
  handleForgot: vi.fn(),
  handleHelpResponse: vi.fn(),
  handleSkipHelp: vi.fn(),
  helpState: { showHelpPanel: false, helpContent: "", helpStage: 1 },
  recordReviewInteraction: vi.fn(),
  recordAudioPlayed: vi.fn(),
  recordSessionExit: vi.fn(),
  getCollocations: vi.fn(),
  loadCollocations: vi.fn(async () => undefined),
  reviewItem: {
    current: {
      id: 42,
      sentence_text: "This is a big deal.",
      highlighted_items: ["big deal"],
      is_first_review: false,
      source_title: "It Doesn't Have to Be Crazy at Work",
      chapter_title: "It's Crazy at Work",
      cover_url: "/api/content/asset?source_id=local-book:book:0&path=cover",
    },
  },
  DictionaryModal: vi.fn((_props: any) => null),
}));

vi.mock("expo-router", () => ({
  useFocusEffect: vi.fn(),
  useRouter: () => ({
    canGoBack: reviewScreenMocks.canGoBack,
    back: reviewScreenMocks.back,
    replace: reviewScreenMocks.replace,
  }),
}));

vi.mock("expo-image", () => ({
  Image: ({ source }: { source?: { uri?: string } }) =>
    React.createElement("Text", null, source?.uri || ""),
}));

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    ArrowLeft: Icon,
    ArrowRight: Icon,
    BookOpen: Icon,
    Brain: Icon,
    CheckCircle: Icon,
    Loader2: Icon,
    RefreshCw: Icon,
    RotateCcw: Icon,
    SkipForward: Icon,
    TextQuote: Icon,
    Volume2: Icon,
    X: Icon,
    Zap: Icon,
  };
});

vi.mock("@lumoralingo/store", () => ({
  useSettingsStore: () => ({
    autoPronounce: false,
    collocationDisplayLevel: "core",
  }),
}));

vi.mock("@lumoralingo/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/shared")>()),
  createFocusedSentenceActivityContribution: vi.fn((surface) => surface),
  useCollocationLoader: () => ({
    getCollocations: reviewScreenMocks.getCollocations,
    loadCollocations: reviewScreenMocks.loadCollocations,
  }),
}));

vi.mock("../../../hooks/useWordExplainer", () => ({
  useWordExplainer: () => ({
    selectedWord: "big deal",
    inspectorData: {
      word: "big deal",
      found: false,
      ldoce: { found: false },
      collins: { found: false },
    },
    isInspecting: false,
    isExplaining: false,
    contextExplanation: "It means something important in this sentence.",
    currentSentenceContext: "This is a big deal.",
    isPhrase: true,
    explainStyle: "default",
    generatedImage: null,
    isGeneratingImage: false,
    imagePrompt: null,
    contextualLookupSession: null,
    conversation: undefined,
    openLookup: reviewScreenMocks.openLookup,
    closeInspector: reviewScreenMocks.closeInspector,
    changeExplainStyle: reviewScreenMocks.changeExplainStyle,
    generateImage: reviewScreenMocks.generateImage,
  }),
}));

vi.mock("../../../components/DictionaryModal", () => ({
  DictionaryModal: reviewScreenMocks.DictionaryModal,
}));

vi.mock("../../../utils/ttsAudio", () => ({
  TtsPlaybackSession: class MockTtsPlaybackSession {
    play = vi.fn(async () => undefined);
    stop = vi.fn(async () => undefined);
  },
}));

vi.mock("../hooks/useMobileReviewQueue", () => ({
  useMobileReviewQueue: () => ({
    queue: [reviewScreenMocks.reviewItem.current],
    loading: false,
    currentItem: reviewScreenMocks.reviewItem.current,
    currentIndex: 0,
    stats: { due_items: 1 },
    handleAnswer: reviewScreenMocks.handleAnswer,
    handleNext: reviewScreenMocks.handleNext,
    selectedAction: reviewScreenMocks.selectedAction(),
    submissionError: reviewScreenMocks.submissionError(),
    ensureForgotBeforeAnswerHelp:
      reviewScreenMocks.ensureForgotBeforeAnswerHelp,
    refreshQueue: reviewScreenMocks.refreshQueue,
    startRandomReview: reviewScreenMocks.startRandomReview,
    isSubmitting: false,
    isRandomMode: false,
    reviewSessionId: "review-session-1",
    showContext: false,
    toggleContext: reviewScreenMocks.toggleContext,
    contextData: null,
    loadingContext: false,
    contextError: reviewScreenMocks.contextError(),
    ...reviewScreenMocks.helpState,
    isLoadingHelp: false,
    handleForgot: reviewScreenMocks.handleForgot,
    handleHelpResponse: reviewScreenMocks.handleHelpResponse,
    handleSkipHelp: reviewScreenMocks.handleSkipHelp,
    recordReviewInteraction: reviewScreenMocks.recordReviewInteraction,
    recordAudioPlayed: reviewScreenMocks.recordAudioPlayed,
    recordSessionExit: reviewScreenMocks.recordSessionExit,
  }),
}));

describe("ReviewScreen highlight lookup", () => {
  beforeEach(() => {
    Object.values(reviewScreenMocks).forEach((mock) => {
      if (typeof (mock as { mockClear?: unknown }).mockClear === "function") {
        (mock as { mockClear: () => void }).mockClear();
      }
    });
    reviewScreenMocks.canGoBack.mockReturnValue(false);
    reviewScreenMocks.selectedAction.mockReturnValue(null);
    reviewScreenMocks.submissionError.mockReturnValue(null);
    reviewScreenMocks.contextError.mockReturnValue(false);
    reviewScreenMocks.getCollocations.mockReturnValue([]);
    reviewScreenMocks.helpState = {
      showHelpPanel: false,
      helpContent: "",
      helpStage: 1,
    };
    reviewScreenMocks.reviewItem.current = {
      id: 42,
      sentence_text: "This is a big deal.",
      highlighted_items: ["big deal"],
      is_first_review: false,
      source_title: "It Doesn't Have to Be Crazy at Work",
      chapter_title: "It's Crazy at Work",
      cover_url: "/api/content/asset?source_id=local-book:book:0&path=cover",
    };
  });

  it("binds successful ratings to save-and-advance without a Next step", () => {
    renderWithProviders(<ReviewScreen />);
    fireEvent.press(screen.getByLabelText("Remembered"));
    fireEvent.press(screen.getByLabelText("Easy"));
    expect(reviewScreenMocks.handleAnswer.mock.calls).toEqual([
      ["remembered"],
      ["easy"],
    ]);
    expect(screen.queryByLabelText("Next")).toBeNull();
    expect(reviewScreenMocks.handleNext).not.toHaveBeenCalled();
  });

  it("passes the final assistance stage and preserves all review commands", () => {
    reviewScreenMocks.helpState = {
      showHelpPanel: true,
      helpContent: "A useful explanation.",
      helpStage: 4,
    };
    renderWithProviders(<ReviewScreen />);
    expect(screen.getByText("Stage 4/4")).toBeTruthy();
    expect(screen.getByText("Next")).toBeTruthy();
    expect(screen.queryByText("Next Stage")).toBeNull();
    fireEvent.press(screen.getByLabelText("Still Unclear"));
    fireEvent.press(screen.getByLabelText("I Understand Now"));
    fireEvent.press(screen.getByLabelText("Skip for now"));
    expect(reviewScreenMocks.handleHelpResponse.mock.calls).toEqual([
      [false],
      [true],
    ]);
    expect(reviewScreenMocks.handleSkipHelp).toHaveBeenCalledOnce();
  });

  it("persists Forgot before opening a selected phrase lookup", async () => {
    renderWithProviders(<ReviewScreen />);

    expect(
      screen.getByText("It Doesn't Have to Be Crazy at Work"),
    ).toBeTruthy();
    expect(screen.getByText("It's Crazy at Work")).toBeTruthy();
    expect(
      screen.queryByText(
        "/api/content/asset?source_id=local-book:book:0&path=cover",
      ),
    ).toBeNull();

    fireEvent.press(screen.getByText("big"));

    await waitFor(() => {
      expect(
        reviewScreenMocks.ensureForgotBeforeAnswerHelp,
      ).toHaveBeenCalledWith("lookup");
      expect(reviewScreenMocks.openLookup).toHaveBeenCalledWith({
        text: "big deal",
        sentence: "This is a big deal.",
        sceneKind: "review",
        source: {
          sourceType: "review",
          resourceId: "42",
          sourceId: "review:42",
          sourceTitle: "It Doesn't Have to Be Crazy at Work",
          chapterTitle: "It's Crazy at Work",
        },
        location: { sentenceIndex: 0 },
        contextWindow: [{ text: "This is a big deal.", index: 0 }],
      });
    });
    expect(
      reviewScreenMocks.DictionaryModal.mock.calls.some(([props]) => {
        return (
          props.visible === true &&
          props.selectedWord === "big deal" &&
          props.isInspecting === false &&
          props.showVocabularyActions === false &&
          props.onUserActivity === reviewScreenMocks.recordReviewInteraction
        );
      }),
    ).toBe(true);
  });

  it("loads current-level collocations and makes the rendered phrase queryable", async () => {
    reviewScreenMocks.reviewItem.current = {
      ...reviewScreenMocks.reviewItem.current,
      sentence_text: "This is a big deal in plain sight.",
    };
    reviewScreenMocks.getCollocations.mockReturnValue([
      {
        text: "This is",
        key_word: "this",
        start_word_idx: 0,
        end_word_idx: 1,
        difficulty: 1,
      },
      {
        text: "in plain sight",
        key_word: "sight",
        start_word_idx: 5,
        end_word_idx: 7,
        difficulty: 2,
      },
    ]);

    renderWithProviders(<ReviewScreen />);

    await waitFor(() => {
      expect(reviewScreenMocks.loadCollocations).toHaveBeenCalledWith([
        "This is a big deal in plain sight.",
      ]);
    });

    fireEvent.press(screen.getByText("This"));
    expect(
      reviewScreenMocks.ensureForgotBeforeAnswerHelp,
    ).not.toHaveBeenCalled();
    expect(reviewScreenMocks.openLookup).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText("plain"));

    await waitFor(() => {
      expect(reviewScreenMocks.openLookup).toHaveBeenCalledWith({
        text: "in plain sight",
        sentence: "This is a big deal in plain sight.",
        sceneKind: "review",
        source: {
          sourceType: "review",
          resourceId: "42",
          sourceId: "review:42",
          sourceTitle: "It Doesn't Have to Be Crazy at Work",
          chapterTitle: "It's Crazy at Work",
        },
        location: { sentenceIndex: 0 },
        contextWindow: [
          { text: "This is a big deal in plain sight.", index: 0 },
        ],
      });
    });
  });

  it("rechecks the Forgot gate when lookup follows an accepted success", async () => {
    reviewScreenMocks.selectedAction.mockReturnValue("remembered");
    renderWithProviders(<ReviewScreen />);

    fireEvent.press(screen.getByText("deal"));

    await waitFor(() => {
      expect(
        reviewScreenMocks.ensureForgotBeforeAnswerHelp,
      ).toHaveBeenCalledWith("lookup");
      expect(reviewScreenMocks.openLookup).toHaveBeenCalledOnce();
    });
  });

  it("retries context loading without changing the review answer", () => {
    reviewScreenMocks.contextError.mockReturnValue(true);
    renderWithProviders(<ReviewScreen />);
    expect(
      screen.getByText(
        "We couldn't load the surrounding sentences. Try again.",
      ),
    ).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Try again"));
    expect(reviewScreenMocks.toggleContext).toHaveBeenCalledOnce();
    expect(reviewScreenMocks.handleAnswer).not.toHaveBeenCalled();
  });

  it("shows a retryable message when an answer submission fails", () => {
    reviewScreenMocks.submissionError.mockReturnValue(new Error("failed"));

    renderWithProviders(<ReviewScreen />);

    expect(
      screen.getByText("Review action failed. Please try again."),
    ).toBeTruthy();
  });

  it("does not submit Remembered after Forgot has been locked", () => {
    reviewScreenMocks.selectedAction.mockReturnValue("forgot");
    renderWithProviders(<ReviewScreen />);

    fireEvent.press(screen.getByText("Remembered"));

    expect(reviewScreenMocks.handleAnswer).not.toHaveBeenCalled();
  });
});

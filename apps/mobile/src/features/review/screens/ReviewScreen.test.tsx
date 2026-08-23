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
  handleAction: vi.fn(),
  handleNext: vi.fn(),
  selectedAction: vi.fn(),
  submissionError: vi.fn(),
  ensureForgotBeforeAnswerHelp: vi.fn(async () => true),
  refreshQueue: vi.fn(),
  startRandomReview: vi.fn(),
  toggleContext: vi.fn(),
  handleForgot: vi.fn(),
  handleHelpResponse: vi.fn(),
  handleSkipHelp: vi.fn(),
  recordReviewInteraction: vi.fn(),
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
    BookOpen: Icon,
    Brain: Icon,
    CheckCircle: Icon,
    Loader2: Icon,
    RefreshCw: Icon,
    RotateCcw: Icon,
    SkipForward: Icon,
    Sparkles: Icon,
    Volume2: Icon,
    X: Icon,
    Zap: Icon,
  };
});

vi.mock("@lumoralingo/store", () => ({
  useSettingsStore: () => ({ autoPronounce: false }),
}));

vi.mock("@lumoralingo/shared", () => ({
  createFocusedSentenceLearningContextSurface: vi.fn((surface) => surface),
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
    queue: [
      {
        id: 42,
        sentence_text: "This is a big deal.",
        highlighted_items: ["big deal"],
        is_first_review: false,
        source_title: "It Doesn't Have to Be Crazy at Work",
        chapter_title: "It's Crazy at Work",
        cover_url: "/api/content/asset?source_id=local-book:book:0&path=cover",
      },
    ],
    loading: false,
    currentItem: {
      id: 42,
      sentence_text: "This is a big deal.",
      highlighted_items: ["big deal"],
      is_first_review: false,
      source_title: "It Doesn't Have to Be Crazy at Work",
      chapter_title: "It's Crazy at Work",
      cover_url: "/api/content/asset?source_id=local-book:book:0&path=cover",
    },
    currentIndex: 0,
    stats: { due_items: 1 },
    handleAction: reviewScreenMocks.handleAction,
    handleNext: reviewScreenMocks.handleNext,
    selectedAction: reviewScreenMocks.selectedAction(),
    submissionError: reviewScreenMocks.submissionError(),
    ensureForgotBeforeAnswerHelp:
      reviewScreenMocks.ensureForgotBeforeAnswerHelp,
    refreshQueue: reviewScreenMocks.refreshQueue,
    startRandomReview: reviewScreenMocks.startRandomReview,
    isSubmitting: false,
    showContext: false,
    toggleContext: reviewScreenMocks.toggleContext,
    contextData: null,
    loadingContext: false,
    showHelpPanel: false,
    helpContent: "",
    helpStage: 1,
    isLoadingHelp: false,
    handleForgot: reviewScreenMocks.handleForgot,
    handleHelpResponse: reviewScreenMocks.handleHelpResponse,
    handleSkipHelp: reviewScreenMocks.handleSkipHelp,
    recordReviewInteraction: reviewScreenMocks.recordReviewInteraction,
  }),
}));

describe("ReviewScreen highlight lookup", () => {
  beforeEach(() => {
    Object.values(reviewScreenMocks).forEach((mock) => mock.mockClear());
    reviewScreenMocks.canGoBack.mockReturnValue(false);
    reviewScreenMocks.selectedAction.mockReturnValue(null);
    reviewScreenMocks.submissionError.mockReturnValue(null);
  });

  it("persists Forgot before opening a selected phrase lookup", async () => {
    renderWithProviders(<ReviewScreen />);

    expect(
      screen.getByText("It Doesn't Have to Be Crazy at Work"),
    ).toBeTruthy();
    expect(screen.getByText("It's Crazy at Work")).toBeTruthy();
    expect(
      screen.getByText(
        "/api/content/asset?source_id=local-book:book:0&path=cover",
      ),
    ).toBeTruthy();

    fireEvent.press(screen.getByText("big deal"));

    await waitFor(() => {
      expect(
        reviewScreenMocks.ensureForgotBeforeAnswerHelp,
      ).toHaveBeenCalledOnce();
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

  it("rechecks the Forgot gate when lookup follows an accepted success", async () => {
    reviewScreenMocks.selectedAction.mockReturnValue("remembered");
    renderWithProviders(<ReviewScreen />);

    fireEvent.press(screen.getByText("big deal"));

    await waitFor(() => {
      expect(
        reviewScreenMocks.ensureForgotBeforeAnswerHelp,
      ).toHaveBeenCalledOnce();
      expect(reviewScreenMocks.openLookup).toHaveBeenCalledOnce();
    });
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

    expect(reviewScreenMocks.handleAction).not.toHaveBeenCalled();
  });
});

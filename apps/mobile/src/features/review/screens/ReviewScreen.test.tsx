import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import ReviewScreen from "./ReviewScreen";

const reviewScreenMocks = vi.hoisted(() => ({
  canGoBack: vi.fn(),
  back: vi.fn(),
  replace: vi.fn(),
  handleWordClick: vi.fn(),
  closeInspector: vi.fn(),
  changeExplainStyle: vi.fn(),
  generateImage: vi.fn(),
  handleRating: vi.fn(),
  handleUndoRedo: vi.fn(),
  refreshQueue: vi.fn(),
  startRandomReview: vi.fn(),
  toggleContext: vi.fn(),
  handleForgot: vi.fn(),
  handleHelpResponse: vi.fn(),
  handleSkipHelp: vi.fn(),
  DictionaryModal: vi.fn((_props: any) => null),
}));

vi.mock("expo-router", () => ({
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
    handleWordClick: reviewScreenMocks.handleWordClick,
    closeInspector: reviewScreenMocks.closeInspector,
    changeExplainStyle: reviewScreenMocks.changeExplainStyle,
    generateImage: reviewScreenMocks.generateImage,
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
    handleWordClick: reviewScreenMocks.handleWordClick,
    closeInspector: reviewScreenMocks.closeInspector,
    changeExplainStyle: reviewScreenMocks.changeExplainStyle,
    generateImage: reviewScreenMocks.generateImage,
  }),
}));

vi.mock("../../../components/DictionaryModal", () => ({
  DictionaryModal: reviewScreenMocks.DictionaryModal,
}));

vi.mock("../../../utils/ttsAudio", () => ({
  playAuthenticatedTts: vi.fn(),
  stopTtsPlayback: vi.fn(),
}));

vi.mock("../hooks/useMobileReviewQueue", () => ({
  useMobileReviewQueue: () => ({
    queue: [
      {
        id: 42,
        sentence_text: "This is a big deal.",
        highlighted_items: ["big deal"],
        repetition: 1,
        interval_days: 3,
        source_title: "It Doesn't Have to Be Crazy at Work",
        chapter_title: "It's Crazy at Work",
        thumbnail_url:
          "/api/content/asset?source_id=local-book:book:0&path=cover-thumb",
      },
    ],
    loading: false,
    currentItem: {
      id: 42,
      sentence_text: "This is a big deal.",
      highlighted_items: ["big deal"],
      repetition: 1,
      interval_days: 3,
      source_title: "It Doesn't Have to Be Crazy at Work",
      chapter_title: "It's Crazy at Work",
      thumbnail_url:
        "/api/content/asset?source_id=local-book:book:0&path=cover-thumb",
    },
    currentIndex: 0,
    stats: { due_items: 1 },
    handleRating: reviewScreenMocks.handleRating,
    handleUndoRedo: reviewScreenMocks.handleUndoRedo,
    undoState: null,
    refreshQueue: reviewScreenMocks.refreshQueue,
    startRandomReview: reviewScreenMocks.startRandomReview,
    isRandomMode: false,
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
  }),
}));

describe("ReviewScreen highlight lookup", () => {
  beforeEach(() => {
    Object.values(reviewScreenMocks).forEach((mock) => mock.mockClear());
    reviewScreenMocks.canGoBack.mockReturnValue(false);
  });

  it("keeps the dictionary modal open for a selected phrase after lookup finishes", () => {
    renderWithProviders(<ReviewScreen />);

    expect(screen.getByText("It Doesn't Have to Be Crazy at Work")).toBeTruthy();
    expect(screen.getByText("It's Crazy at Work")).toBeTruthy();
    expect(
      screen.getByText(
        "/api/content/asset?source_id=local-book:book:0&path=cover-thumb",
      ),
    ).toBeTruthy();

    fireEvent.press(screen.getByText("big deal"));

    expect(reviewScreenMocks.handleWordClick).toHaveBeenCalledWith(
      "big deal",
      "This is a big deal.",
    );
    expect(
      reviewScreenMocks.DictionaryModal.mock.calls.some(([props]) => {
        return (
          props.visible === true &&
          props.selectedWord === "big deal" &&
          props.isInspecting === false
        );
      }),
    ).toBe(true);
  });
});

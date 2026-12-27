import React from "react";
import { ActivityIndicator, StyleSheet } from "react-native";
import { Image } from "expo-image";
import {
  fireEvent,
  render,
  screen,
  userEvent,
} from "@testing-library/react-native";
import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";
import { defaultMobileTheme } from "../../../theme/mobileTheme";
import { SentenceReviewHeader } from "./SentenceReviewHeader";

import {
  NativeHighlightedSentence,
  SentenceReviewActions,
  SentenceReviewCard,
  SentenceReviewEmptyState,
  SentenceReviewHelpPanel,
  sentenceReviewStyles,
} from "./SentenceReviewParts";

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  const { createElement: renderNative } = require("react");
  const { View } = require("react-native");
  return {
    ArrowRight: Icon,
    ArrowLeft: Icon,
    BookOpen: Icon,
    CheckCircle: () =>
      renderNative(View, { testID: "review-complete-checkmark" }),
    RefreshCw: Icon,
    RotateCcw: Icon,
    SkipForward: Icon,
    TextQuote: Icon,
    Volume2: Icon,
    Zap: Icon,
  };
});

jest.mock("expo-image", () => ({ Image: "Image" }));

describe("SentenceReviewParts", () => {
  it("keeps card and pending progress beside the header back action", () => {
    const onBack = jest.fn();
    render(
      <SentenceReviewHeader
        currentIndex={2}
        queueLength={20}
        onBack={onBack}
      />,
    );
    expect(
      screen.getByRole("header", { name: "Sentence Review" }),
    ).toBeTruthy();
    expect(screen.getByText("Card 3 / 20")).toBeTruthy();
    expect(screen.getByText("Pending 18")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Back to review hub" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("renders AI assistance as formatted Markdown", () => {
    render(
      <SentenceReviewHelpPanel
        helpContent="## Context clue"
        helpStage={2}
        isLoadingHelp={false}
      />,
    );

    expect(screen.getByText("AI analysis")).toBeTruthy();
    expect(screen.getByText("Stage 2/4")).toBeTruthy();
    expect(screen.getByText("Context clue")).toBeTruthy();
    expect(screen.queryByText("## Context clue")).toBeNull();
  });

  it.each([1, 2, 3, 4])(
    "exposes stage %i through the neutral dock progress",
    (stage) => {
      render(
        <SentenceReviewHelpPanel
          helpContent="**Helpful** explanation"
          helpStage={stage}
          isLoadingHelp={false}
        />,
      );
      expect(
        screen.getByRole("progressbar").props.accessibilityValue,
      ).toMatchObject({ min: 1, max: 4, now: stage });
      expect(screen.getByText("AI analysis")).toHaveStyle({
        fontSize: 12,
        lineHeight: 18,
        fontWeight: "400",
        color: defaultMobileTheme.colors.text.muted,
      });
      expect(
        StyleSheet.flatten(
          screen.getByTestId("sentence-review-help-dock").props.style,
        ),
      ).toMatchObject({ borderTopStartRadius: 26, padding: 20 });
    },
  );

  it("shows a loading state and keeps streamed Markdown visible", () => {
    const view = render(
      <SentenceReviewHelpPanel helpContent="" helpStage={1} isLoadingHelp />,
    );
    expect(view.UNSAFE_getByType(ActivityIndicator)).toBeTruthy();
    view.rerender(
      <SentenceReviewHelpPanel
        helpContent="**Partial** explanation"
        helpStage={1}
        isLoadingHelp
      />,
    );
    expect(screen.getByText("Partial", { exact: false })).toBeTruthy();
    expect(view.UNSAFE_queryByType(ActivityIndicator)).toBeNull();
  });

  it("preserves assistance commands, the final-stage label, and submitting guards", () => {
    const onHelpResponse = jest.fn();
    const onSkipHelp = jest.fn();
    const props = {
      showHelpPanel: true,
      helpStage: 4,
      selectedAction: "forgot" as const,
      isSubmitting: false,
      onForgot: jest.fn(),
      onRemembered: jest.fn(),
      onEasy: jest.fn(),
      onNext: jest.fn(),
      onHelpResponse,
      onSkipHelp,
    };
    const view = render(<SentenceReviewActions {...props} />);
    expect(screen.getByText("Next")).toBeTruthy();
    expect(screen.queryByText("Next Stage")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Still Unclear" }));
    fireEvent.press(screen.getByRole("button", { name: "I Understand Now" }));
    fireEvent.press(screen.getByRole("button", { name: "Skip for now" }));
    expect(onHelpResponse.mock.calls).toEqual([[false], [true]]);
    expect(onSkipHelp).toHaveBeenCalledTimes(1);
    view.rerender(<SentenceReviewActions {...props} isSubmitting />);
    for (const name of ["Still Unclear", "I Understand Now", "Skip for now"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeDisabled();
      fireEvent.press(button);
    }
    expect(onHelpResponse).toHaveBeenCalledTimes(2);
    expect(onSkipHelp).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "keeps icon-only tools accessible and actionable (assistance: %s)",
    (showHelpPanel) => {
      const onWordClick = jest.fn(),
        onPlayAudio = jest.fn(),
        onToggleContext = jest.fn(),
        onRefresh = jest.fn();
      render(
        <SentenceReviewCard
          currentItem={{
            sentence_text: "Opaque plans take shape.",
            highlighted_items: ["opaque"],
            source_title: "Clear thinking",
            is_first_review: false,
          }}
          showContext
          contextData={{
            previous_sentence: "A previous thought.",
            target_sentence: "Opaque plans take shape.",
            next_sentence: "A next thought.",
          }}
          showHelpPanel={showHelpPanel}
          helpContent="A useful explanation."
          helpStage={3}
          isLoadingHelp={false}
          onWordClick={onWordClick}
          onPlayAudio={onPlayAudio}
          onToggleContext={onToggleContext}
          onRefresh={onRefresh}
        />,
      );
      fireEvent.press(screen.getByLabelText("Play sentence audio"));
      fireEvent.press(screen.getByLabelText("Show or hide sentence context"));
      fireEvent.press(screen.getByLabelText("Refresh queue"));
      fireEvent.press(screen.getByText("Opaque"));
      expect(onPlayAudio).toHaveBeenCalledWith("Opaque plans take shape.");
      expect(onToggleContext).toHaveBeenCalledTimes(1);
      expect(onRefresh).toHaveBeenCalledTimes(1);
      expect(onWordClick).toHaveBeenCalledWith(
        "opaque",
        "Opaque plans take shape.",
      );
      expect(screen.getByText("A previous thought.")).toBeTruthy();
      expect(screen.getByText("A next thought.")).toBeTruthy();
      expect(
        sentenceReviewStyles.light.assistanceSentenceFrame,
      ).not.toHaveProperty("minHeight");
      // A growing viewport anchors sibling actions. Its growing content group
      // centers short sentence/help together but remains scrollable when long.
      expect(sentenceReviewStyles.light.scroll).toMatchObject({
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
      });
      expect(sentenceReviewStyles.light.reviewScrollContent).toMatchObject({
        flexGrow: 1,
      });
      expect(sentenceReviewStyles.light.content).toMatchObject({
        flexGrow: 1,
        justifyContent: "center",
      });
      for (const label of [
        "Play sentence audio",
        "Show or hide sentence context",
        "Refresh queue",
      ]) {
        expect(screen.getByLabelText(label)).toHaveStyle({
          backgroundColor: "transparent",
          borderWidth: 0,
          height: 44,
          width: 44,
        });
      }
    },
  );

  it("centers short content without forcing long sentences into a fixed-height card", () => {
    expect(sentenceReviewStyles.light.content).toMatchObject({
      flexGrow: 1,
      justifyContent: "center",
    });
    expect(sentenceReviewStyles.light.card).not.toHaveProperty("height");
    expect(sentenceReviewStyles.light.card).not.toHaveProperty("minHeight");
    expect(sentenceReviewStyles.light.sentenceText).toMatchObject({
      writingDirection: "ltr",
      textAlign: "left",
    });
  });

  it("keeps ratings labeled, marks the accepted choice, and guards saving and Forgot", () => {
    const props = {
      showHelpPanel: false,
      selectedAction: null as "forgot" | "remembered" | "easy" | null,
      isSubmitting: false,
      onForgot: jest.fn(),
      onRemembered: jest.fn(),
      onEasy: jest.fn(),
      onNext: jest.fn(),
      onHelpResponse: jest.fn(),
      onSkipHelp: jest.fn(),
    };
    const view = render(<SentenceReviewActions {...props} />);
    for (const name of ["Forgot", "Remembered", "Easy"]) {
      const button = screen.getByRole("button", { name });
      expect(button.props.accessibilityState.selected).toBe(false);
      expect(button).toHaveStyle({
        minHeight: 72,
        borderRadius: 12,
        borderWidth: 1,
      });
      fireEvent.press(button);
    }
    expect(props.onForgot).toHaveBeenCalledTimes(1);
    expect(props.onRemembered).toHaveBeenCalledTimes(1);
    expect(props.onEasy).toHaveBeenCalledTimes(1);
    view.rerender(
      <SentenceReviewActions {...props} selectedAction="remembered" />,
    );
    expect(
      screen.getByRole("button", { name: "Remembered" }).props
        .accessibilityState.selected,
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    view.rerender(
      <SentenceReviewActions
        {...props}
        selectedAction="remembered"
        isSubmitting
      />,
    );
    for (const name of ["Forgot", "Remembered", "Easy"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeDisabled();
      expect(screen.getByText(name)).toBeTruthy();
      fireEvent.press(button);
    }
    expect(props.onRemembered).toHaveBeenCalledTimes(1);
    expect(props.onNext).not.toHaveBeenCalled();
    view.rerender(<SentenceReviewActions {...props} selectedAction="forgot" />);
    expect(screen.getByRole("button", { name: "Remembered" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Easy" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next" })).not.toBeDisabled();
    fireEvent.press(screen.getByRole("button", { name: "Next" }));
    expect(props.onNext).toHaveBeenCalledTimes(1);
    view.rerender(
      <SentenceReviewActions {...props} selectedAction="easy" advanceError />,
    );
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(screen.getByRole("button", { name: "Easy" })).toBeDisabled();
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(props.onNext).toHaveBeenCalledTimes(2);
    expect(props.onEasy).toHaveBeenCalledTimes(1);
  });

  it("keeps a clear exit and optional practice actions in the empty state", () => {
    const onBack = jest.fn(),
      onRandomReview = jest.fn(),
      onRefresh = jest.fn();
    render(
      <SentenceReviewEmptyState
        onBack={onBack}
        onRandomReview={onRandomReview}
        onRefresh={onRefresh}
      />,
    );
    expect(screen.getByRole("header", { name: "All Caught Up" })).toBeTruthy();
    expect(screen.getByTestId("review-complete-checkmark")).toBeTruthy();
    expect(
      screen.getByText(
        "You've completed your review queue for now. Outstanding effort!",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Review unavailable")).toBeNull();
    expect(screen.queryByText(/Card 1/)).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Back to review hub" }));
    fireEvent.press(screen.getByRole("button", { name: "Random Review" }));
    fireEvent.press(screen.getByRole("button", { name: "Refresh queue" }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onRandomReview).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it.each(["en-US", "ar-SA"] as const)(
    "shows safe failed-queue recovery instead of completion and restores the ordinary empty state after retry in %s",
    async (locale) => {
      const runtime = await createI18nRuntime({ locale });
      const user = userEvent.setup();
      const onRefresh = jest.fn();
      const onBack = jest.fn();
      const onRandomReview = jest.fn();
      function RetryQueue() {
        const [loadFailed, setLoadFailed] = React.useState(true);
        return (
          <SentenceReviewEmptyState
            loadFailed={loadFailed}
            onBack={onBack}
            onRandomReview={onRandomReview}
            onRefresh={() => {
              onRefresh();
              setLoadFailed(false);
            }}
          />
        );
      }
      render(
        <I18nProvider runtime={runtime}>
          <RetryQueue />
        </I18nProvider>,
      );
      expect(
        screen.getByRole("header", {
          name: runtime.t("learning:reviewHub.mobileUnavailableTitle"),
        }),
      ).toBeTruthy();
      expect(
        screen.getByText(
          runtime.t("learning:reviewHub.mobileUnavailableMessage"),
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText(runtime.t("learning:sentenceReview.emptyTitle")),
      ).toBeNull();
      expect(
        screen.queryByText(runtime.t("learning:sentenceReview.emptyMessage")),
      ).toBeNull();
      expect(screen.queryByTestId("review-complete-checkmark")).toBeNull();
      expect(
        screen.queryByRole("button", {
          name: runtime.t("learning:sentenceReview.randomReview"),
        }),
      ).toBeNull();
      await user.press(
        screen.getByRole("button", {
          name: runtime.t("learning:sentenceReview.refreshQueue"),
        }),
      );
      expect(onRefresh).toHaveBeenCalledTimes(1);
      expect(onRandomReview).not.toHaveBeenCalled();
      expect(
        screen.queryByText(
          runtime.t("learning:reviewHub.mobileUnavailableTitle"),
        ),
      ).toBeNull();
      expect(
        screen.getByRole("header", {
          name: runtime.t("learning:sentenceReview.emptyTitle"),
        }),
      ).toBeTruthy();
      expect(
        screen.getByText(runtime.t("learning:sentenceReview.emptyMessage")),
      ).toBeTruthy();
      expect(screen.getByTestId("review-complete-checkmark")).toBeTruthy();
      expect(
        screen.getByRole("button", {
          name: runtime.t("learning:sentenceReview.randomReview"),
        }),
      ).toBeEnabled();
    },
  );

  it("uses the independent support direction only at stage four", () => {
    const view = render(
      <SentenceReviewHelpPanel
        helpContent="Simple English"
        helpStage={3}
        isLoadingHelp={false}
        explanationDirection="rtl"
      />,
    );
    expect(screen.getByRole("text", { name: "Simple English" })).toHaveStyle({
      writingDirection: "ltr",
      textAlign: "left",
    });
    view.rerender(
      <SentenceReviewHelpPanel
        helpContent="شرح الجملة"
        helpStage={4}
        isLoadingHelp={false}
        explanationDirection="rtl"
      />,
    );
    expect(screen.getByRole("text", { name: "شرح الجملة" })).toHaveStyle({
      writingDirection: "rtl",
      textAlign: "right",
    });
  });

  it("uses distinct native learning decorations for words, studied phrases, and detected collocations", () => {
    render(
      <NativeHighlightedSentence
        text="Opaque plans take shape in time."
        highlights={["opaque", "in time"]}
        collocations={[
          {
            text: "take shape",
            key_word: "shape",
            start_word_idx: 2,
            end_word_idx: 3,
            difficulty: 2,
          },
        ]}
        clickable
        onWordClick={jest.fn()}
      />,
    );
    expect(screen.getByText("Opaque")).toHaveStyle({
      borderBottomColor: defaultMobileTheme.colors.learning.wordHighlightBorder,
      borderBottomWidth: 1.5,
    });
    expect(screen.getByText("in")).toHaveStyle({
      borderBottomColor:
        defaultMobileTheme.colors.learning.phraseHighlightBorder,
      borderBottomWidth: 1.5,
    });
    expect(screen.getByText("take")).toHaveStyle({
      borderBottomColor:
        defaultMobileTheme.colors.learning.collocationUnderline,
      borderBottomWidth: 1.5,
    });
    expect(
      StyleSheet.flatten(screen.getByText("take").props.style),
    ).not.toHaveProperty("backgroundColor");
    expect(screen.getByText("time")).toHaveStyle({
      borderBottomColor:
        defaultMobileTheme.colors.learning.phraseHighlightBorder,
    });
  });

  it("preserves highlighted phrase lookup and inert punctuation in grouped text hosts", () => {
    const onWordClick = jest.fn();
    const text = "Read the (saved result!).";
    render(
      <NativeHighlightedSentence
        text={text}
        highlights={["saved result"]}
        clickable
        onWordClick={onWordClick}
      />,
    );
    fireEvent.press(screen.getByText("("));
    fireEvent.press(screen.getByText("!"));
    fireEvent.press(screen.getByText(")"));
    fireEvent.press(screen.getByText("."));
    expect(onWordClick).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText("saved"));
    fireEvent.press(screen.getByText("result"));
    expect(onWordClick.mock.calls).toEqual([
      ["saved result", text],
      ["saved result", text],
    ]);
    expect(screen.getByText("result")).toHaveStyle({
      borderBottomColor:
        defaultMobileTheme.colors.learning.phraseHighlightBorder,
    });
  });

  it("offers context retry without hiding the sentence and guards duplicate taps while loading", () => {
    const onToggleContext = jest.fn();
    const props = {
      currentItem: {
        sentence_text: "Opaque plans.",
        highlighted_items: ["opaque"],
        is_first_review: false,
      },
      showContext: false,
      showHelpPanel: false,
      helpContent: "",
      helpStage: 1,
      isLoadingHelp: false,
      onPlayAudio: jest.fn(),
      onRefresh: jest.fn(),
      onToggleContext,
    };
    const view = render(<SentenceReviewCard {...props} contextError />);
    expect(screen.getByText("Opaque")).toBeTruthy();
    expect(
      screen.getByText(
        "We couldn't load the surrounding sentences. Try again.",
      ),
    ).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(onToggleContext).toHaveBeenCalledTimes(1);
    view.rerender(<SentenceReviewCard {...props} loadingContext />);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    const contextButton = screen.getByLabelText(
      "Show or hide sentence context",
    );
    expect(contextButton).toBeDisabled();
    fireEvent.press(contextButton);
    expect(onToggleContext).toHaveBeenCalledTimes(1);
  });

  it("keeps source labels without reserving space or fetching a book cover", () => {
    const view = render(
      <SentenceReviewCard
        currentItem={{
          sentence_text: "A sentence to review.",
          highlighted_items: [],
          source_title: "A book",
          chapter_title: "A chapter",
          cover_url: "https://example.com/protected-cover",
          is_first_review: false,
        }}
        showContext={false}
        showHelpPanel={false}
        helpContent=""
        helpStage={1}
        isLoadingHelp={false}
        onPlayAudio={jest.fn()}
        onToggleContext={jest.fn()}
        onRefresh={jest.fn()}
      />,
    );
    expect(screen.getByText("A book")).toBeTruthy();
    expect(screen.getByText("A chapter")).toBeTruthy();
    expect(view.UNSAFE_queryByType(Image)).toBeNull();
  });

  it("allows review targets and detected collocations without making ordinary words queryable", () => {
    const onWordClick = jest.fn();

    render(
      <NativeHighlightedSentence
        text="Opaque plans take shape slowly."
        highlights={["opaque"]}
        collocations={[
          {
            text: "take shape",
            key_word: "shape",
            start_word_idx: 2,
            end_word_idx: 3,
            difficulty: 2,
          },
        ]}
        clickable
        onWordClick={onWordClick}
      />,
    );

    fireEvent.press(screen.getByText("plans"));
    expect(onWordClick).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText("Opaque"));
    expect(onWordClick).toHaveBeenLastCalledWith(
      "opaque",
      "Opaque plans take shape slowly.",
    );

    fireEvent.press(screen.getByText("take"));
    expect(onWordClick).toHaveBeenLastCalledWith(
      "take shape",
      "Opaque plans take shape slowly.",
    );
  });
});

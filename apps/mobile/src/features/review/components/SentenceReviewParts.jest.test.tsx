import React from "react";
import { ActivityIndicator, StyleSheet } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { defaultMobileTheme } from "../../../theme/mobileTheme";
import { SentenceReviewHeader } from "./SentenceReviewHeader";

import {
  NativeHighlightedSentence,
  SentenceReviewActions,
  SentenceReviewCard,
  SentenceReviewHelpPanel,
  sentenceReviewStyles,
} from "./SentenceReviewParts";

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    ArrowRight: Icon,
    ArrowLeft: Icon,
    BookOpen: Icon,
    CheckCircle: Icon,
    RefreshCw: Icon,
    RotateCcw: Icon,
    SkipForward: Icon,
    TextQuote: Icon,
    Volume2: Icon,
    Zap: Icon,
  };
});

jest.mock("expo-image", () => ({ Image: "Image" }));

jest.mock("../../sources/sourceCoverUrl", () => ({
  resolveSourceListCoverUrl: () => null,
}));

describe("SentenceReviewParts", () => {
  it("keeps card and pending progress beside the header back action", () => {
    const onBack = jest.fn();
    render(
      <SentenceReviewHeader
        currentIndex={0}
        queueLength={20}
        onBack={onBack}
      />,
    );
    expect(screen.getByText("Card 1 / 20")).toBeTruthy();
    expect(screen.getByText("Pending 20")).toBeTruthy();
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
      expect(sentenceReviewStyles.light.assistanceScroll).toMatchObject({
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
      });
      expect(sentenceReviewStyles.light.reviewScrollContent).toMatchObject({
        flexGrow: 1,
      });
      expect(sentenceReviewStyles.light.assistanceContent).toMatchObject({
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

  it("keeps long review content in an expandable, centered frame", () => {
    expect(
      StyleSheet.flatten(sentenceReviewStyles.light.reviewCardFill),
    ).toMatchObject({ flexGrow: 1 });
    const targetSentenceFrame = StyleSheet.flatten(
      sentenceReviewStyles.light.targetSentenceFrame,
    );
    expect(targetSentenceFrame).toMatchObject({
      flexGrow: 1,
      justifyContent: "center",
      minHeight: 260,
    });
    expect(targetSentenceFrame).not.toHaveProperty("flex");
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

    fireEvent.press(screen.getByText("take shape"));
    expect(onWordClick).toHaveBeenLastCalledWith(
      "take shape",
      "Opaque plans take shape slowly.",
    );
  });
});

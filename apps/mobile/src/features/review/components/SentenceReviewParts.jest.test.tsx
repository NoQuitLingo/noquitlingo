import React from "react";
import { StyleSheet } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";

import {
  NativeHighlightedSentence,
  SentenceReviewHelpPanel,
  sentenceReviewStyles,
} from "./SentenceReviewParts";

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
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
  it("renders AI assistance as formatted Markdown", () => {
    render(
      <SentenceReviewHelpPanel
        helpContent="## Context clue"
        helpStage={2}
        isLoadingHelp={false}
      />,
    );

    expect(screen.getByText("AI Assistance (Stage 2/4)")).toBeTruthy();
    expect(screen.getByText("Context clue")).toBeTruthy();
    expect(screen.queryByText("## Context clue")).toBeNull();
  });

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

import React from "react";
import { StyleSheet } from "react-native";
import { render, screen } from "@testing-library/react-native";

import {
  SentenceReviewHelpPanel,
  sentenceReviewStyles,
} from "./SentenceReviewParts";

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    CheckCircle: Icon,
    RefreshCw: Icon,
    RotateCcw: Icon,
    SkipForward: Icon,
    Sparkles: Icon,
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
      StyleSheet.flatten(sentenceReviewStyles.reviewCardFill),
    ).toMatchObject({ flexGrow: 1 });
    const targetSentenceFrame = StyleSheet.flatten(
      sentenceReviewStyles.targetSentenceFrame,
    );
    expect(targetSentenceFrame).toMatchObject({
      flexGrow: 1,
      justifyContent: "center",
      minHeight: 260,
    });
    expect(targetSentenceFrame).not.toHaveProperty("flex");
  });
});

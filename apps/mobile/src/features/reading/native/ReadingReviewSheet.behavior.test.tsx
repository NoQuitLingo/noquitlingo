import React from "react";
import { describe, expect, it, vi } from "vitest";

import { fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import type { ReadingReviewAgendaItem } from "../readingReviewNavigation";
import { ReadingReviewSheet } from "./ReadingReviewSheet";

vi.mock("../../../components/ui/NativeBottomSheet", async () => {
  const { Pressable, View } = await import("react-native");
  return {
    NativeBottomSheet: ({
      backdropTestID,
      children,
      onDismiss,
      snapPoints,
      testID,
    }: {
      backdropTestID?: string;
      children: React.ReactNode;
      onDismiss: () => void;
      snapPoints?: Array<string | number>;
      testID?: string;
    }) => (
      <View testID={testID} accessibilityLabel={snapPoints?.join(",")}>
        <Pressable testID={backdropTestID} onPress={onDismiss} />
        {children}
      </View>
    ),
  };
});

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return { CheckCircle2: Icon, X: Icon };
});

const target = (
  text: string,
  sentenceIndex: number,
  sentenceText: string,
  wasLookedUpAgain = false,
): ReadingReviewAgendaItem => ({
  key: JSON.stringify([
    sentenceIndex,
    text.includes(" ") ? "phrase" : "word",
    text,
  ]),
  queryType: text.includes(" ") ? "phrase" : "word",
  text,
  sentenceIndex,
  sentenceText,
  wasLookedUpAgain,
});

describe("ReadingReviewSheet behavior", () => {
  it("renders review targets and wires jump, complete, and leave", () => {
    const word = target("focus", 11, "Focus on it.", true);
    const phrase = target("key phrase", 4, "The key phrase matters.");
    const handlers = {
      onClose: vi.fn(),
      onJumpToSentence: vi.fn(),
      onComplete: vi.fn(),
      onUserActivity: vi.fn(),
    };

    renderWithProviders(
      <ReadingReviewSheet
        visible={true}
        title="Chapter 1"
        reviewSessionId={7}
        isReviewSessionLoading={false}
        isReviewSubmitting={false}
        targets={[word, phrase]}
        savedLookupCount={1}
        {...handlers}
      />,
    );

    expect(screen.getByText("Article Review")).toBeTruthy();
    expect(screen.getByText("Review targets")).toBeTruthy();
    expect(screen.getByText("Complete & Next")).toBeTruthy();
    expect(screen.getByText("focus")).toBeTruthy();
    expect(screen.getByText("key phrase")).toBeTruthy();
    expect(screen.getByText("phrase · sentence 5")).toBeTruthy();
    expect(screen.getByText("Looked up again")).toBeTruthy();
    expect(screen.getByText("To review")).toBeTruthy();
    expect(screen.getByText(/Any lookup you make is still saved/)).toBeTruthy();

    fireEvent(screen.getByTestId("reading-review-sheet"), "touchStart");
    expect(handlers.onUserActivity).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId("reading-review-target-11-focus"));
    expect(handlers.onJumpToSentence).toHaveBeenCalledWith(11);
    expect(handlers.onClose).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId("reading-review-complete"));
    expect(handlers.onComplete).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId("reading-review-backdrop"));
    expect(handlers.onClose).toHaveBeenCalledTimes(2);
  });

  it("shows the empty state and disables completion without a session", () => {
    const onComplete = vi.fn();
    renderWithProviders(
      <ReadingReviewSheet
        visible={true}
        title="Chapter 1"
        reviewSessionId={null}
        isReviewSessionLoading={false}
        isReviewSubmitting={false}
        targets={[]}
        savedLookupCount={0}
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onComplete={onComplete}
      />,
    );

    expect(screen.getByTestId("reading-review-empty")).toBeTruthy();
    expect(screen.getByText(/No review targets are available/)).toBeTruthy();
    fireEvent.press(screen.getByTestId("reading-review-complete"));
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("delegates full-height presentation to the native bottom sheet", () => {
    renderWithProviders(
      <ReadingReviewSheet
        visible={true}
        title="Chapter 1"
        reviewSessionId={7}
        isReviewSessionLoading={false}
        isReviewSubmitting={false}
        targets={[]}
        savedLookupCount={0}
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onComplete={vi.fn()}
      />,
    );

    expect(
      screen.getByTestId("reading-review-modal").props.accessibilityLabel,
    ).toBe("100%");
  });
});

import React from "react";
import { describe, expect, it, vi } from "vitest";

import { fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import type { ReadingReviewSignalPayload } from "../readingReviewSignals";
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

const signal = (
  signalKey: string,
  normalizedQuery: string,
  sentenceIndex: number,
  sentenceText: string,
): ReadingReviewSignalPayload => ({
  signal_key: signalKey,
  query_type: normalizedQuery.includes(" ") ? "phrase" : "word",
  normalized_query: normalizedQuery,
  sentence_index: sentenceIndex,
  sentence_text: sentenceText,
  observed_at: "2026-08-10T12:00:00Z",
  metadata: { source_id: "epub:book:1" },
});

describe("ReadingReviewSheet behavior", () => {
  it("renders durable signals and wires jump, complete, and leave", () => {
    const word = signal("word-key", "focus", 11, "Focus on it.");
    const phrase = signal(
      "phrase-key",
      "key phrase",
      4,
      "The key phrase matters.",
    );
    const handlers = {
      onClose: vi.fn(),
      onJumpToSentence: vi.fn(),
      onComplete: vi.fn(),
    };

    renderWithProviders(
      <ReadingReviewSheet
        visible={true}
        title="Chapter 1"
        reviewSessionId={7}
        isReviewSessionLoading={false}
        isReviewSubmitting={false}
        signals={[word, phrase]}
        {...handlers}
      />,
    );

    expect(screen.getByText("Article Review")).toBeTruthy();
    expect(screen.getByText("Complete & Next")).toBeTruthy();
    expect(screen.getByText("focus")).toBeTruthy();
    expect(screen.getByText("key phrase")).toBeTruthy();
    expect(screen.getByText("phrase · sentence 5")).toBeTruthy();
    expect(screen.getByText(/Each lookup is saved immediately/)).toBeTruthy();

    fireEvent.press(screen.getByTestId("reading-review-row-word-key"));
    expect(handlers.onJumpToSentence).toHaveBeenCalledWith(11);

    fireEvent.press(screen.getByTestId("reading-review-complete"));
    expect(handlers.onComplete).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId("reading-review-backdrop"));
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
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
        signals={[]}
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onComplete={onComplete}
      />,
    );

    expect(screen.getByTestId("reading-review-empty")).toBeTruthy();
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
        signals={[]}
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

import React from "react";
import { describe, expect, it, vi } from "vitest";

import { fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import { ReadingReviewSheet } from "./ReadingReviewSheet";
import type { ReadingReviewSignalPayload } from "../readingReviewSignals";

const { confirmMock } = vi.hoisted(() => ({ confirmMock: vi.fn() }));

vi.mock("../../../components/ui/nativeDialog", () => ({
  confirmNativeDialog: confirmMock,
}));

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
  return {
    CheckCircle2: Icon,
    RotateCcw: Icon,
    Trash2: Icon,
    X: Icon,
  };
});

const signal = (
  signalKey: string,
  signalText: string,
  sentenceIndex: number,
  sentenceText: string,
): ReadingReviewSignalPayload => ({
  signal_type: "reading_review_token",
  signal_key: signalKey,
  sentence_index: sentenceIndex,
  sentence_text: sentenceText,
  signal_text: signalText,
  mark_count: 1,
  review_fail_count: 0,
  metadata: { source_id: "epub:book:1", is_collocation: signalText.includes(" ") },
});

describe("ReadingReviewSheet behavior", () => {
  it("renders collected signals and wires jump, remove, clear, complete, abandon", async () => {
    confirmMock.mockResolvedValueOnce(true);
    const word = signal("epub:book:1:11:focus", "focus", 11, "Focus on it.");
    const phrase = signal(
      "epub:book:1:4:key phrase",
      "key phrase",
      4,
      "The key phrase matters.",
    );
    const handlers = {
      onClose: vi.fn(),
      onJumpToSentence: vi.fn(),
      onRemoveSignal: vi.fn(),
      onClearAll: vi.fn(),
      onComplete: vi.fn(),
      onAbandon: vi.fn(),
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

    fireEvent.press(screen.getByTestId("reading-review-row-epub:book:1:11:focus"));
    expect(handlers.onJumpToSentence).toHaveBeenCalledWith(11);

    fireEvent.press(
      screen.getByTestId("reading-review-remove-epub:book:1:4:key phrase"),
    );
    expect(handlers.onRemoveSignal).toHaveBeenCalledWith("epub:book:1:4:key phrase");

    fireEvent.press(screen.getByTestId("reading-review-clear-all"));
    expect(handlers.onClearAll).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId("reading-review-complete"));
    expect(handlers.onComplete).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId("reading-review-abandon"));
    await vi.waitFor(() => expect(handlers.onAbandon).toHaveBeenCalledTimes(1));
    expect(confirmMock).toHaveBeenCalledWith(
      expect.objectContaining({ role: "destructive" }),
    );

    const abandonButtonStyle = screen.getByTestId("reading-review-abandon").props
      .style;
    expect(abandonButtonStyle).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ flex: 1 })]),
    );
    expect(abandonButtonStyle).toEqual(
      expect.arrayContaining([expect.objectContaining({ width: 126 })]),
    );

    fireEvent.press(screen.getByTestId("reading-review-backdrop"));
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });

  it("shows the empty state and disables actions without a session", () => {
    const onComplete = vi.fn();
    const onAbandon = vi.fn();
    const onClearAll = vi.fn();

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
        onRemoveSignal={vi.fn()}
        onClearAll={onClearAll}
        onComplete={onComplete}
        onAbandon={onAbandon}
      />,
    );

    expect(screen.getByTestId("reading-review-empty")).toBeTruthy();

    // Session-gated actions stay inert while there is no active session.
    fireEvent.press(screen.getByTestId("reading-review-complete"));
    fireEvent.press(screen.getByTestId("reading-review-abandon"));
    fireEvent.press(screen.getByTestId("reading-review-clear-all"));
    expect(onComplete).not.toHaveBeenCalled();
    expect(onAbandon).not.toHaveBeenCalled();
    expect(onClearAll).not.toHaveBeenCalled();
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
        onRemoveSignal={vi.fn()}
        onClearAll={vi.fn()}
        onComplete={vi.fn()}
        onAbandon={vi.fn()}
      />,
    );

    expect(
      screen.getByTestId("reading-review-modal").props.accessibilityLabel,
    ).toBe("100%");
  });
});

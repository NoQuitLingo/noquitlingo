import React from "react";
import { describe, expect, it, vi } from "vitest";

import { fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import { ReadingReviewSheet } from "./ReadingReviewSheet";
import type { ReadingReviewSignalPayload } from "../readingReviewSignals";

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
  it("renders collected signals and wires jump, remove, clear, complete, abandon", () => {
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
    expect(handlers.onAbandon).not.toHaveBeenCalled();
    expect(screen.getByText("Confirm")).toBeTruthy();

    const abandonButtonStyle = screen.getByTestId("reading-review-abandon").props
      .style;
    expect(abandonButtonStyle).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ flex: 1 })]),
    );
    expect(abandonButtonStyle).toEqual(
      expect.arrayContaining([expect.objectContaining({ width: 126 })]),
    );

    fireEvent.press(screen.getByTestId("reading-review-abandon"));
    expect(handlers.onAbandon).toHaveBeenCalledTimes(1);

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

  it("keeps modal static and animates only the review sheet entry", () => {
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

    expect(screen.getByTestId("reading-review-modal").props.animationType).toBe(
      "none",
    );

    const sheetStyle = screen.getByTestId("reading-review-sheet").props.style;
    const animatedStyle = sheetStyle.find(
      (style: { transform?: unknown }) => style?.transform,
    );
    expect(animatedStyle.opacity).toBeTruthy();
    expect(animatedStyle.transform).toEqual([
      expect.objectContaining({ translateY: expect.any(Object) }),
    ]);
  });
});

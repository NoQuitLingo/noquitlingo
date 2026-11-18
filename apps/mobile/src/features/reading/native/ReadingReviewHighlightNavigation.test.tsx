import React from "react";
import { describe, expect, it, vi } from "vitest";

import { fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import { ReadingReviewHighlightNavigation } from "./ReadingReviewHighlightNavigation";

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return { ChevronDown: Icon, ChevronUp: Icon };
});

describe("ReadingReviewHighlightNavigation", () => {
  it("jumps to the available previous and next highlighted sentences", () => {
    const onJumpToSentence = vi.fn();
    renderWithProviders(
      <ReadingReviewHighlightNavigation
        previousTarget={3}
        nextTarget={11}
        onJumpToSentence={onJumpToSentence}
      />,
    );

    fireEvent.press(screen.getByLabelText("Previous article highlight"));
    fireEvent.press(screen.getByLabelText("Next article highlight"));

    expect(onJumpToSentence).toHaveBeenNthCalledWith(1, 3);
    expect(onJumpToSentence).toHaveBeenNthCalledWith(2, 11);
  });

  it("uses task navigation without treating task IDs as sentence indexes", () => {
    const onNext = vi.fn();
    renderWithProviders(
      <ReadingReviewHighlightNavigation
        kind="task"
        orientation="vertical"
        onNext={onNext}
      />,
    );

    fireEvent.press(screen.getByTestId("reading-review-previous-highlight"));
    expect(onNext).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId("reading-review-next-highlight"));
    expect(onNext).toHaveBeenCalledOnce();
    expect(
      screen.getByTestId("reading-review-next-highlight").props
        .accessibilityHint,
    ).toBeUndefined();
  });

  it("blocks repeat navigation while busy without fading the arrows", () => {
    const onNext = vi.fn();
    const view = renderWithProviders(
      <ReadingReviewHighlightNavigation kind="task" onNext={onNext} />,
    );
    const before = screen.getByTestId("reading-review-next-highlight").props
      .style;
    view.rerender(
      <ReadingReviewHighlightNavigation kind="task" onNext={onNext} busy />,
    );
    const next = screen.getByTestId("reading-review-next-highlight");
    expect(next.props.disabled).toBe(true);
    expect(
      typeof next.props.style === "function"
        ? next.props.style({ pressed: false })
        : next.props.style,
    ).toEqual(
      typeof before === "function" ? before({ pressed: false }) : before,
    );
  });

  it("disables a direction when there is no highlight to visit", () => {
    const onJumpToSentence = vi.fn();
    renderWithProviders(
      <ReadingReviewHighlightNavigation
        previousTarget={null}
        nextTarget={11}
        onJumpToSentence={onJumpToSentence}
      />,
    );

    const previous = screen.getByLabelText("Previous article highlight");
    expect(previous.props.accessibilityState).toEqual({ disabled: true });
    fireEvent.press(previous);
    expect(onJumpToSentence).not.toHaveBeenCalled();
  });
});

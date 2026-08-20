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

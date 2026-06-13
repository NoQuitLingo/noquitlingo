import React from "react";
import { describe, expect, it, vi } from "vitest";

import { fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import { PodcastReviewBody } from "./PodcastReviewParts";

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    CheckCircle2: Icon,
    Eye: Icon,
    HelpCircle: Icon,
    RotateCcw: Icon,
  };
});

const renderBody = (onAbandon = vi.fn()) => {
  renderWithProviders(
    <PodcastReviewBody
      currentCount={1}
      totalCount={3}
      hardAgainCount={0}
      reviewComplete={false}
      sentenceNumber={1}
      signal={{ sentence_text: "A sentence to review." }}
      revealed={false}
      contextVisible={false}
      submitting={false}
      sessionReady={true}
      onReveal={vi.fn()}
      onStillUnclear={vi.fn()}
      onGotIt={vi.fn()}
      onSaveSchedule={vi.fn()}
      onAbandon={onAbandon}
    />,
  );
  return onAbandon;
};

describe("PodcastReviewBody", () => {
  it("requires a second press before abandoning review", () => {
    const onAbandon = renderBody();

    fireEvent.press(screen.getByTestId("podcast-review-abandon"));
    expect(onAbandon).not.toHaveBeenCalled();
    expect(screen.getByText("Confirm Abandon Review")).toBeTruthy();

    fireEvent.press(screen.getByTestId("podcast-review-abandon"));
    expect(onAbandon).toHaveBeenCalledTimes(1);
  });
});

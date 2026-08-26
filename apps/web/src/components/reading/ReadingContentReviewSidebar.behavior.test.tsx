import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ReadingContentReviewSidebar } from "./ReadingContentReviewSidebar";

describe("ReadingContentReviewSidebar behavior", () => {
  it("jumps to the previous and next review highlights from the footer", async () => {
    const user = userEvent.setup();
    const onJumpToSentence = vi.fn();

    render(
      <ReadingContentReviewSidebar
        isMobileOpen={false}
        isReviewSessionLoading={false}
        isReviewSubmitting={false}
        reviewSessionId={22}
        savedLookupCount={0}
        title="Chapter One"
        targets={[]}
        previousTarget={2}
        nextTarget={8}
        onComplete={vi.fn()}
        onJumpToSentence={onJumpToSentence}
        onMobileOpenChange={vi.fn()}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "Previous article highlight" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Next article highlight" }),
    );

    expect(onJumpToSentence).toHaveBeenNthCalledWith(1, 2);
    expect(onJumpToSentence).toHaveBeenNthCalledWith(2, 8);
  });

  it("jumps from a review target and closes the mobile panel", async () => {
    const user = userEvent.setup();
    const onJumpToSentence = vi.fn();
    const onMobileOpenChange = vi.fn();

    render(
      <ReadingContentReviewSidebar
        isMobileOpen
        isReviewSessionLoading={false}
        isReviewSubmitting={false}
        reviewSessionId={22}
        savedLookupCount={1}
        title="Chapter One"
        targets={[
          {
            key: '[11,"word","focus"]',
            queryType: "word",
            text: "focus",
            sentenceIndex: 11,
            sentenceText: "Focus on it.",
            wasLookedUpAgain: true,
          },
        ]}
        onComplete={vi.fn()}
        onJumpToSentence={onJumpToSentence}
        onMobileOpenChange={onMobileOpenChange}
      />,
    );

    await user.click(
      screen.getByRole("button", {
        name: "Jump to focus, sentence 12",
      }),
    );

    expect(onJumpToSentence).toHaveBeenCalledWith(11);
    expect(onMobileOpenChange).toHaveBeenCalledWith(false);
    expect(screen.getByText("Looked up again")).toBeInTheDocument();
  });
});

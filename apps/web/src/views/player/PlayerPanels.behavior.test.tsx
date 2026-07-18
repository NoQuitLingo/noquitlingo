import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { StudyBasketPanel } from "./PlayerPanels";

const baseProps = {
  showStudySidebarDesktop: true,
  showStudySidebarMobile: false,
  setShowStudySidebarDesktop: () => {},
  closeStudySidebarMobile: () => {},
  lastJumpPosition: null,
  returnToLastJumpPosition: () => {},
  lookupItems: [],
  removeLookupItem: () => {},
  bookmarkedSentences: [],
  removeBookmarkedSentence: () => {},
  focusTranscriptRevealOnDemand: false,
  revealedUnclearKeys: new Set<string>(),
  playUnclearMark: () => {},
  incrementUnclearMarkJump: () => {},
  removeUnclearMark: () => {},
  toggleRevealUnclearSentence: () => {},
  jumpToSentence: () => {},
  defaultUnclearMarkRewindSeconds: 2,
  openStudySidebarMobile: () => {},
  selectedStudyBasketItemKey: null,
  selectStudyBasketItem: () => {},
};

describe("StudyBasketPanel", () => {
  it("collapses and expands each study basket section from its heading", async () => {
    const user = userEvent.setup();
    render(
      <StudyBasketPanel
        {...baseProps}
        lookupItems={[
          {
            key: "lookup-1",
            kind: "word",
            text: "lookup item",
            sentence: "Unique lookup context.",
            sentenceIndex: 1,
            sourceId: "podcast:1:1",
            count: 1,
          },
        ]}
        bookmarkedSentences={[
          {
            key: "sentence-1",
            sentence: "Unique saved sentence.",
            sentenceIndex: 2,
            sourceId: "podcast:1:2",
          },
        ]}
        sortedUnclearMarks={[
          {
            key: "unclear-1",
            sentence: "Unique unclear sentence.",
            sentenceIndex: 3,
            sourceId: "podcast:1:3",
            startTime: 3,
            endTime: 4,
            markCount: 1,
            jumpCount: 0,
            lastMarkedAt: new Date(0).toISOString(),
            autoReplayCountUsed: 1,
          },
        ]}
      />,
    );

    const sections = [
      { name: "Lookups (1)", content: "lookup item" },
      { name: "Saved Sentences (1)", content: "Unique saved sentence." },
      { name: "Unclear Marks (1)", content: "Unique unclear sentence." },
    ];

    for (const section of sections) {
      const toggle = screen.getByRole("button", { name: section.name });
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByText(section.content)).toBeInTheDocument();

      await user.click(toggle);

      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByText(section.content)).not.toBeInTheDocument();

      await user.click(toggle);

      expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByText(section.content)).toBeInTheDocument();
    }
  });

  it("keeps a two-digit jump count together in the desktop sidebar", () => {
    render(
      <StudyBasketPanel
        {...baseProps}
        sortedUnclearMarks={[
          {
            key: "unclear-1",
            sentence: "This transcript line is difficult.",
            sentenceIndex: 12,
            sourceId: "podcast:1:12",
            startTime: 15,
            endTime: 18,
            markCount: 2,
            jumpCount: 12,
            lastMarkedAt: new Date(0).toISOString(),
            autoReplayCountUsed: 2,
          },
        ]}
      />,
    );

    expect(screen.getByText("jump x12")).toHaveClass("whitespace-nowrap");
  });
});

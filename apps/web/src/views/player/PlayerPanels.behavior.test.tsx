import { render, screen } from "@testing-library/react";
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

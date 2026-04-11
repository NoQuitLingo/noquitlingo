import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { StudyBasketPanel } from "./PlayerPanels";

const baseProps = {
  showStudySidebarDesktop: true,
  showStudySidebarMobile: false,
  setShowStudySidebarDesktop: () => {},
  closeStudySidebarMobile: () => {},
  handleAddAllToReviewQueue: () => {},
  isAddingToReview: false,
  lastJumpPosition: null,
  returnToLastJumpPosition: () => {},
  lookupItems: [],
  removeLookupItem: () => {},
  bookmarkedSentences: [],
  removeBookmarkedSentence: () => {},
  sortedUnclearMarks: [],
  focusTranscriptRevealOnDemand: false,
  revealedUnclearKeys: new Set<string>(),
  playUnclearMark: () => {},
  removeUnclearMark: () => {},
  toggleRevealUnclearSentence: () => {},
  jumpToSentence: () => {},
  defaultUnclearMarkRewindSeconds: 2,
};

describe("StudyBasketPanel desktop drawer", () => {
  it("does not render a fullscreen close overlay on desktop when open", () => {
    const html = renderToString(<StudyBasketPanel {...baseProps} />);

    expect(html).toContain("Study Basket");
    expect(html).not.toContain('aria-label="Close study basket"');
  });

  it("keeps the desktop aside mounted even when collapsed", () => {
    const html = renderToString(
      <StudyBasketPanel {...baseProps} showStudySidebarDesktop={false} />,
    );

    expect(html).toContain('data-study-basket-panel="desktop"');
    expect(html).toContain("translate-x-full");
  });
});

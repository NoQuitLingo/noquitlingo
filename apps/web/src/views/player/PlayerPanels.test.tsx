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
  openStudySidebarMobile: () => {},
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

  it("renders collected study basket content in the mobile drawer", () => {
    const html = renderToString(
      <StudyBasketPanel
        {...baseProps}
        showStudySidebarDesktop={false}
        showStudySidebarMobile={true}
        lookupItems={[
          {
            key: "lookup-1",
            text: "pick up on",
            sentence: "I started to pick up on the pattern.",
            sentenceIndex: 3,
            timestamp: 10,
            isPhrase: true,
          },
        ]}
        bookmarkedSentences={[
          {
            key: "sentence-1",
            sentence: "This sentence was saved for review.",
            sentenceIndex: 5,
            timestamp: 12,
          },
        ]}
        sortedUnclearMarks={[
          {
            key: "unclear-1",
            sentence: "The transcript line is difficult.",
            sentenceIndex: 7,
            startTime: 15,
            markCount: 2,
            timestamp: 20,
          },
        ]}
      />,
    );

    expect(html).toContain("Lookups:");
    expect(html.split("pick up on").length - 1).toBeGreaterThan(1);
    expect(
      html.split("This sentence was saved for review.").length - 1,
    ).toBeGreaterThan(1);
    expect(
      html.split("The transcript line is difficult.").length - 1,
    ).toBeGreaterThan(1);
  });

  it("shows a right-edge mobile opener when the drawer is closed", () => {
    const html = renderToString(
      <StudyBasketPanel
        {...baseProps}
        showStudySidebarDesktop={false}
        showStudySidebarMobile={false}
      />,
    );

    expect(html).toContain("lg:hidden fixed right-0 top-1/2 -translate-y-1/2");
    expect(html).toContain("Open study basket");
  });

  it("hides the right-edge mobile opener when the drawer is open", () => {
    const html = renderToString(
      <StudyBasketPanel
        {...baseProps}
        showStudySidebarDesktop={false}
        showStudySidebarMobile={true}
      />,
    );

    expect(html).toContain("opacity-0 pointer-events-none");
  });
});

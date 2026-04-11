import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { StudyBasketPanel } from "./PlayerPanels";

describe("StudyBasketPanel desktop drawer", () => {
  it("does not render a fullscreen close overlay on desktop when open", () => {
    const html = renderToString(
      <StudyBasketPanel
        showStudySidebarDesktop={true}
        showStudySidebarMobile={false}
        setShowStudySidebarDesktop={() => {}}
        closeStudySidebarMobile={() => {}}
        handleAddAllToReviewQueue={() => {}}
        isAddingToReview={false}
        lastJumpPosition={null}
        returnToLastJumpPosition={() => {}}
        lookupItems={[]}
        removeLookupItem={() => {}}
        bookmarkedSentences={[]}
        removeBookmarkedSentence={() => {}}
        sortedUnclearMarks={[]}
        focusTranscriptRevealOnDemand={false}
        revealedUnclearKeys={new Set<string>()}
        playUnclearMark={() => {}}
        removeUnclearMark={() => {}}
        toggleRevealUnclearSentence={() => {}}
        jumpToSentence={() => {}}
        defaultUnclearMarkRewindSeconds={2}
      />,
    );

    expect(html).toContain("Study Basket");
    expect(html).not.toContain('aria-label="Close study basket"');
  });
});

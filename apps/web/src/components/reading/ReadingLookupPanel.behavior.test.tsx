import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ReadingLookupPanel } from "./ReadingLookupPanel";

describe("ReadingLookupPanel behavior", () => {
  it("distinguishes automatic highlights from chapter lookup history", () => {
    const { container } = render(
      <ReadingLookupPanel
        isDesktopOpen={true}
        isMobileOpen={false}
        lookupItems={[]}
        orderedLookupItems={[]}
        onCloseDesktop={vi.fn()}
        onCloseMobile={vi.fn()}
        onJumpToSentence={vi.fn()}
        onOpenDesktop={vi.fn()}
        onOpenMobile={vi.fn()}
        onRemoveLookupItem={vi.fn()}
      />,
    );

    expect(
      screen.getAllByText(
        /automatic collocations and highlights from other materials are not lookup history/i,
      ),
    ).toHaveLength(2);
    expect(
      screen.getAllByText(
        /no lookups yet\. select a word or phrase to add it here/i,
      ),
    ).toHaveLength(2);

    const desktopPanel = container.querySelectorAll("aside")[0];
    expect(desktopPanel).toHaveClass("end-0", "rounded-s-2xl", "border-e-0");
  });
});

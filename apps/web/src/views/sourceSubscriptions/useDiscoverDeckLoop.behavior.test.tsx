import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { useDiscoverDeckLoop } from "./useDiscoverDeckLoop";

function DiscoverDeckLoopHarness() {
  const {
    discoverDeckRef,
    isMobileDiscoverSearchCollapsed,
    setIsMobileDiscoverSearchCollapsed,
    handleDiscoverDeckScroll,
    handleDiscoverDeckTouchStart,
  } = useDiscoverDeckLoop({
    filteredDiscoverItemsLength: 2,
    filteredDiscoverItems: [{ id: "one" }, { id: "two" }],
    isDiscoverMode: true,
    isMobileDiscoverLayout: true,
    isInteractiveDragTarget: () => false,
  });

  return (
    <div>
      {isMobileDiscoverSearchCollapsed ? (
        <button
          type="button"
          onClick={() => setIsMobileDiscoverSearchCollapsed(false)}
        >
          Search & filters
        </button>
      ) : (
        <div>Expanded search filters</div>
      )}
      <div
        ref={discoverDeckRef}
        data-testid="discover-deck"
        onScroll={handleDiscoverDeckScroll}
        onTouchStart={handleDiscoverDeckTouchStart}
      >
        <div data-discover-loop-card="true">Card</div>
      </div>
    </div>
  );
}

describe("useDiscoverDeckLoop", () => {
  it("does not immediately recollapse search after the user expands it", async () => {
    const user = userEvent.setup();

    render(<DiscoverDeckLoopHarness />);

    const deck = screen.getByTestId("discover-deck");

    fireEvent.touchStart(deck);
    deck.scrollTop = 12;
    fireEvent.scroll(deck);

    expect(
      await screen.findByRole("button", { name: /search & filters/i }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: /search & filters/i }));
    expect(screen.getByText("Expanded search filters")).toBeVisible();

    deck.scrollTop = 24;
    fireEvent.scroll(deck);

    await waitFor(() => {
      expect(screen.getByText("Expanded search filters")).toBeVisible();
    });
  });
});

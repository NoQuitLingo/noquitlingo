import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import EpisodeSwipeCard from "./EpisodeSwipeCard";

const noop = () => {};

describe("EpisodeSwipeCard pointer gestures", () => {
  it("opens and closes the mobile swipe rail with mouse drag gestures", () => {
    render(
      <EpisodeSwipeCard
        episodeId="episode-1"
        actions={[
          { icon: <span>Download</span>, onClick: noop, title: "Download" },
        ]}
      >
        <div>Why spoken English feels fast</div>
      </EpisodeSwipeCard>,
    );

    const card = screen.getByText("Why spoken English feels fast").closest("div")
      ?.parentElement?.parentElement;
    expect(card).toBeTruthy();
    const rail = screen.getByRole("button", { name: "Download" }).parentElement;
    expect(rail?.className).toContain("translate-x-full");

    fireEvent.pointerDown(card!, { clientX: 220, pointerType: "mouse" });
    fireEvent.pointerUp(card!, { clientX: 120, pointerType: "mouse" });

    expect(rail?.className).toContain("translate-x-0");

    fireEvent.pointerDown(card!, { clientX: 120, pointerType: "mouse" });
    fireEvent.pointerUp(card!, { clientX: 190, pointerType: "mouse" });

    expect(rail?.className).toContain("translate-x-full");
  });
});

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";

import EpisodeSwipeCard from "./EpisodeSwipeCard";

const noop = () => {};

describe("EpisodeSwipeCard pointer gestures", () => {
  it("ignores mouse drags used on desktop", () => {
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

    const card = screen
      .getByText("Why spoken English feels fast")
      .closest("div")?.parentElement?.parentElement;
    expect(card).toBeTruthy();
    const rail = screen.getByRole("button", { name: "Download" }).parentElement;
    expect(rail?.className).toContain("translate-x-full");

    fireEvent.pointerDown(card!, { clientX: 220, pointerType: "mouse" });
    fireEvent.pointerUp(card!, { clientX: 120, pointerType: "mouse" });

    expect(rail?.className).toContain("translate-x-full");
  });

  it("opens the inline-end action rail with an RTL startward drag", async () => {
    const runtime = await createI18nRuntime({ locale: "ar-SA" });

    render(
      <I18nProvider runtime={runtime}>
        <EpisodeSwipeCard
          episodeId="episode-rtl"
          actions={[
            { icon: <span>Download</span>, onClick: noop, title: "Download" },
          ]}
        >
          <div>Arabic layout episode</div>
        </EpisodeSwipeCard>
      </I18nProvider>,
    );

    const card = screen.getByText("Arabic layout episode").closest("div")
      ?.parentElement?.parentElement;
    const rail = screen.getByRole("button", { name: "Download" }).parentElement;
    expect(card).toBeTruthy();
    expect(rail).toHaveClass("end-0", "rtl:-translate-x-full");

    fireEvent.pointerDown(card!, { clientX: 120, pointerType: "touch" });
    fireEvent.pointerUp(card!, { clientX: 220, pointerType: "touch" });

    expect(rail).toHaveClass("translate-x-0");
  });
});

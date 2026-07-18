// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import PodcastLayout from "./PodcastLayout";

vi.mock("../layout/AppTopNav", () => ({
  default: () => <div data-testid="app-top-nav" />,
}));

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: () => ({ offlineEpisodes: new Set() }),
}));

vi.mock("../../utils/offline", () => ({
  getStorageEstimate: vi.fn().mockResolvedValue(null),
}));

function renderLayout(children: ReactNode, scrollMode?: "page" | "contained") {
  return render(
    <MemoryRouter>
      <PodcastLayout scrollMode={scrollMode}>{children}</PodcastLayout>
    </MemoryRouter>,
  );
}

describe("PodcastLayout", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
  });

  it("uses the page scroller by default", () => {
    const { getByTestId } = renderLayout(<div data-testid="content" />);

    const scroller = getByTestId("podcast-layout-scroller");

    expect(scroller.className).toContain("overflow-y-auto");
    expect(scroller.className).not.toContain("overflow-hidden");
    expect(
      getByTestId("podcast-background-ambience").style.backgroundImage,
    ).toContain("radial-gradient");
  });

  it("can contain virtualized pages without adding a second page scrollbar", () => {
    const { getByTestId } = renderLayout(
      <div data-testid="content" />,
      "contained",
    );

    const scroller = getByTestId("podcast-layout-scroller");
    const main = getByTestId("podcast-layout-main");

    expect(scroller.className).toContain("overflow-hidden");
    expect(scroller.className).toContain("flex");
    expect(scroller.className).toContain("flex-col");
    expect(main.className).toContain("flex-1");
    expect(main.className).toContain("min-h-0");
  });
});

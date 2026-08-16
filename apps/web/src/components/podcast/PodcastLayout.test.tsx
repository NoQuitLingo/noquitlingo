// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import PodcastLayout from "./PodcastLayout";

const podcastMocks = vi.hoisted(() => ({
  usePodcast: vi.fn(),
}));

vi.mock("../layout/AppTopNav", () => ({
  default: () => <div data-testid="app-top-nav" />,
}));

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: podcastMocks.usePodcast,
}));

vi.mock("../../utils/offline", () => ({
  getStorageEstimate: vi.fn().mockResolvedValue(null),
}));

function renderLayout(
  children: ReactNode,
  scrollMode?: "page" | "contained",
  route = "/podcast",
) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <PodcastLayout scrollMode={scrollMode}>{children}</PodcastLayout>
    </MemoryRouter>,
  );
}

describe("PodcastLayout", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  beforeEach(() => {
    podcastMocks.usePodcast.mockReturnValue({
      offlineEpisodes: new Set(),
      currentEpisode: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("uses the page scroller inside the desktop titlebar-safe viewport", () => {
    const { container, getByTestId } = renderLayout(
      <div data-testid="content" />,
    );

    const layout = container.firstElementChild as HTMLElement;
    const scroller = getByTestId("podcast-layout-scroller");

    expect(layout.className).toContain("h-safe-viewport-titlebar");
    expect(layout.className.split(/\s+/)).not.toContain("h-safe-viewport");
    expect(scroller.className).toContain("overflow-y-auto");
    expect(scroller.className).not.toContain("overflow-hidden");
    expect(
      getByTestId("podcast-background-ambience").style.backgroundImage,
    ).toContain("radial-gradient");
  });

  it("does not add a local return action for nav podcast entry", () => {
    const { queryByRole } = renderLayout(
      <div data-testid="content" />,
      undefined,
      "/podcast?from=nav&collection=podcast",
    );

    expect(
      queryByRole("button", { name: /back to podcast source/i }),
    ).toBeNull();
  });

  it("reserves the desktop player height plus the normal page gutter while an episode is active", () => {
    podcastMocks.usePodcast.mockReturnValue({
      offlineEpisodes: new Set([42]),
      currentEpisode: { id: 42 },
    });

    const { getByTestId } = renderLayout(<div data-testid="content" />);

    expect(getByTestId("podcast-layout-main").className).toContain(
      "lg:pb-[calc(8.5rem+env(safe-area-inset-bottom,0px))]",
    );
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

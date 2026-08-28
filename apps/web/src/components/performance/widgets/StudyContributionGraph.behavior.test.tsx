import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import StudyContributionGraph from "./StudyContributionGraph";

const getDateKeyDaysAgo = (daysAgo: number): string => {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

describe("StudyContributionGraph", () => {
  beforeEach(() => {
    vi.stubGlobal("CSS", {
      ...(globalThis.CSS ?? {}),
      supports: () => true,
    });
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal(
      "ResizeObserver",
      vi.fn().mockImplementation(() => ({
        disconnect: vi.fn(),
        observe: vi.fn(),
        unobserve: vi.fn(),
      })),
    );
    Object.defineProperty(SVGElement.prototype, "getBBox", {
      configurable: true,
      value: () => ({ x: 0, y: 0, width: 10, height: 10 }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hides the horizontal scrollbar while preserving horizontal overflow", () => {
    const { container } = render(
      <StudyContributionGraph
        dailyData={[{ date: "2026-06-07", total: 333 * 60 }]}
      />,
    );

    expect(container.querySelector(".overflow-x-auto")).toHaveClass(
      "no-scrollbar",
    );
  });

  it("keeps the latest day away from the right clipping edge", () => {
    const { container } = render(
      <StudyContributionGraph
        dailyData={[{ date: "2026-06-07", total: 333 * 60 }]}
      />,
    );

    const scrollContent = container.querySelector(".overflow-x-auto > div");

    expect(scrollContent).toHaveStyle({ paddingRight: "20px" });
  });

  it("keeps the adaptive thresholds behind a simple intensity legend", () => {
    render(
      <StudyContributionGraph
        dailyData={[
          { date: getDateKeyDaysAgo(2), total: 95 * 60 },
          { date: getDateKeyDaysAgo(1), total: 120 * 60 },
          { date: getDateKeyDaysAgo(0), total: 180 * 60 },
        ]}
      />,
    );

    expect(
      screen.getByText("Compared with your active days"),
    ).toBeInTheDocument();
    expect(screen.getByText("Less")).toBeInTheDocument();
    expect(screen.getByText("More")).toBeInTheDocument();
    expect(screen.queryByText("1\u2013108 min")).not.toBeInTheDocument();
  });
});

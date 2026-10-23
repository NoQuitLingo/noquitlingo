import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatsChartReveal } from "./StatsChartReveal";
import { StatsMetricValue } from "./StatsMetricValue";
import { useStatsScrollContinuity } from "./useStatsScrollContinuity";

let intersections: Array<{
  notify: (visible: boolean) => void;
  disconnect: ReturnType<typeof vi.fn>;
}>;
let resize: () => void;

beforeEach(() => {
  intersections = [];
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      disconnect = vi.fn();
      observe = vi.fn();
      constructor(callback: IntersectionObserverCallback) {
        intersections.push({
          notify: (visible) =>
            callback(
              [{ isIntersecting: visible } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            ),
          disconnect: this.disconnect,
        });
      }
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(callback: () => void) {
        resize = callback;
      }
    },
  );
});
afterEach(() => {
  document.documentElement.style.removeProperty("--motion-duration-splash");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const chart = (visitKey: string, text = "Graph") => (
  <>
    <h3>Static heading</h3>
    <StatsChartReveal visitKey={visitKey}>
      <button>{text}</button>
    </StatsChartReveal>
    <span>Static legend</span>
  </>
);

describe("Stats entrances", () => {
  it("reveals only the plot once per visit, not on scrolling or data updates", () => {
    const view = render(chart("day:1"));
    const plot = screen.getByRole("button", { name: "Graph" });
    const cover = screen.getByTestId("stats-graph-cover");
    expect(cover).not.toContainElement(screen.getByText("Static heading"));
    expect(cover).not.toContainElement(screen.getByText("Static legend"));
    expect(cover.firstElementChild).not.toHaveClass("stats-reveal-entered");
    act(() => intersections[0].notify(true));
    expect(cover.firstElementChild).toHaveClass("stats-reveal-entered");
    expect(intersections[0].disconnect).toHaveBeenCalled();
    // React selects the vendor event in jsdom, which has no AnimationEvent.
    fireEvent(
      cover.firstElementChild!,
      new Event("webkitAnimationEnd", { bubbles: true }),
    );
    expect(screen.queryByTestId("stats-graph-cover")).toBeNull();
    act(() => {
      intersections[0].notify(false);
      intersections[0].notify(true);
    });
    view.rerender(chart("day:1", "Updated graph"));
    expect(screen.queryByTestId("stats-graph-cover")).toBeNull();
    expect(screen.getByRole("button")).toBe(plot);
    view.rerender(chart("week:2"));
    expect(
      screen.getByTestId("stats-graph-cover").firstElementChild,
    ).not.toHaveClass("stats-reveal-entered");
    act(() => intersections.at(-1)!.notify(true));
    expect(
      screen.getByTestId("stats-graph-cover").firstElementChild,
    ).toHaveClass("stats-reveal-entered");
  });

  it("bounds the calendar cover to cells, excluding its month and weekday labels", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        return (
          this.matches("rect")
            ? {
                top: 120,
                bottom: 190,
                left: 230,
                right: 350,
                width: 120,
                height: 70,
              }
            : {
                top: 100,
                bottom: 200,
                left: 200,
                right: 400,
                width: 200,
                height: 100,
              }
        ) as DOMRect;
      },
    );
    render(
      <StatsChartReveal visitKey="day:1" cells="rect[data-date]">
        <svg>
          <text>Jan</text>
          <rect data-date="2026-01-01" />
        </svg>
      </StatsChartReveal>,
    );
    expect(screen.getByTestId("stats-graph-cover")).toHaveStyle({
      top: "20px",
      left: "30px",
      width: "120px",
      height: "70px",
    });
    expect(screen.getByText("Jan")).toBeVisible();
  });

  it("shows the final graph immediately for reduced motion", () => {
    vi.mocked(window.matchMedia).mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaQueryList);
    render(chart("day:1"));
    expect(screen.queryByTestId("stats-graph-cover")).toBeNull();
    expect(screen.getByRole("button")).toBeVisible();
  });

  it.each(["300ms", "0.3s"])(
    "counts using the Web %s token without flashing the target or leaking the previous period",
    (duration) => {
      document.documentElement.style.setProperty(
        "--motion-duration-splash",
        duration,
      );
      let tick!: FrameRequestCallback;
      vi.stubGlobal(
        "requestAnimationFrame",
        vi.fn((callback: FrameRequestCallback) => {
          tick = callback;
          return 1;
        }),
      );
      vi.stubGlobal("cancelAnimationFrame", vi.fn());
      const format = (value: number) => String(Math.round(value));
      const props = {
        value: 100,
        format,
        visitKey: "day:1",
        entered: true,
        reducedMotion: false,
      };
      const view = render(<StatsMetricValue {...props} />);
      expect(screen.getByLabelText("100")).toHaveTextContent(/^0$/);
      act(() => tick(0));
      act(() => tick(300));
      expect(screen.getByLabelText("100")).toHaveTextContent(/^88$/);
      act(() => tick(600));
      expect(screen.getByLabelText("100")).toHaveTextContent(/^100$/);
      view.rerender(
        <StatsMetricValue {...props} visitKey="week:2" value={null} />,
      );
      expect(screen.getByText("—")).toBeVisible();
      view.rerender(
        <StatsMetricValue {...props} visitKey="week:2" value={50} />,
      );
      expect(screen.getByLabelText("50")).toHaveTextContent(/^0$/);
      view.rerender(<StatsMetricValue {...props} value={50} reducedMotion />);
      expect(screen.getByLabelText("50")).toHaveTextContent(/^50$/);
    },
  );
});

it("preserves the viewed section across delayed layouts until new scroll intent", () => {
  function Report({ scope = "account-a" }) {
    const { scrollRef, contentRef, capture } = useStatsScrollContinuity(scope);
    return (
      <section ref={scrollRef} data-testid="scroll">
        <div ref={contentRef}>
          <button onClick={capture}>Week</button>
          <div data-stats-section="activity">Activity</div>
        </div>
      </section>
    );
  }
  const view = render(<Report />);
  const scroll = screen.getByTestId("scroll");
  const activity = screen.getByText("Activity");
  let sectionOffset = 600;
  vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue({
    top: 0,
  } as DOMRect);
  vi.spyOn(activity, "getBoundingClientRect").mockImplementation(
    () =>
      ({
        top: sectionOffset - scroll.scrollTop,
        bottom: sectionOffset + 300 - scroll.scrollTop,
      }) as DOMRect,
  );
  Object.defineProperty(scroll, "scrollHeight", { value: 1400 });
  scroll.scrollTop = 500;
  fireEvent.click(screen.getByText("Week"));
  expect(scroll.firstElementChild).toHaveStyle({ minHeight: "1400px" });
  sectionOffset = 720;
  act(() => resize());
  expect(scroll.scrollTop).toBe(620);
  fireEvent.wheel(scroll);
  sectionOffset = 800;
  act(() => resize());
  expect(scroll.scrollTop).toBe(620);
  view.rerender(<Report scope="account-b" />);
  expect(scroll.scrollTop).toBe(0);
});

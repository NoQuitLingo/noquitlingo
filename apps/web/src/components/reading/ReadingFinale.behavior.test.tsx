import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReadingFinale, ReadingFinaleFooter } from "./ReadingFinale";

const burst = vi.hoisted(() => Object.assign(vi.fn(), { reset: vi.fn() }));
vi.mock("canvas-confetti", () => ({ default: { create: () => burst } }));
const book = {
  item_db_id: 1,
  item_id: "book.epub",
  item_type: "book",
  title: "The actual book",
  mode_capabilities: {},
};
let reduced = false;
beforeEach(() => {
  vi.useFakeTimers();
  reduced = false;
  burst.mockClear();
  vi.stubGlobal("matchMedia", () => ({
    matches: reduced,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function mount(enabled = true, exitReader = true) {
  const onExit = vi.fn();
  function Route() {
    const [reading, setReading] = useState(true);
    return reading ? (
      <ReadingFinale
        enabled={enabled}
        item={book}
        onExit={() => {
          onExit();
          if (exitReader) setReading(false);
        }}
      >
        <main data-reading-scroll-root data-testid="scroller">
          <p>Last paragraph</p>
          <ReadingFinaleFooter />
        </main>
      </ReadingFinale>
    ) : (
      <p>Book chapters</p>
    );
  }
  const view = render(<Route />);
  const stage = screen.getByTestId("reading-finale-stage");
  const scroller = screen.getByTestId("scroller");
  Object.defineProperties(stage, {
    clientWidth: { value: 1200 },
    clientHeight: { value: 800 },
  });
  Object.defineProperties(scroller, {
    clientHeight: { value: 500 },
    scrollHeight: { value: 1000 },
    scrollTop: { value: 0, writable: true },
  });
  return { ...view, stage, scroller, onExit };
}
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const progress = (stage: HTMLElement) =>
  Number(stage.style.getPropertyValue("--finale-pull-progress"));
function untilClosed(stage: HTMLElement) {
  for (let i = 0; i < 60 && stage.dataset.phase !== "celebrating"; i++)
    advance(16);
  expect(stage.dataset.phase).toBe("celebrating");
}
it("fills only the circle until release, celebrates, then exits reading after three seconds", () => {
  const { stage, scroller, onExit } = mount();
  fireEvent.wheel(scroller, { deltaY: 120 });
  expect(progress(stage)).toBe(0);
  scroller.scrollTop = 500;
  fireEvent.wheel(scroller, { deltaY: 40 });
  expect(progress(stage)).toBeGreaterThan(0);
  expect(progress(stage)).toBeLessThan(1);
  expect(stage.dataset.fold).toBe("0");
  expect(scroller.parentElement).toHaveStyle({ opacity: "1" });
  expect(
    screen.getByTestId("reading-finale-pull-progress-ring"),
  ).toBeInTheDocument();
  // Reaching readiness still does not animate until the wheel gesture ends.
  fireEvent.wheel(stage, { deltaY: 100 });
  expect(progress(stage)).toBe(1);
  expect(stage.dataset.fold).toBe("0");
  expect(burst).not.toHaveBeenCalled();
  advance(150);
  untilClosed(stage);
  expect(screen.getByRole("status")).toHaveTextContent(book.title);
  expect(scroller.parentElement?.inert).toBe(true);
  expect(scroller.parentElement).toHaveStyle({ opacity: "0" });
  expect(burst).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Open book again")).not.toBeInTheDocument();
  expect(screen.getByTestId("reading-finale-sheet")).toBeInTheDocument();
  // jsdom does not reflect inert as an attribute; count outside that subtree.
  expect(
    Array.from(stage.querySelectorAll("button")).filter(
      (button) => !scroller.parentElement?.contains(button),
    ),
  ).toEqual([screen.getByTestId("reading-finale-dismiss")]);
  advance(2900);
  expect(onExit).not.toHaveBeenCalled();
  advance(100);
  expect(onExit).toHaveBeenCalledOnce();
  expect(screen.getByText("Book chapters")).toBeInTheDocument();
  expect(screen.queryByTestId("reading-finale-stage")).not.toBeInTheDocument();
  expect(screen.queryByText("Last paragraph")).not.toBeInTheDocument();
});
it("keeps the cover portrait-shaped throughout the committed animation", () => {
  const { stage, scroller } = mount();
  fireEvent.click(screen.getByTestId("reading-finale-trigger"));
  const folds = new Set<number>();
  for (let step = 0; step < 12; step++) {
    advance(48);
    folds.add(Number(stage.dataset.fold));
    expect(scroller.parentElement).toHaveStyle({ transform: "none" });
    const cover = stage.querySelector<HTMLElement>(".reader-finale-book")!;
    expect(
      parseFloat(cover.style.width) / parseFloat(cover.style.height),
    ).toBeCloseTo(2 / 3);
    const scale = cover.style.transform
      .match(/scale\(([^)]+)\)/)?.[1]
      .split(",")
      .map(Number);
    expect(scale).toHaveLength(1);
    expect(scale![0]).toBeGreaterThanOrEqual(1);
    expect(
      stage.querySelector<HTMLElement>(".reader-finale-art")!.style.transform,
    ).toBe("");
  }
  expect(folds.size).toBeGreaterThan(4);
  untilClosed(stage);
});
it("cancels short pulls and requests one exit without reopening while navigation is pending", () => {
  const { stage, scroller, onExit, unmount } = mount(true, false);
  scroller.scrollTop = 500;
  fireEvent.wheel(scroller, { deltaY: 40 });
  advance(400);
  expect(progress(stage)).toBe(0);
  expect(stage.dataset.fold).toBe("0");
  expect(stage.dataset.phase).toBe("reading");
  fireEvent.click(screen.getByTestId("reading-finale-trigger"));
  untilClosed(stage);
  fireEvent.click(screen.getByTestId("reading-finale-dismiss"));
  fireEvent.click(screen.getByTestId("reading-finale-dismiss"));
  fireEvent.keyDown(window, { key: "Escape" });
  advance(5000);
  expect(onExit).toHaveBeenCalledOnce();
  expect(stage.dataset.phase).toBe("exiting");
  expect(scroller.parentElement).toHaveStyle({ opacity: "0" });
  unmount();

  const next = mount();
  fireEvent.click(screen.getByTestId("reading-finale-trigger"));
  untilClosed(next.stage);
  next.unmount();
  advance(5000);
  expect(next.onExit).not.toHaveBeenCalled();
});
it("waits for a full touch circle and release rather than animating during the pull", () => {
  const { stage, scroller } = mount();
  scroller.scrollTop = 500;
  const finger = (clientY: number) => [{ clientX: 100, clientY }];
  fireEvent.touchStart(scroller, { touches: finger(500) });
  fireEvent.touchMove(scroller, { touches: finger(450) });
  fireEvent.touchEnd(scroller);
  expect(progress(stage)).toBe(0);
  expect(stage.dataset.fold).toBe("0");
  fireEvent.touchStart(scroller, { touches: finger(500) });
  fireEvent.touchMove(scroller, { touches: finger(350) });
  expect(progress(stage)).toBe(1);
  expect(stage.dataset.fold).toBe("0");
  advance(500);
  expect(stage.dataset.phase).toBe("reading");
  fireEvent.touchEnd(scroller);
  untilClosed(stage);
});
it("supports reduced-motion completion and exit, and hides the trigger outside the final chapter", () => {
  reduced = true;
  const { stage, scroller, onExit, unmount } = mount();
  fireEvent.click(screen.getByTestId("reading-finale-trigger"));
  untilClosed(stage);
  expect(scroller.parentElement).toHaveStyle({ opacity: "0" });
  expect(burst).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onExit).toHaveBeenCalledOnce();
  expect(screen.getByText("Book chapters")).toBeInTheDocument();
  unmount();
  mount(false);
  expect(
    screen.queryByTestId("reading-finale-trigger"),
  ).not.toBeInTheDocument();
});

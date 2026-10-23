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
function mount(enabled = true) {
  const view = render(
    <ReadingFinale enabled={enabled} item={book}>
      <main data-reading-scroll-root data-testid="scroller">
        <p>Last paragraph</p>
        <ReadingFinaleFooter />
      </main>
    </ReadingFinale>,
  );
  const stage = screen.getByTestId("reading-finale-stage");
  const scroller = screen.getByTestId("scroller");
  Object.defineProperties(scroller, {
    clientHeight: { value: 500 },
    scrollHeight: { value: 1000 },
    scrollTop: { value: 0, writable: true },
  });
  return { ...view, stage, scroller };
}
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
function untilClosed(stage: HTMLElement) {
  for (let i = 0; i < 60 && stage.dataset.phase !== "celebrating"; i++)
    advance(16);
  expect(stage.dataset.phase).toBe("celebrating");
}
it("only pulls at the end, keeps moving past readiness, then restores the mounted reader after three seconds", () => {
  const { stage, scroller } = mount();
  fireEvent.wheel(scroller, { deltaY: 120 });
  expect(stage.dataset.fold).toBe("0");
  scroller.scrollTop = 500;
  fireEvent.wheel(scroller, { deltaY: 100 });
  const thresholdFold = Number(stage.dataset.fold);
  // The shrinking reader no longer covers the stationary mouse pointer.
  fireEvent.wheel(stage, { deltaY: 100 });
  expect(Number(stage.dataset.fold)).toBeGreaterThan(thresholdFold);
  advance(150);
  untilClosed(stage);
  expect(screen.getByRole("status")).toHaveTextContent(book.title);
  expect(scroller.parentElement?.inert).toBe(true);
  expect(burst).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Open book again")).not.toBeInTheDocument();
  advance(2900);
  expect(stage.dataset.phase).toBe("celebrating");
  advance(500);
  expect(stage.dataset.phase).toBe("reading");
  expect(screen.getByText("Last paragraph")).toBeInTheDocument();
  expect(scroller.parentElement?.inert).toBe(false);
});
it("cancels short pulls and retires an outside-dismissed timer before another celebration", () => {
  const { stage, scroller, unmount } = mount();
  scroller.scrollTop = 500;
  fireEvent.wheel(scroller, { deltaY: 40 });
  advance(400);
  expect(stage.dataset.phase).toBe("reading");
  expect(Number(stage.dataset.fold)).toBe(0);
  fireEvent.click(screen.getByTestId("reading-finale-trigger"));
  untilClosed(stage);
  advance(1000);
  fireEvent.click(screen.getByTestId("reading-finale-dismiss"));
  advance(320);
  fireEvent.click(screen.getByTestId("reading-finale-trigger"));
  untilClosed(stage);
  advance(2100);
  expect(stage.dataset.phase).toBe("celebrating");
  unmount();
  advance(5000);
  expect(screen.queryByTestId("reading-finale-stage")).not.toBeInTheDocument();
});
it("uses a particle-free reduced-motion close and hides the trigger outside a terminal chapter", () => {
  reduced = true;
  const { stage, unmount } = mount();
  fireEvent.click(screen.getByTestId("reading-finale-trigger"));
  untilClosed(stage);
  expect(burst).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  advance(160);
  expect(stage.dataset.phase).toBe("reading");
  unmount();
  mount(false);
  expect(
    screen.queryByTestId("reading-finale-trigger"),
  ).not.toBeInTheDocument();
});

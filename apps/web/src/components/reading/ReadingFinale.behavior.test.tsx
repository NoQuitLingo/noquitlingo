import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { ReadingFinale, ReadingFinaleFooter } from "./ReadingFinale";
import { BookFinaleProvider } from "./BookFinaleProvider";

const fixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => fixture.cache,
}));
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
  fixture.cache = new ClientReadCache(createMemoryCacheStorage());
  fixture.cache.setScope("account-a");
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
  cleanup();
  fixture.cache.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function mount(enabled = true, exitAfter?: Promise<void>) {
  const onExit = vi.fn();
  function Route() {
    const [reading, setReading] = useState(true);
    return reading ? (
      <ReadingFinale
        enabled={enabled}
        item={book}
        onExit={() => {
          onExit();
          if (exitAfter) return exitAfter.then(() => setReading(false));
          setReading(false);
        }}
      >
        <main data-reading-scroll-root data-testid="scroller">
          <p>Last paragraph</p>
          <ReadingFinaleFooter />
        </main>
      </ReadingFinale>
    ) : (
      <button>Actual Home screen</button>
    );
  }
  const view = render(
    <BookFinaleProvider>
      <Route />
    </BookFinaleProvider>,
  );
  const stage = screen.getByTestId("reading-finale-stage"),
    scroller = screen.getByTestId("scroller");
  Object.defineProperties(scroller, {
    clientHeight: { value: 500 },
    scrollHeight: { value: 1000 },
    scrollTop: { value: 0, writable: true },
  });
  return { ...view, stage, scroller, onExit };
}
const advance = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
  });
const progress = (stage: HTMLElement) =>
  Number(stage.style.getPropertyValue("--finale-pull-progress"));
async function untilClosed() {
  await act(async () => {});
  const overlay = screen.getByTestId("book-finale-overlay");
  Object.defineProperties(overlay, {
    clientWidth: { value: 1200, configurable: true },
    clientHeight: { value: 800, configurable: true },
  });
  for (let i = 0; i < 60 && overlay.dataset.phase !== "celebrating"; i++)
    await advance(16);
  expect(overlay.dataset.phase).toBe("celebrating");
  return overlay;
}
it("shows the return screen underneath the still-visible celebration, then removes only the overlay", async () => {
  const { stage, scroller, onExit } = mount();
  fireEvent.wheel(scroller, { deltaY: 120 });
  expect(progress(stage)).toBe(0);
  scroller.scrollTop = 500;
  fireEvent.wheel(scroller, { deltaY: 40 });
  expect(progress(stage)).toBeGreaterThan(0);
  expect(progress(stage)).toBeLessThan(1);
  expect(screen.queryByTestId("book-finale-overlay")).toBeNull();
  fireEvent.wheel(stage, { deltaY: 100 });
  expect(progress(stage)).toBe(1);
  expect(onExit).not.toHaveBeenCalled();
  expect(burst).not.toHaveBeenCalled();
  await advance(150);
  const overlay = await untilClosed();
  const destination = screen.getByText("Actual Home screen");
  expect(destination).toBeVisible();
  expect(screen.getByTestId("book-finale-underlay").inert).toBe(true);
  expect(screen.queryByText("Last paragraph")).toBeNull();
  expect(screen.queryByTestId("reading-finale-stage")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent(book.title);
  expect(burst).toHaveBeenCalledTimes(2);
  expect(overlay.querySelectorAll("button")).toHaveLength(1);
  expect(onExit).toHaveBeenCalledOnce();
  await advance(2900);
  expect(screen.getByTestId("book-finale-overlay")).toBe(overlay);
  await advance(100);
  expect(screen.queryByTestId("book-finale-overlay")).toBeNull();
  expect(screen.getByText("Actual Home screen")).toBe(destination);
  expect(screen.getByTestId("book-finale-underlay").inert).toBe(false);
  expect(onExit).toHaveBeenCalledOnce();
});
it("keeps the cover portrait-shaped throughout closing over the destination", async () => {
  mount();
  await act(async () => {
    fireEvent.click(screen.getByTestId("reading-finale-trigger"));
  });
  const overlay = screen.getByTestId("book-finale-overlay");
  Object.defineProperties(overlay, {
    clientWidth: { value: 1200, configurable: true },
    clientHeight: { value: 800, configurable: true },
  });
  expect(screen.getByText("Actual Home screen")).toBeVisible();
  const folds = new Set<number>();
  for (let step = 0; step < 12; step++) {
    await advance(48);
    folds.add(Number(overlay.dataset.fold));
    const cover = overlay.querySelector<HTMLElement>(".reader-finale-book")!;
    expect(
      parseFloat(cover.style.width) / parseFloat(cover.style.height),
    ).toBeCloseTo(2 / 3);
    const scale = cover.style.transform
      .match(/scale\(([^)]+)\)/)?.[1]
      .split(",")
      .map(Number);
    expect(scale).toHaveLength(1);
    expect(scale![0]).toBeGreaterThanOrEqual(1);
  }
  expect(folds.size).toBeGreaterThan(4);
  await untilClosed();
});
it("cancels a short pull; outside dismissal never navigates a second time", async () => {
  const { stage, scroller, onExit } = mount();
  scroller.scrollTop = 500;
  fireEvent.wheel(scroller, { deltaY: 40 });
  await advance(400);
  expect(progress(stage)).toBe(0);
  expect(onExit).not.toHaveBeenCalled();
  expect(screen.queryByTestId("book-finale-overlay")).toBeNull();
  fireEvent.click(screen.getByTestId("reading-finale-trigger"));
  await untilClosed();
  const destination = screen.getByText("Actual Home screen");
  fireEvent.click(screen.getByTestId("reading-finale-dismiss"));
  await advance(5000);
  expect(onExit).toHaveBeenCalledOnce();
  expect(screen.getByText("Actual Home screen")).toBe(destination);
  expect(screen.queryByTestId("book-finale-overlay")).toBeNull();
});
it("waits for a full touch circle and release before exiting Reading", async () => {
  const { stage, scroller, onExit } = mount();
  scroller.scrollTop = 500;
  const finger = (clientY: number) => [{ clientX: 100, clientY }];
  fireEvent.touchStart(scroller, { touches: finger(500) });
  fireEvent.touchMove(scroller, { touches: finger(450) });
  fireEvent.touchEnd(scroller);
  expect(progress(stage)).toBe(0);
  fireEvent.touchStart(scroller, { touches: finger(500) });
  fireEvent.touchMove(scroller, { touches: finger(350) });
  expect(progress(stage)).toBe(1);
  await advance(500);
  expect(onExit).not.toHaveBeenCalled();
  expect(screen.queryByTestId("book-finale-overlay")).toBeNull();
  fireEvent.touchEnd(scroller);
  await untilClosed();
  expect(onExit).toHaveBeenCalledOnce();
});
it("supports reduced motion and Escape, and hides nonterminal actions", async () => {
  reduced = true;
  const { onExit, unmount } = mount();
  fireEvent.click(screen.getByTestId("reading-finale-trigger"));
  await untilClosed();
  expect(burst).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(onExit).toHaveBeenCalledOnce();
  expect(screen.getByText("Actual Home screen")).toBeVisible();
  expect(screen.queryByTestId("book-finale-overlay")).toBeNull();
  unmount();
  mount(false);
  expect(screen.queryByTestId("reading-finale-trigger")).toBeNull();
});
it("holds an early dismissal until progress flush makes the destination available", async () => {
  let finish!: () => void;
  const flush = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { onExit } = mount(true, flush);
  await act(async () => {
    fireEvent.click(screen.getByTestId("reading-finale-trigger"));
  });
  fireEvent.click(screen.getByTestId("reading-finale-dismiss"));
  expect(screen.getByTestId("book-finale-overlay")).toBeInTheDocument();
  expect(screen.queryByText("Actual Home screen")).toBeNull();
  await act(async () => finish());
  expect(screen.queryByTestId("book-finale-overlay")).toBeNull();
  expect(screen.getByText("Actual Home screen")).toBeVisible();
  expect(onExit).toHaveBeenCalledOnce();
  expect(burst).not.toHaveBeenCalled();
});
it("withdraws artwork across account epochs and retires its timer on unmount", async () => {
  const { onExit, unmount } = mount();
  fireEvent.click(screen.getByTestId("reading-finale-trigger"));
  await untilClosed();
  act(() => {
    fixture.cache.setScope("account-b");
    fixture.cache.setScope("account-a");
  });
  expect(screen.queryByTestId("book-finale-overlay")).toBeNull();
  expect(screen.getByTestId("book-finale-underlay").inert).toBe(false);
  unmount();
  await advance(5000);
  expect(onExit).toHaveBeenCalledOnce();
});

import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourceShelfEntrance } from "./SourceShelfEntrance";

type CoverState = "loading" | "ready" | "unavailable";

function Shelf({
  state = "loading",
  offscreen = false,
  second = false,
}: {
  state?: CoverState;
  offscreen?: boolean;
  second?: boolean;
}) {
  return (
    <div data-source-library-scroll>
      <SourceShelfEntrance count={second ? 2 : 1}>
        <button aria-label="Open first book">
          <img
            src="/first.png"
            alt="First cover"
            data-shelf-cover
            data-client-media-state={state}
            data-offscreen={offscreen || undefined}
          />
          First book
        </button>
        {second ? (
          <button aria-label="Open second book">
            <img
              src="/second.png"
              alt="Second cover"
              data-shelf-cover
              data-client-media-state="loading"
            />
            Second book
          </button>
        ) : null}
      </SourceShelfEntrance>
    </div>
  );
}

async function nextFrame() {
  await act(async () => {
    // DOM mutations reach the observer before the browser's next frame.
    await Promise.resolve();
    vi.advanceTimersToNextFrame();
  });
}

function deferredDecode(image: HTMLImageElement) {
  let resolve!: () => void;
  const decode = vi.fn(
    () => new Promise<void>((complete) => (resolve = complete)),
  );
  Object.defineProperty(image, "decode", { value: decode });
  return { decode, complete: () => resolve() };
}

describe("SourceShelfEntrance", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return new DOMRect(0, this.dataset.offscreen ? 2000 : 0, 100, 150);
      },
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps the skeleton and inert cards until a visible cover loads and decodes", async () => {
    const { container, rerender } = render(<Shelf />);
    const image = screen.getByAltText("First cover") as HTMLImageElement;
    const pending = deferredDecode(image);

    await nextFrame();
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open first book" }),
    ).toBeNull();
    expect(container.querySelector("[inert]")).not.toBeNull();
    expect(pending.decode).not.toHaveBeenCalled();

    rerender(<Shelf state="ready" />);
    await nextFrame();
    expect(pending.decode).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toBeInTheDocument();

    await act(async () => pending.complete());
    // Decode completion alone must not replace the loading surface mid-frame.
    expect(screen.getByRole("status")).toBeInTheDocument();
    await nextFrame();

    const card = screen.getByRole("button", { name: "Open first book" });
    expect(within(card).getByAltText("First cover")).toBe(image);
    expect(screen.queryByRole("status")).toBeNull();
    expect(container.querySelector("[inert]")).toBeNull();
  });

  it.each(["unavailable", "offscreen"])(
    "does not wait for an %s cover",
    async (condition) => {
      render(
        <Shelf
          state={condition === "unavailable" ? "unavailable" : "loading"}
          offscreen={condition === "offscreen"}
        />,
      );
      await nextFrame();
      await nextFrame();
      expect(
        screen.getByRole("button", { name: "Open first book" }),
      ).toBeVisible();
      expect(screen.queryByRole("status")).toBeNull();
    },
  );

  it.each(["loading", "ready"] as const)(
    "bounds the wait when cover %s never completes",
    async (state) => {
      render(<Shelf state={state} />);
      if (state === "ready") {
        deferredDecode(screen.getByAltText("First cover") as HTMLImageElement);
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1999);
      });
      expect(screen.getByRole("status")).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(
        screen.getByRole("button", { name: "Open first book" }),
      ).toBeVisible();
    },
  );

  it("does not replay the entrance when paging adds a cold cover", async () => {
    const { rerender } = render(<Shelf state="ready" />);
    const image = screen.getByAltText("First cover");
    await nextFrame();
    await nextFrame();

    rerender(<Shelf state="ready" second />);
    expect(
      screen.getByRole("button", { name: "Open second book" }),
    ).toBeVisible();
    expect(screen.getByAltText("First cover")).toBe(image);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("rechecks a changed visible cohort before honoring an older decode", async () => {
    const { rerender } = render(<Shelf state="ready" />);
    const pending = deferredDecode(
      screen.getByAltText("First cover") as HTMLImageElement,
    );
    await nextFrame();

    rerender(<Shelf state="ready" second />);
    await act(async () => pending.complete());
    await nextFrame();
    await nextFrame();
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open first book" }),
    ).toBeNull();
  });

  it("cancels pending decode/frame work on unmount", async () => {
    const { unmount } = render(<Shelf state="ready" />);
    const pending = deferredDecode(
      screen.getByAltText("First cover") as HTMLImageElement,
    );
    await nextFrame();
    unmount();
    await act(async () => pending.complete());
    expect(vi.getTimerCount()).toBe(0);
  });
});

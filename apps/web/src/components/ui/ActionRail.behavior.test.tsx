import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActionRail } from "./ActionRail";

function renderRail() {
  render(
    <ActionRail>
      <button>Chapters</button>
    </ActionRail>,
  );
  const rail = screen.getByRole("button", { name: "Chapters" }).parentElement!;
  Object.defineProperties(rail, {
    clientWidth: { value: 200 },
    scrollWidth: { value: 500 },
  });
  return rail;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(["ltr", "rtl"])(
  "leaves native wheel travel alone and rebounds at either physical edge (%s)",
  (dir) => {
    vi.useFakeTimers();
    const rail = renderRail();
    rail.style.direction = dir;
    const left = dir === "rtl" ? -300 : 0;
    // Chromium can advance scrollLeft before delivering a passive wheel
    // event. This wheel ended near the boundary, not beyond it.
    rail.scrollLeft = left + 285;
    fireEvent.wheel(rail, { deltaX: 40 });
    expect(rail.style.transform).toBe("");
    for (const [x, delta] of [
      [left, -80],
      [left + 300, 80],
    ] as const) {
      rail.scrollLeft = x;
      // No preventDefault: the rail must not take over normal scrolling.
      expect(fireEvent.wheel(rail, { deltaX: delta, cancelable: true })).toBe(
        true,
      );
      const shift = Number(
        rail.style.transform.match(/translateX\(([-\d.]+)px\)/)?.[1],
      );
      expect(Math.sign(shift)).toBe(-Math.sign(delta));
      expect(Math.abs(shift)).toBeLessThan(Math.abs(delta));
      vi.runAllTimers();
      expect(rail.style.transform).toBe("");
    }
  },
);

it("does not move the row for vertical scrolling, zoom or reduced motion", () => {
  const preference = {
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal("matchMedia", () => preference);
  const rail = renderRail();
  fireEvent.wheel(rail, { deltaX: -2, deltaY: -50 });
  fireEvent.wheel(rail, { deltaX: -80, ctrlKey: true });
  expect(rail.style.transform).toBe("");
  preference.matches = true;
  fireEvent.wheel(rail, { deltaX: -80 });
  expect(rail.style.transform).toBe("");
});

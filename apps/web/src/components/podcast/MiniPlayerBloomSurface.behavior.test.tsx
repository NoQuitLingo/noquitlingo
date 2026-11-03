import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MiniPlayerBloomSurface } from "./MiniPlayerBloomSurface";

const gpu = vi.hoisted(() => ({
  draw: vi.fn(),
  layout: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("./miniPlayerBloomRenderer", () => ({
  createBloomRenderer: () => gpu,
}));
let frames: Map<number, FrameRequestCallback>;
let next: number;
let reduced: MediaQueryList;
let intersection: (entries: { isIntersecting: boolean }[]) => void;

beforeEach(() => {
  frames = new Map();
  next = 0;
  vi.clearAllMocks();
  reduced = Object.assign(new EventTarget(), {
    matches: false,
  }) as MediaQueryList;
  vi.stubGlobal("matchMedia", () => reduced);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++next, callback);
    return next;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof intersection) {
        intersection = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: 350,
    height: 56,
    bottom: 56,
    right: 350,
    toJSON() {},
  });
  vi.spyOn(window, "getComputedStyle").mockReturnValue({
    getPropertyValue: () => "255 255 255",
  } as unknown as CSSStyleDeclaration);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function view(playing: boolean) {
  return (
    <MiniPlayerBloomSurface artworkKey="cover-a" playing={playing}>
      <img
        alt=""
        src="blob:cover-a"
        data-mini-player-artwork
        data-client-media-state="ready"
      />
    </MiniPlayerBloomSurface>
  );
}
function admit(container: HTMLElement) {
  const image = container.querySelector("img")!;
  Object.defineProperties(image, {
    complete: { value: true },
    naturalWidth: { value: 600 },
    naturalHeight: { value: 600 },
  });
  fireEvent.load(image);
  act(() => intersection([{ isIntersecting: true }]));
  return image;
}
function tick(time: number) {
  act(() => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(time));
  });
}

it("freezes its clock on pause, invisibility and reduced motion, then retires frames on unmount", () => {
  const result = render(view(true));
  admit(result.container);
  tick(100);
  tick(116);
  const time = gpu.draw.mock.lastCall![0];
  expect(time).toBeGreaterThan(8.3);
  result.rerender(view(false));
  tick(500);
  expect(gpu.draw).toHaveBeenLastCalledWith(time);
  expect(frames.size).toBe(0);
  result.rerender(view(true));
  act(() => intersection([{ isIntersecting: false }]));
  tick(600);
  expect(frames.size).toBe(0);
  act(() => {
    intersection([{ isIntersecting: true }]);
    Object.defineProperty(reduced, "matches", { value: true });
    reduced.dispatchEvent(new Event("change"));
  });
  tick(700);
  expect(frames.size).toBe(0);
  result.unmount();
  expect(gpu.dispose).toHaveBeenCalledOnce();
});

it("clears the GPU image immediately when the displayed artwork loses admission", async () => {
  const result = render(view(true));
  const image = admit(result.container);
  tick(100);
  await act(async () => {
    image.dataset.clientMediaState = "unavailable";
  });
  expect(gpu.dispose).toHaveBeenCalledOnce();
  expect(result.container.querySelector("canvas")!.style.visibility).toBe(
    "hidden",
  );
  expect(frames.size).toBe(0);
});

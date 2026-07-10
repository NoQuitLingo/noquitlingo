import { describe, expect, it, vi } from "vitest";
import {
  getSegmentBookmarkButtonClass,
  getSegmentBookmarkIconClass,
  getNextTranscriptWindow,
  stabilizeActiveSegmentCenter,
  shouldStabilizeActiveSegmentCenter,
  scrollActiveSegmentIntoView,
} from "./audioContentRendererHelpers";

describe("scrollActiveSegmentIntoView", () => {
  it("forces the active segment to the transcript center", () => {
    const handle = {
      scrollIntoView: vi.fn(),
      scrollToIndex: vi.fn(),
    };

    scrollActiveSegmentIntoView(handle, 482);

    expect(handle.scrollToIndex).toHaveBeenCalledWith({
      index: 482,
      align: "center",
      behavior: "auto",
    });
    expect(handle.scrollIntoView).not.toHaveBeenCalled();
  });
});

describe("shouldStabilizeActiveSegmentCenter", () => {
  it("retries centering for non-adjacent jumps", () => {
    expect(shouldStabilizeActiveSegmentCenter(40, 480)).toBe(true);
    expect(shouldStabilizeActiveSegmentCenter(-1, 480)).toBe(true);
  });

  it("skips retry loop for normal adjacent playback", () => {
    expect(shouldStabilizeActiveSegmentCenter(40, 41)).toBe(false);
    expect(shouldStabilizeActiveSegmentCenter(40, 40)).toBe(false);
  });
});

describe("stabilizeActiveSegmentCenter", () => {
  it("keeps correcting until the target is centered", () => {
    const scheduled: FrameRequestCallback[] = [];
    const scroll = vi.fn();
    const isCentered = vi
      .fn<() => boolean>()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);

    stabilizeActiveSegmentCenter({
      isCentered,
      scroll,
      requestFrame: (callback) => {
        scheduled.push(callback);
        return scheduled.length;
      },
      cancelFrame: vi.fn(),
      maxAttempts: 6,
    });

    expect(scroll).not.toHaveBeenCalled();

    scheduled.shift()?.(0);
    expect(scroll).toHaveBeenCalledTimes(1);

    scheduled.shift()?.(0);
    expect(scroll).toHaveBeenCalledTimes(2);

    scheduled.shift()?.(0);
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it("bounds default far-jump correction work to eight frames", () => {
    const scheduled: FrameRequestCallback[] = [];
    const scroll = vi.fn();

    stabilizeActiveSegmentCenter({
      isCentered: () => false,
      scroll,
      requestFrame: (callback) => {
        scheduled.push(callback);
        return scheduled.length;
      },
      cancelFrame: vi.fn(),
    });

    while (scheduled.length > 0) {
      scheduled.shift()?.(0);
    }

    expect(scroll).toHaveBeenCalledTimes(8);
  });
});

describe("getNextTranscriptWindow", () => {
  it("resets the rendered transcript window around a far jump target", () => {
    expect(
      getNextTranscriptWindow({
        activeSegmentIndex: 480,
        visibleStart: 0,
        visibleCount: 120,
        segmentsLength: 1000,
      }),
    ).toEqual({
      start: 440,
      count: 120,
    });
  });

  it("keeps expanding the current transcript window for nearby playback", () => {
    expect(
      getNextTranscriptWindow({
        activeSegmentIndex: 110,
        visibleStart: 0,
        visibleCount: 120,
        segmentsLength: 1000,
      }),
    ).toEqual({
      start: 0,
      count: 240,
    });
  });
});

describe("segment bookmark affordance", () => {
  it("changes only the icon fill when a segment is bookmarked", () => {
    expect(getSegmentBookmarkButtonClass(true)).not.toContain("bg-");
    expect(getSegmentBookmarkButtonClass(false)).not.toContain("bg-");
    expect(getSegmentBookmarkIconClass(false)).toContain("fill-surface-card");
    expect(getSegmentBookmarkIconClass(true)).toContain("fill-text-primary");
  });
});

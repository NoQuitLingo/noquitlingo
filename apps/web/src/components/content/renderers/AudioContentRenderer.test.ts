import { describe, expect, it, vi } from "vitest";
import {
  getNextTranscriptWindow,
  scrollActiveSegmentIntoView,
} from "./AudioContentRenderer";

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

import { describe, expect, it } from "vitest";
import {
  getActiveSegmentScrollOptions,
  getNextTranscriptWindow,
} from "./AudioContentRenderer";

describe("getActiveSegmentScrollOptions", () => {
  it("uses non-animated scrolling for active segment follow", () => {
    expect(getActiveSegmentScrollOptions()).toEqual({
      behavior: "auto",
      block: "center",
    });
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

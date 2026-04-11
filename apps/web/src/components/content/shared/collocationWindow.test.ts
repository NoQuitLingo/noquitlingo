import { describe, expect, it } from "vitest";

import {
  COLLOCATION_SEGMENT_VISIBILITY_RADIUS,
  getCollocationVisibilitySegmentRange,
  getCollocationVisibilitySegmentRanges,
  snapSegmentRangeToVisibilityBuckets,
  isSegmentWithinCollocationVisibilityRange,
} from "./collocationWindow";

describe("getCollocationVisibilitySegmentRange", () => {
  it("covers the active segment and 12 neighbors on each side when room allows", () => {
    expect(
      getCollocationVisibilitySegmentRange({
        activeSegmentIndex: 20,
        segmentsLength: 100,
      }),
    ).toEqual({
      start: 8,
      end: 33,
    });
  });

  it("clamps to the transcript bounds near the beginning", () => {
    expect(
      getCollocationVisibilitySegmentRange({
        activeSegmentIndex: 2,
        segmentsLength: 100,
      }),
    ).toEqual({
      start: 0,
      end: 15,
    });
  });

  it("uses the shared visibility radius constant", () => {
    expect(COLLOCATION_SEGMENT_VISIBILITY_RADIUS).toBe(12);
  });
});

describe("isSegmentWithinCollocationVisibilityRange", () => {
  it("returns true only for segments inside the active +/- 12 window", () => {
    expect(
      isSegmentWithinCollocationVisibilityRange({
        segmentIndex: 18,
        activeSegmentIndex: 20,
        segmentsLength: 100,
      }),
    ).toBe(true);

    expect(
      isSegmentWithinCollocationVisibilityRange({
        segmentIndex: 34,
        activeSegmentIndex: 20,
        segmentsLength: 100,
      }),
    ).toBe(false);
  });

  it("also keeps viewport-visible segments eligible even when they are far from the active sentence", () => {
    expect(
      isSegmentWithinCollocationVisibilityRange({
        segmentIndex: 72,
        activeSegmentIndex: 20,
        segmentsLength: 100,
        viewportRange: {
          start: 70,
          end: 76,
        },
      }),
    ).toBe(true);
  });
});

describe("getCollocationVisibilitySegmentRanges", () => {
  it("returns separate active and viewport ranges when the user scrolls far away", () => {
    expect(
      getCollocationVisibilitySegmentRanges({
        activeSegmentIndex: 20,
        segmentsLength: 100,
        viewportRange: {
          start: 70,
          end: 76,
        },
      }),
    ).toEqual([
      { start: 8, end: 33 },
      { start: 70, end: 76 },
    ]);
  });

  it("merges overlapping active and viewport ranges into one contiguous load window", () => {
    expect(
      getCollocationVisibilitySegmentRanges({
        activeSegmentIndex: 20,
        segmentsLength: 100,
        viewportRange: {
          start: 24,
          end: 30,
        },
      }),
    ).toEqual([{ start: 8, end: 33 }]);
  });
});

describe("snapSegmentRangeToVisibilityBuckets", () => {
  it("expands a visible range to stable 12-segment buckets for loading", () => {
    expect(
      snapSegmentRangeToVisibilityBuckets(
        {
          start: 13,
          end: 26,
        },
        100,
      ),
    ).toEqual({
      start: 12,
      end: 36,
    });
  });

  it("clamps bucket expansion to the transcript bounds", () => {
    expect(
      snapSegmentRangeToVisibilityBuckets(
        {
          start: 92,
          end: 100,
        },
        100,
      ),
    ).toEqual({
      start: 84,
      end: 100,
    });
  });
});

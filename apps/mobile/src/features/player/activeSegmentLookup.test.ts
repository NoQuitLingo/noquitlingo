import { describe, expect, it } from "vitest";

import {
  findActiveSegmentIndexByTime,
  getReusableActiveSegmentPreviousIndex,
} from "./activeSegmentLookup";

const segments = [
  { id: "a", startTime: 0, endTime: 10 },
  { id: "b", startTime: 10.5, endTime: 20 },
  { id: "c", startTime: 21, endTime: 30 },
];

describe("findActiveSegmentIndexByTime", () => {
  it("prefers the previous index when it still contains the current time", () => {
    const overlappingSegments = [
      { id: "a", startTime: 0, endTime: 10 },
      { id: "b", startTime: 5, endTime: 15 },
      { id: "c", startTime: 15, endTime: 20 },
    ];

    expect(
      findActiveSegmentIndexByTime(overlappingSegments, 7, {
        previousIndex: 1,
      }),
    ).toBe(1);
  });

  it("checks neighboring previous indexes before falling back", () => {
    expect(
      findActiveSegmentIndexByTime(segments, 21.1, { previousIndex: 1 }),
    ).toBe(2);
    expect(
      findActiveSegmentIndexByTime(segments, 19.9, { previousIndex: 2 }),
    ).toBe(1);
  });

  it("finds a segment by binary searching sorted start times", () => {
    expect(findActiveSegmentIndexByTime(segments, 24)).toBe(2);
  });

  it("finds long overlapping segments that start before later non-matches", () => {
    expect(
      findActiveSegmentIndexByTime(
        [
          { id: "long", startTime: 0, endTime: 100 },
          { id: "short", startTime: 10, endTime: 20 },
        ],
        50,
      ),
    ).toBe(0);
  });

  it("uses the default tolerance at segment boundaries", () => {
    expect(findActiveSegmentIndexByTime(segments, 10.15)).toBe(0);
    expect(findActiveSegmentIndexByTime(segments, 10.25)).toBeNull();
  });

  it("respects custom tolerance values", () => {
    expect(
      findActiveSegmentIndexByTime(segments, 10.25, { toleranceSeconds: 0.3 }),
    ).toBe(0);
  });

  it("returns null for gaps and out-of-range times", () => {
    expect(findActiveSegmentIndexByTime(segments, 20.5)).toBeNull();
    expect(findActiveSegmentIndexByTime(segments, 35)).toBeNull();
    expect(findActiveSegmentIndexByTime([], 5)).toBeNull();
  });
});

describe("getReusableActiveSegmentPreviousIndex", () => {
  it("reuses a previous index only for the same segment array", () => {
    expect(getReusableActiveSegmentPreviousIndex(segments, segments, 1)).toBe(1);

    const rebuiltSegments = segments.map((segment) => ({ ...segment }));
    expect(
      getReusableActiveSegmentPreviousIndex(rebuiltSegments, segments, 1),
    ).toBeNull();
  });

  it("rejects missing or out-of-range previous indexes", () => {
    expect(
      getReusableActiveSegmentPreviousIndex(segments, segments, null),
    ).toBeNull();
    expect(getReusableActiveSegmentPreviousIndex(segments, segments, 9)).toBeNull();
  });
});

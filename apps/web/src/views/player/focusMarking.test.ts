import { describe, expect, it } from "vitest";

import {
  DEFAULT_UNCLEAR_MARK_REWIND_SECONDS,
  MIN_FOCUS_REPLAY_WINDOW_SECONDS,
  getReplayWindowSegmentIndexes,
  pickSegmentForUnclearMark,
  resolveUnclearMarkReplaySelection,
  resolveReplayWindowForSegment,
  resolveUnclearMarkAnchorTime,
} from "./focusMarking";

const segments = [
  { index: 0, startTime: 0, endTime: 2.5 },
  { index: 1, startTime: 2.5, endTime: 6.9 },
  { index: 2, startTime: 7.0, endTime: 10.1 },
];

describe("resolveUnclearMarkAnchorTime", () => {
  it("rewinds current time by default seconds", () => {
    expect(resolveUnclearMarkAnchorTime(9)).toBe(
      9 - DEFAULT_UNCLEAR_MARK_REWIND_SECONDS,
    );
  });

  it("never returns negative time", () => {
    expect(resolveUnclearMarkAnchorTime(1.2, 5)).toBe(0);
  });
});

describe("pickSegmentForUnclearMark", () => {
  it("picks previous sentence when key is pressed near sentence end", () => {
    const anchorTime = resolveUnclearMarkAnchorTime(7.05, 4);
    const picked = pickSegmentForUnclearMark(segments, anchorTime);
    expect(picked?.index).toBe(1);
  });

  it("falls back to nearest previous segment for timestamp gaps", () => {
    const picked = pickSegmentForUnclearMark(segments, 6.95);
    expect(picked?.index).toBe(1);
  });

  it("returns first segment when anchor is before subtitle start", () => {
    const picked = pickSegmentForUnclearMark(segments, 0);
    expect(picked?.index).toBe(0);
  });
});

describe("resolveReplayWindowForSegment", () => {
  it("keeps the original segment when duration is long enough", () => {
    const window = resolveReplayWindowForSegment(segments, segments[1]);
    expect(window.startTime).toBe(2.5);
    expect(window.endTime).toBe(6.9);
  });

  it("expands to neighboring segments for very short sentence duration", () => {
    const shortSegments = [
      { index: 0, startTime: 0, endTime: 1.2 },
      { index: 1, startTime: 1.2, endTime: 2.0 },
      { index: 2, startTime: 2.0, endTime: 3.1 },
    ];

    const window = resolveReplayWindowForSegment(
      shortSegments,
      shortSegments[1],
    );
    expect(window.endTime - window.startTime).toBeGreaterThanOrEqual(
      MIN_FOCUS_REPLAY_WINDOW_SECONDS,
    );
    expect(window.startTime).toBe(0);
    expect(window.endTime).toBe(3.1);
  });
});

describe("getReplayWindowSegmentIndexes", () => {
  it("returns only segments overlapping the exact replay window", () => {
    expect(
      getReplayWindowSegmentIndexes(segments, {
        startTime: 3.05,
        endTime: 9.05,
      }),
    ).toEqual([1, 2]);
  });

  it("does not reveal segments that only touch a replay boundary", () => {
    expect(
      getReplayWindowSegmentIndexes(segments, {
        startTime: 2.5,
        endTime: 7,
      }),
    ).toEqual([1]);
  });
});

describe("resolveUnclearMarkReplaySelection", () => {
  it("keeps the active sentence even when rewind anchor is in previous subtitle", () => {
    const selection = resolveUnclearMarkReplaySelection(segments, 7.05, 4);
    expect(selection.targetSegment?.index).toBe(2);
    expect(selection.replayWindow?.startTime).toBe(3.05);
    expect(selection.replayWindow?.endTime).toBeCloseTo(9.05, 6);
  });

  it("caps replay end near the mark time for long sentences", () => {
    const longSegments = [{ index: 0, startTime: 0, endTime: 20 }];
    const selection = resolveUnclearMarkReplaySelection(longSegments, 12, 4);
    expect(selection.replayWindow?.startTime).toBe(8);
    expect(selection.replayWindow?.endTime).toBeCloseTo(14, 6);
  });

  it("rewinds within the same long sentence instead of jumping to sentence start", () => {
    const longSegments = [{ index: 7, startTime: 2060, endTime: 2085 }];
    const selection = resolveUnclearMarkReplaySelection(longSegments, 2070, 4);
    expect(selection.targetSegment?.index).toBe(7);
    expect(selection.anchorTime).toBe(2066);
    expect(selection.replayWindow?.startTime).toBe(2066);
    expect(selection.replayWindow?.endTime).toBeCloseTo(2072, 6);
  });

  it("returns null replay window when segment list is empty", () => {
    const selection = resolveUnclearMarkReplaySelection([], 8.4, 4);
    expect(selection.targetSegment).toBeNull();
    expect(selection.replayWindow).toBeNull();
    expect(selection.anchorTime).toBe(4.4);
  });
});

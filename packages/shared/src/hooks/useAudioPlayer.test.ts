import { describe, expect, it } from "vitest";

import {
  buildActiveSegmentLookup,
  findActiveSegmentIndex,
  type AudioSegment,
} from "./useAudioPlayer";

const segment = (
  index: number,
  startTime: number,
  endTime: number,
): AudioSegment => ({
  index,
  text: `segment ${index}`,
  sentences: [`segment ${index}`],
  startTime,
  endTime,
});

describe("findActiveSegmentIndex", () => {
  it("uses an indexed lookup for monotonic non-overlapping segments", () => {
    const segments = [segment(0, 0, 2), segment(1, 2.5, 4), segment(2, 5, 7)];
    const lookup = buildActiveSegmentLookup(segments);

    expect(lookup.canUseIndexedLookup).toBe(true);
    expect(findActiveSegmentIndex(5.2, lookup, 0.35)).toBe(2);
  });

  it("falls back to robust selection for unsorted segments", () => {
    const segments = [segment(0, 5, 7), segment(1, 0, 3)];
    const lookup = buildActiveSegmentLookup(segments);

    expect(lookup.canUseIndexedLookup).toBe(false);
    expect(findActiveSegmentIndex(5.5, lookup, 0.35)).toBe(0);
  });

  it("preserves overlap tie-breaking by latest start then later end then original index", () => {
    const segments = [
      segment(0, 0, 5),
      segment(1, 2, 4),
      segment(2, 2, 6),
      segment(3, 2, 6),
    ];
    const lookup = buildActiveSegmentLookup(segments);

    expect(lookup.canUseIndexedLookup).toBe(false);
    expect(findActiveSegmentIndex(2.5, lookup, 0.35)).toBe(3);
  });

  it("preserves tolerance, invalid end, and past-end behavior", () => {
    const segments = [segment(0, 0, 1), segment(1, 2, 1.5), segment(2, 3, 5)];
    const lookup = buildActiveSegmentLookup(segments);

    expect(findActiveSegmentIndex(1.8, lookup, 0.35)).toBe(1);
    expect(findActiveSegmentIndex(2.02, lookup, 0.35)).toBe(1);
    expect(findActiveSegmentIndex(8, lookup, 0.35)).toBe(2);
  });

  it("keeps the previous segment active through internal timestamp gaps", () => {
    const segments = [segment(0, 0, 1), segment(1, 3, 4)];
    const lookup = buildActiveSegmentLookup(segments);

    expect(findActiveSegmentIndex(1.5, lookup, 0.35)).toBe(0);
    expect(findActiveSegmentIndex(2.5, lookup, 0.35)).toBe(0);
    expect(findActiveSegmentIndex(2.7, lookup, 0.35)).toBe(1);
  });

  it("keeps the previous segment active through internal gaps in unsorted transcripts", () => {
    const segments = [segment(0, 5, 7), segment(1, 0, 3)];
    const lookup = buildActiveSegmentLookup(segments);

    expect(lookup.canUseIndexedLookup).toBe(false);
    expect(findActiveSegmentIndex(4, lookup, 0.35)).toBe(1);
  });
});

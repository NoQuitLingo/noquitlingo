import { describe, expect, it } from "vitest";

import {
  buildActiveSegmentLookup,
  findActiveSegmentIndex,
  getAudioPlayerErrorCode,
  resolveAudioLoopReplay,
  shouldReloadAudioSource,
  shouldResumeAfterSourceSwap,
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

describe("getAudioPlayerErrorCode", () => {
  it("distinguishes blocked playback without exposing an error message", () => {
    const blocked = new Error("https://private.example/audio?token=secret");
    blocked.name = "NotAllowedError";

    expect(getAudioPlayerErrorCode(blocked)).toBe("play_blocked");
    expect(getAudioPlayerErrorCode(new Error("provider stack"))).toBe(
      "playback_failed",
    );
  });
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

describe("shouldResumeAfterSourceSwap", () => {
  it("resumes when the previous source was actively playing", () => {
    expect(shouldResumeAfterSourceSwap(true, false)).toBe(true);
  });

  it("does not resume when previous source was paused", () => {
    expect(shouldResumeAfterSourceSwap(false, false)).toBe(false);
  });

  it("keeps explicit autoPlay behavior", () => {
    expect(shouldResumeAfterSourceSwap(false, true)).toBe(true);
  });
});

describe("shouldReloadAudioSource", () => {
  it("does not reload when browser absolute src equals relative audioUrl", () => {
    expect(
      shouldReloadAudioSource(
        "http://localhost:5173/api/content/audiobook/The%20Corroding/audio",
        "/api/content/audiobook/The%20Corroding/audio",
      ),
    ).toBe(false);
  });

  it("reloads when the target source changes", () => {
    expect(
      shouldReloadAudioSource(
        "http://localhost:5173/api/content/audiobook/The%20Corroding/audio",
        "/api/content/audiobook/The%20Corroding/audio?track=1",
      ),
    ).toBe(true);
  });
});

describe("resolveAudioLoopReplay", () => {
  const segments = [segment(8, 17, 21), segment(9, 21, 25)];

  it("reports a canonical segment-loop replay only at the loop boundary", () => {
    expect(
      resolveAudioLoopReplay({
        loopMode: "segment",
        loopSegmentIndex: 0,
        activeSegmentIndex: 0,
        segments,
        currentTime: 20.5,
        loopStart: null,
        loopEnd: null,
      }),
    ).toBeUndefined();

    expect(
      resolveAudioLoopReplay({
        loopMode: "segment",
        loopSegmentIndex: 0,
        activeSegmentIndex: 0,
        segments,
        currentTime: 20.98,
        loopStart: null,
        loopEnd: null,
      }),
    ).toEqual({
      mode: "segment",
      segmentIndex: 8,
      startTime: 17,
      endTime: 21,
    });
  });

  it("maps an A-B loop back to the segment containing its start", () => {
    expect(
      resolveAudioLoopReplay({
        loopMode: "ab",
        loopSegmentIndex: null,
        activeSegmentIndex: 0,
        segments,
        currentTime: 20.99,
        loopStart: 18,
        loopEnd: 21,
      }),
    ).toEqual({
      mode: "ab",
      segmentIndex: 8,
      startTime: 18,
      endTime: 21,
    });
  });
});

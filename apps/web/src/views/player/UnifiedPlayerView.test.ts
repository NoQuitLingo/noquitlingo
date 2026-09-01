import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  buildPlayerLookupSourceMeta,
  getDeferredCollocationLoadDelayMs,
  getPlayerCollocationDemandRanges,
  normalizePlayerLookupKeyWord,
  resolveSentenceNavigationAnchorIndex,
  shouldAutoPlayUnifiedPlayer,
} from "./UnifiedPlayerView";

describe("getPlayerCollocationDemandRanges", () => {
  it("ignores manual transcript scrolling while the Podcast transcript is masked", () => {
    expect(
      getPlayerCollocationDemandRanges({
        activeSegmentIndex: 50,
        transcriptMasked: true,
        segmentsLength: 100,
        sourceType: "podcast",
        transcriptVisibleRange: { start: 0, end: 10 },
      }),
    ).toEqual([{ start: 48, end: 53 }]);
  });

  it("keeps viewport demand for reading-style playback surfaces", () => {
    expect(
      getPlayerCollocationDemandRanges({
        activeSegmentIndex: 50,
        transcriptMasked: false,
        segmentsLength: 100,
        sourceType: "audiobook",
        transcriptVisibleRange: { start: 0, end: 10 },
      }),
    ).toEqual([
      { start: 0, end: 10 },
      { start: 38, end: 63 },
    ]);
  });
});

describe("getDeferredCollocationLoadDelayMs", () => {
  it("returns the remaining delay while a study basket jump grace period is active", () => {
    expect(getDeferredCollocationLoadDelayMs(1000, 720)).toBe(280);
  });

  it("returns zero once the grace period has elapsed", () => {
    expect(getDeferredCollocationLoadDelayMs(1000, 1200)).toBe(0);
  });
});

describe("shouldAutoPlayUnifiedPlayer", () => {
  it("auto-plays podcast intensive resume links from continue cards", () => {
    expect(
      shouldAutoPlayUnifiedPlayer({
        sourceType: "podcast",
        autoplay: "1",
        resume: "1",
      }),
    ).toBe(true);
  });

  it("does not auto-play ordinary podcast player opens", () => {
    expect(
      shouldAutoPlayUnifiedPlayer({
        sourceType: "podcast",
        autoplay: null,
        resume: null,
      }),
    ).toBe(false);
  });
});

describe("Podcast Clip Plan presentation", () => {
  it("opens only from the Study Basket trigger", () => {
    const source = readFileSync(
      new URL("./UnifiedPlayerView.tsx", import.meta.url),
      "utf8",
    );

    expect(source).toContain("setClipPlanOpenEpisodeId(");
    expect(source).toContain("nextOpen ? podcastReviewEpisodeId : null");
    expect(source).not.toContain("isPodcastCompletionState");
    expect(source).not.toContain("clipPlanPresentedEpisodeIdRef");
  });
});

describe("normalizePlayerLookupKeyWord", () => {
  it("keeps collocation lookup on the detected key word", () => {
    expect(normalizePlayerLookupKeyWord("  Economy  ")).toBe("economy");
    expect(normalizePlayerLookupKeyWord("budget   cuts")).toBe("budget cuts");
  });

  it("omits empty key words so phrase fallback behavior can apply", () => {
    expect(normalizePlayerLookupKeyWord("   ")).toBeUndefined();
    expect(normalizePlayerLookupKeyWord()).toBeUndefined();
  });
});

describe("buildPlayerLookupSourceMeta", () => {
  it("carries the podcast episode title into vocabulary lookup logging", () => {
    expect(
      buildPlayerLookupSourceMeta({
        sourceType: "podcast",
        sourceId: "podcast:22318:312",
        sourceTitle: "  The Knowledge Project  ",
      }),
    ).toEqual({
      sourceType: "podcast",
      sourceId: "podcast:22318:312",
      sourceTitle: "The Knowledge Project",
    });
  });
});

describe("resolveSentenceNavigationAnchorIndex", () => {
  const segments = [
    { index: 0, text: "One", sentences: ["One"], startTime: 30, endTime: 36 },
    { index: 1, text: "Two", sentences: ["Two"], startTime: 79, endTime: 84 },
    {
      index: 2,
      text: "Three",
      sentences: ["Three"],
      startTime: 85,
      endTime: 90,
    },
  ];

  it("uses the seek target segment instead of a stale keyboard navigation anchor", () => {
    expect(resolveSentenceNavigationAnchorIndex(segments, 80, 0)).toBe(1);
  });

  it("falls back to the previous segment when seeking into a timestamp gap", () => {
    expect(resolveSentenceNavigationAnchorIndex(segments, 84.5, 0)).toBe(1);
  });
});

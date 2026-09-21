import { describe, expect, it } from "vitest";

import {
  formatPodcastSkipSeconds,
  getPodcastSkipStepsForPlaybackRate,
  isPodcastPlaybackNearCompletion,
  PODCAST_COMPLETION_REMAINING_SECONDS,
} from "./podcastPlaybackControls";

describe("isPodcastPlaybackNearCompletion", () => {
  it("includes the exact five-second completion boundary", () => {
    expect(PODCAST_COMPLETION_REMAINING_SECONDS).toBe(5);
    expect(isPodcastPlaybackNearCompletion(95, 100)).toBe(true);
    expect(isPodcastPlaybackNearCompletion(94.999, 100)).toBe(false);
  });

  it("rejects unknown or invalid playback timing", () => {
    expect(isPodcastPlaybackNearCompletion(0, 0)).toBe(false);
    expect(isPodcastPlaybackNearCompletion(Number.NaN, 100)).toBe(false);
    expect(isPodcastPlaybackNearCompletion(95, Number.POSITIVE_INFINITY)).toBe(
      false,
    );
  });
});

describe("getPodcastSkipStepsForPlaybackRate", () => {
  it("keeps the existing media-time steps at 1x", () => {
    expect(getPodcastSkipStepsForPlaybackRate(1)).toEqual({
      backwardSeconds: 15,
      forwardSeconds: 30,
    });
  });

  it("uses smaller media-time steps at slower playback rates", () => {
    expect(getPodcastSkipStepsForPlaybackRate(0.5)).toEqual({
      backwardSeconds: 7.5,
      forwardSeconds: 15,
    });
    expect(getPodcastSkipStepsForPlaybackRate(0.75)).toEqual({
      backwardSeconds: 11.25,
      forwardSeconds: 22.5,
    });
  });

  it("uses larger media-time steps at faster playback rates", () => {
    expect(getPodcastSkipStepsForPlaybackRate(1.25)).toEqual({
      backwardSeconds: 18.75,
      forwardSeconds: 37.5,
    });
    expect(getPodcastSkipStepsForPlaybackRate(2)).toEqual({
      backwardSeconds: 30,
      forwardSeconds: 60,
    });
  });

  it("rounds variable mobile speed steps and falls back to 1x for invalid rates", () => {
    expect(getPodcastSkipStepsForPlaybackRate(1.33)).toEqual({
      backwardSeconds: 19.95,
      forwardSeconds: 39.9,
    });
    expect(getPodcastSkipStepsForPlaybackRate(Number.NaN)).toEqual({
      backwardSeconds: 15,
      forwardSeconds: 30,
    });
    expect(getPodcastSkipStepsForPlaybackRate(0)).toEqual({
      backwardSeconds: 15,
      forwardSeconds: 30,
    });
  });
});

describe("formatPodcastSkipSeconds", () => {
  it("renders fractional steps without trailing zeroes", () => {
    expect(formatPodcastSkipSeconds(7.5)).toBe("7.5");
    expect(formatPodcastSkipSeconds(11.25)).toBe("11.25");
    expect(formatPodcastSkipSeconds(15)).toBe("15");
  });
});

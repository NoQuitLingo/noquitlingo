import { describe, expect, it } from "vitest";
import { buildUnclearMarkPlaybackRequest } from "./studyBasketPlayback";

describe("buildUnclearMarkPlaybackRequest", () => {
  it("resets plain Play actions to 1x", () => {
    expect(
      buildUnclearMarkPlaybackRequest({
        startTime: 12,
        sentenceIndex: 3,
      }),
    ).toEqual({
      startTime: 12,
      sentenceIndex: 3,
      playbackRate: 1,
    });
  });

  it("keeps explicit slow playback rates", () => {
    expect(
      buildUnclearMarkPlaybackRequest({
        startTime: 12,
        sentenceIndex: 3,
        playbackRate: 0.6,
      }),
    ).toEqual({
      startTime: 12,
      sentenceIndex: 3,
      playbackRate: 0.6,
    });
  });
});

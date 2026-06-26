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

  it("starts from the sentence beginning when the mark is near the sentence start", () => {
    expect(
      buildUnclearMarkPlaybackRequest({
        startTime: 12.35,
        markedAtTime: 12.35,
        sentenceStartTime: 12,
        sentenceIndex: 3,
      }),
    ).toEqual({
      startTime: 12,
      sentenceIndex: 3,
      playbackRate: 1,
    });
  });

  it("starts from the sentence beginning when the mark is within three seconds of the sentence start", () => {
    expect(
      buildUnclearMarkPlaybackRequest({
        startTime: 14.5,
        markedAtTime: 14.5,
        sentenceStartTime: 12,
        sentenceIndex: 3,
      }),
    ).toEqual({
      startTime: 12,
      sentenceIndex: 3,
      playbackRate: 1,
    });
  });

  it("keeps the mark playback time when the mark is more than three seconds into the sentence", () => {
    expect(
      buildUnclearMarkPlaybackRequest({
        startTime: 15.2,
        markedAtTime: 15.2,
        sentenceStartTime: 12,
        sentenceIndex: 3,
        playbackRate: 0.8,
      }),
    ).toEqual({
      startTime: 15.2,
      sentenceIndex: 3,
      playbackRate: 0.8,
    });
  });

  it("uses the current subtitle sentence start when the saved mark index no longer resolves", () => {
    const params: Parameters<typeof buildUnclearMarkPlaybackRequest>[0] & {
      sentence: string;
      segments: Array<{
        index: number;
        text: string;
        sentences: string[];
        startTime: number;
        endTime: number;
      }>;
    } = {
      startTime: 2154,
      markedAtTime: 2154,
      sentenceIndex: 999,
      sentence: "This sentence starts earlier than the saved mark.",
      segments: [
        {
          index: 42,
          text: "This sentence starts earlier than the saved mark.",
          sentences: ["This sentence starts earlier than the saved mark."],
          startTime: 2152,
          endTime: 2158,
        },
      ],
    };

    expect(buildUnclearMarkPlaybackRequest(params)).toEqual({
      startTime: 2152,
      sentenceIndex: 999,
      playbackRate: 1,
    });
  });
});

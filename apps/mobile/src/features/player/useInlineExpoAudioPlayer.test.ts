import { describe, expect, it } from "vitest";

import {
  getInlineExpoAudioEffectivePositionMillis,
  getInlineExpoAudioSeekTargetMillis,
  getInlineExpoAudioStatusCommitDecision,
  INLINE_EXPO_AUDIO_UPDATE_INTERVAL_MS,
} from "./inlineExpoAudioPlayerTiming";

describe("INLINE_EXPO_AUDIO_UPDATE_INTERVAL_MS", () => {
  it("uses the same 250ms cadence as React position buckets", () => {
    expect(INLINE_EXPO_AUDIO_UPDATE_INTERVAL_MS).toBe(250);
  });
});

describe("getInlineExpoAudioSeekTargetMillis", () => {
  it("uses transcript fallback duration when audio duration is not available yet", () => {
    expect(
      getInlineExpoAudioSeekTargetMillis({
        targetSeconds: 120,
        audioDurationMillis: 1,
        fallbackDurationMillis: 495_000,
      }),
    ).toBe(120_000);
  });

  it("clamps to known audio duration when it is available", () => {
    expect(
      getInlineExpoAudioSeekTargetMillis({
        targetSeconds: 600,
        audioDurationMillis: 495_000,
        fallbackDurationMillis: 700_000,
      }),
    ).toBe(495_000);
  });
});

describe("getInlineExpoAudioStatusCommitDecision", () => {
  const previous = {
    positionBucket: 4,
    durationMillis: 120_000,
    isPlaying: true,
    isBuffering: false,
  };

  it("does not commit position state within the same 250ms bucket", () => {
    expect(
      getInlineExpoAudioStatusCommitDecision(previous, {
        positionMillis: 1_120,
        durationMillis: 120_010,
        isPlaying: true,
        isBuffering: false,
      }),
    ).toMatchObject({
      shouldCommitPositionMillis: false,
      shouldCommitDurationMillis: false,
      positionBucket: 4,
    });
  });

  it("commits position state when the 250ms bucket changes", () => {
    expect(
      getInlineExpoAudioStatusCommitDecision(previous, {
        positionMillis: 1_250,
        durationMillis: 120_010,
        isPlaying: true,
        isBuffering: false,
      }),
    ).toMatchObject({
      shouldCommitPositionMillis: true,
      shouldCommitDurationMillis: false,
      positionBucket: 5,
    });
  });

  it("commits position and duration state for material duration changes", () => {
    expect(
      getInlineExpoAudioStatusCommitDecision(previous, {
        positionMillis: 1_120,
        durationMillis: 121_000,
        isPlaying: true,
        isBuffering: false,
      }),
    ).toMatchObject({
      shouldCommitPositionMillis: true,
      shouldCommitDurationMillis: true,
      positionBucket: 4,
    });
  });

  it("commits the first known duration without applying the change threshold", () => {
    expect(
      getInlineExpoAudioStatusCommitDecision(
        { ...previous, positionBucket: 0, durationMillis: 0 },
        {
          positionMillis: 0,
          durationMillis: 200,
          isPlaying: true,
          isBuffering: false,
        },
      ),
    ).toMatchObject({
      shouldCommitPositionMillis: true,
      shouldCommitDurationMillis: true,
    });
  });

  it("commits position state when play or buffer state changes", () => {
    expect(
      getInlineExpoAudioStatusCommitDecision(previous, {
        positionMillis: 1_120,
        durationMillis: 120_010,
        isPlaying: false,
        isBuffering: false,
      }).shouldCommitPositionMillis,
    ).toBe(true);

    expect(
      getInlineExpoAudioStatusCommitDecision(previous, {
        positionMillis: 1_120,
        durationMillis: 120_010,
        isPlaying: true,
        isBuffering: true,
      }).shouldCommitPositionMillis,
    ).toBe(true);
  });
});

describe("getInlineExpoAudioEffectivePositionMillis", () => {
  it("uses the optimistic seek position while native playback has not reached it", () => {
    expect(
      getInlineExpoAudioEffectivePositionMillis({
        nativePositionMillis: 12_000,
        optimisticSeekPositionMillis: 60_000,
        optimisticSeekActive: true,
      }),
    ).toBe(60_000);
  });

  it("uses the native position when no optimistic seek is active", () => {
    expect(
      getInlineExpoAudioEffectivePositionMillis({
        nativePositionMillis: 12_000,
        optimisticSeekPositionMillis: 60_000,
        optimisticSeekActive: false,
      }),
    ).toBe(12_000);
  });
});

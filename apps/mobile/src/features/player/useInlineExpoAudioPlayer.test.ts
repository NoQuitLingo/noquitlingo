import { describe, expect, it } from "vitest";

import { getInlineExpoAudioSeekTargetMillis } from "./inlineExpoAudioPlayerTiming";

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

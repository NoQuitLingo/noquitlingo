import { describe, expect, it } from "vitest";
import { createPodcastClipShakeDetector } from "./podcastClipShakeDetector";

const strengths = [1, 2, 3, 4, 5] as const;

describe("podcast Clip shake strength", () => {
  it.each([
    { pulse: 0.85, expected: [1] },
    { pulse: 1.03, expected: [1, 2] },
    { pulse: 1.2, expected: [1, 2, 3] },
    { pulse: 1.4, expected: [1, 2, 3, 4] },
    { pulse: 1.6, expected: [1, 2, 3, 4, 5] },
  ])(
    "detects $pulse g only at configured strengths $expected",
    ({ pulse, expected }) => {
      const detectedAt = strengths.filter((strength) => {
        const detect = createPodcastClipShakeDetector(strength);
        return [0, pulse, -pulse, pulse]
          .map((x, index) => detect({ x, y: 0, z: 1, timestamp: index * 0.1 }))
          .at(-1);
      });
      expect(detectedAt).toEqual(expected);
    },
  );

  it("does not turn a bump and its rebound into a shake even at the gentlest setting", () => {
    const detect = createPodcastClipShakeDetector(1);
    const recognition = [0, 2, -2, 0].map((x, index) =>
      detect({ x, y: 0, z: 1, timestamp: index * 0.1 }),
    );
    expect(recognition).toEqual([false, false, false, false]);
  });
});

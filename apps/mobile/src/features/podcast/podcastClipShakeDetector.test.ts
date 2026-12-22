import type { PodcastClipShakeStrength } from "@noquitlingo/shared";
import { describe, expect, it } from "vitest";
import { createPodcastClipShakeDetector } from "./podcastClipShakeDetector";

function replay(strength: PodcastClipShakeStrength, samples: number[]) {
  const detect = createPodcastClipShakeDetector(strength);
  // Replay along gravity so even the smallest test pulse clears the tilt guard.
  return samples.map((pulse, index) =>
    detect({ x: 0, y: 0, z: 1 + pulse, timestamp: index * 0.02 }),
  );
}

describe("Podcast Clip shake detection", () => {
  it.each([
    { strength: 1, peak: 0.5 },
    { strength: 2, peak: 1.5 },
    { strength: 3, peak: 2.5 },
    { strength: 4, peak: 3.5 },
    { strength: 5, peak: 4.5 },
  ] as const)(
    "requires a $peak g peak for a single flick at strength $strength",
    ({ strength, peak }) => {
      const flick = (pulse: number) =>
        replay(strength, [0, pulse, pulse, -pulse, -pulse, 0]);
      expect(flick(peak - 0.01)).not.toContain(true);
      expect(flick(peak).filter(Boolean)).toHaveLength(1);
    },
  );

  it("recognizes a deliberate reversal when listening starts mid-motion", () => {
    const detect = createPodcastClipShakeDetector(3);
    // The phone is already moving sideways when the foreground listener starts.
    const motion = (xs: number[], start: number) =>
      xs.map((x, i) => detect({ x, y: 0, z: 1, timestamp: start + i * 0.02 }));
    expect(motion([2.9, 3, -2.9, -3], 0)).toEqual([false, false, false, true]);
    // Never pair the end of one listening interval with the next.
    expect(motion([3, 3], 1)).not.toContain(true);
    expect(motion([-3, -3], 2)).not.toContain(true);
  });

  it("does not mistake weak motion or returning to rest for a cold-start shake", () => {
    const detect = createPodcastClipShakeDetector(3);
    const recognition = [2, 2, -2, -2, 0, 3, 3, 0, 0].map((x, i) =>
      detect({ x, y: 0, z: 1, timestamp: i * 0.02 }),
    );
    expect(recognition).not.toContain(true);
  });

  it("accepts one firm shake with a sharp start and softer braking", () => {
    const recognition = replay(5, [0, 0.7, 4.9, 0.8, 0, -2.8, -2.9, 0]);
    expect(recognition.filter(Boolean)).toHaveLength(1);
  });

  it("does not turn a bump and its rebound into a shake even at the gentlest setting", () => {
    expect(replay(1, [0, 3, -3, 0])).not.toContain(true);
  });

  it("does not mistake settling after a one-way jolt for a reversal", () => {
    expect(replay(1, [0, 4, 4, 4, 0, 0, 0])).not.toContain(true);
  });

  it("does not combine separate movements into a shake", () => {
    const pause = Array<number>(20).fill(0);
    expect(replay(1, [0, 1.4, 1.4, ...pause, -1.4, -1.4])).not.toContain(true);
  });

  it("ignores rotation with no change in acceleration magnitude", () => {
    const detect = createPodcastClipShakeDetector(1);
    const recognition = [0, 0.8, 0.8, 0, -0.8, -0.8, 0].map((angle, index) =>
      detect({
        x: Math.sin(angle),
        y: 0,
        z: Math.cos(angle),
        timestamp: index * 0.02,
      }),
    );
    expect(recognition).not.toContain(true);
  });
});

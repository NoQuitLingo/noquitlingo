import { describe, expect, it } from "vitest";

import { getPodcastClipPlanSnapshot } from "./podcastClipPlan";

describe("getPodcastClipPlanSnapshot", () => {
  it("scales every coverage level to the episode's candidate pool", () => {
    const shortEpisode = getPodcastClipPlanSnapshot({
      totalCandidates: 34,
      manualClipCount: 3,
      coverage: 1,
    });
    const longEpisode = getPodcastClipPlanSnapshot({
      totalCandidates: 92,
      manualClipCount: 3,
      coverage: 1,
    });

    expect(shortEpisode.clipCount).toBe(18);
    expect(longEpisode.clipCount).toBe(49);
    expect(longEpisode.clipCount).toBeGreaterThan(shortEpisode.clipCount);
  });

  it("keeps every manual clip even at the smallest coverage", () => {
    const snapshot = getPodcastClipPlanSnapshot({
      totalCandidates: 20,
      manualClipCount: 9,
      coverage: 0,
    });

    expect(snapshot.clipCount).toBe(9);
    expect(snapshot.manualClipCount).toBe(9);
  });

  it("returns an empty plan when no useful moments were found", () => {
    expect(
      getPodcastClipPlanSnapshot({
        totalCandidates: 0,
        manualClipCount: 2,
        coverage: 3,
      }),
    ).toEqual({
      coverage: 3,
      coverageLabel: "All",
      clipCount: 0,
      estimatedMinutes: 0,
      manualClipCount: 0,
    });
  });
});

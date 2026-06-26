import { describe, expect, it } from "vitest";

import { resolvePodcastEpisodeProgress } from "./podcastEpisodeProgress";

describe("resolvePodcastEpisodeProgress", () => {
  it("uses live player progress for the current episode over stale feed data", () => {
    const result = resolvePodcastEpisodeProgress({
      episode: {
        duration_seconds: 600,
        position_seconds: 10,
        progress_percent: 2,
      },
      isCurrentEpisode: true,
      currentPositionSeconds: 120,
      currentDurationSeconds: 1000,
    });

    expect(result.effectivePosition).toBe(120);
    expect(result.effectiveDuration).toBe(1000);
    expect(result.progressPercent).toBe(12);
  });

  it("keeps server progress percent for non-current episodes", () => {
    const result = resolvePodcastEpisodeProgress({
      episode: {
        duration_seconds: 600,
        position_seconds: 120,
        progress_percent: 19.75,
      },
      isCurrentEpisode: false,
      currentPositionSeconds: 300,
      currentDurationSeconds: 1000,
    });

    expect(result.effectivePosition).toBe(120);
    expect(result.effectiveDuration).toBe(600);
    expect(result.progressPercent).toBe(19.75);
  });
});

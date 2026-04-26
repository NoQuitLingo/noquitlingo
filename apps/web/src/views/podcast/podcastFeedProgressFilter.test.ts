import { describe, expect, it } from "vitest";

import {
  matchesEpisodeProgressFilter,
  resolveEpisodeProgressSnapshot,
  resolveEpisodeFinishedState,
} from "./podcastFeedProgressFilter";

describe("podcastFeedProgressFilter", () => {
  it("treats local finished state as finished before a server refresh", () => {
    const isFinished = resolveEpisodeFinishedState({
      episode: {
        id: 9,
        current_position: 20,
        is_finished: false,
        duration_seconds: 100,
      },
      isCurrentEpisode: false,
      currentTime: 0,
      duration: 0,
      localState: { current_position: 100, is_finished: true },
      finishedEpisodes: new Set<number>(),
    });

    expect(isFinished).toBe(true);
  });

  it("matches unfinished and finished filters against the derived state", () => {
    expect(matchesEpisodeProgressFilter("unfinished", false)).toBe(true);
    expect(matchesEpisodeProgressFilter("unfinished", true)).toBe(false);
    expect(matchesEpisodeProgressFilter("finished", true)).toBe(true);
    expect(matchesEpisodeProgressFilter("finished", false)).toBe(false);
    expect(matchesEpisodeProgressFilter("all", true)).toBe(true);
  });

  it("uses furthest progress for completion while keeping resume separate", () => {
    const snapshot = resolveEpisodeProgressSnapshot({
      episode: {
        id: 1,
        current_position: 80,
        resume_position_seconds: 80,
        furthest_position_seconds: 850,
        duration_seconds: 1000,
        is_finished: false,
      },
      isCurrentEpisode: false,
      currentTime: 0,
      duration: 0,
      localState: undefined,
      finishedEpisodes: new Set<number>(),
    });

    expect(snapshot.position).toBe(80);
    expect(snapshot.progressPercent).toBe(85);
    expect(snapshot.isFinished).toBe(false);
  });
});

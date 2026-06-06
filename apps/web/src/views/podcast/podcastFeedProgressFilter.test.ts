import { describe, expect, it } from "vitest";

import {
  filterPodcastEpisodesForPlaybackQueue,
  matchesEpisodeProgressFilter,
  resolveEpisodeProgressSnapshot,
  resolveEpisodeFinishedState,
} from "./podcastFeedProgressFilter";

describe("podcastFeedProgressFilter", () => {
  it("treats local finished state as finished before a server refresh", () => {
    const isFinished = resolveEpisodeFinishedState({
      episode: {
        id: 9,
        position_seconds: 20,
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

  it("uses current position for visible progress without high-water max behavior", () => {
    const snapshot = resolveEpisodeProgressSnapshot({
      episode: {
        id: 1,
        position_seconds: 80,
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
    expect(snapshot.progressPercent).toBe(8);
    expect(snapshot.isFinished).toBe(false);
  });

  it("keeps explicit finished state when replay position is low", () => {
    const snapshot = resolveEpisodeProgressSnapshot({
      episode: {
        id: 1,
        position_seconds: 120,
        duration_seconds: 1000,
        progress_percent: 12,
        is_finished: true,
      },
      isCurrentEpisode: false,
      currentTime: 0,
      duration: 0,
      localState: undefined,
      finishedEpisodes: new Set<number>(),
    });

    expect(snapshot.position).toBe(120);
    expect(snapshot.progressPercent).toBe(12);
    expect(snapshot.isFinished).toBe(true);
  });

  it("preserves one decimal progress near the end without implying finished", () => {
    const snapshot = resolveEpisodeProgressSnapshot({
      episode: {
        id: 1,
        position_seconds: 996,
        duration_seconds: 1000,
        progress_percent: 99.6,
        is_finished: false,
      },
      isCurrentEpisode: false,
      currentTime: 0,
      duration: 0,
      localState: undefined,
      finishedEpisodes: new Set<number>(),
    });

    expect(snapshot.progressPercent).toBe(99.6);
    expect(snapshot.isFinished).toBe(false);
  });

  it("excludes finished episodes from the playback queue for unfinished feeds", () => {
    const queue = filterPodcastEpisodesForPlaybackQueue({
      episodes: [
        { id: 1, is_finished: false, duration_seconds: 100 },
        { id: 2, is_finished: true, duration_seconds: 100 },
        { id: 3, is_finished: false, duration_seconds: 100 },
      ],
      currentEpisodeId: null,
      currentTime: 0,
      duration: 0,
      localProgress: {},
      finishedEpisodes: new Set<number>([3]),
      progressFilter: "unfinished",
    });

    expect(queue.map((episode) => episode.id)).toEqual([1]);
  });
});

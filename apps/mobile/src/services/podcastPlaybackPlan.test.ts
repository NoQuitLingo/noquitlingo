import { describe, expect, it, vi } from "vitest";
import type { PodcastEpisode } from "@lumoralingo/api";

import { buildPodcastPlaybackPlan } from "./podcastPlaybackPlan";

function episode(id: number): PodcastEpisode {
  return {
    id,
    title: `Episode ${id}`,
    audio_url: `https://cdn.example.com/${id}.mp3`,
    duration_seconds: 60,
  } as PodcastEpisode;
}

describe("buildPodcastPlaybackPlan", () => {
  it("uses explicit playlist context and limits the native seed to current plus lookahead", async () => {
    const episodes = Array.from({ length: 15 }, (_, index) => episode(index + 1));
    const plan = await buildPodcastPlaybackPlan({
      currentEpisode: episodes[0],
      currentUri: episodes[0].audio_url,
      desiredLookahead: 10,
      initialContext: {
        mode: "playlist",
        playlistId: "pl_1",
        playlistName: "Learning",
        queue: episodes,
      },
      resolveEpisodeUri: async (item) => item.audio_url,
    });

    expect(plan.sourceType).toBe("playlist");
    expect(plan.autoplayNext).toBe(true);
    expect(plan.items.map((item) => item.episode.id)).toEqual(
      Array.from({ length: 11 }, (_, index) => index + 1),
    );
    expect(plan.playbackContext).toEqual(
      expect.objectContaining({
        mode: "playlist",
        queue: expect.arrayContaining([episodes[10]]),
      }),
    );
  });

  it("resolves a weak single context through current-list when it contains the episode", async () => {
    const current = episode(42);
    const next = episode(43);
    const fetchCurrentList = vi.fn().mockResolvedValue({
      current_episode: { episode: current, feed: { id: 7, title: "Feed" } },
      current_episode_id: current.id,
      is_complete: false,
      items: [
        { episode: current, feed: { id: 7, title: "Feed" } },
        { episode: next, feed: { id: 7, title: "Feed" } },
      ],
      order_mode: "ordered",
      source_id: "pl_2",
      source_name: "Current List",
      source_order: { progress_filter: "unfinished", query: "focus" },
      source_type: "playlist",
      upcoming: [{ episode: next, feed: { id: 7, title: "Feed" } }],
    });

    const plan = await buildPodcastPlaybackPlan({
      currentEpisode: current,
      currentUri: current.audio_url,
      desiredLookahead: 10,
      fetchCurrentList,
      initialContext: { mode: "single" },
      resolveEpisodeUri: async (item) => item.audio_url,
    });

    expect(fetchCurrentList).toHaveBeenCalledWith(11);
    expect(plan.sourceType).toBe("current_list");
    expect(plan.playbackContext).toEqual(
      expect.objectContaining({
        mode: "playlist",
        playlistId: "pl_2",
        sourceOrder: { progress_filter: "unfinished", query: "focus" },
      }),
    );
    expect(plan.items.map((item) => item.episode.id)).toEqual([42, 43]);
  });

  it("falls back to single playback when no source plan contains the current episode", async () => {
    const current = episode(42);
    const plan = await buildPodcastPlaybackPlan({
      currentEpisode: current,
      currentUri: current.audio_url,
      desiredLookahead: 10,
      fetchCurrentList: vi.fn().mockResolvedValue({
        current_episode: { episode: episode(9), feed: { id: 7, title: "Feed" } },
        current_episode_id: 9,
        is_complete: true,
        items: [],
        order_mode: "ordered",
        source_type: "single",
        upcoming: [],
      }),
      initialContext: { mode: "single" },
      resolveEpisodeUri: async (item) => item.audio_url,
    });

    expect(plan.sourceType).toBe("single_fallback");
    expect(plan.autoplayNext).toBe(false);
    expect(plan.items.map((item) => item.episode.id)).toEqual([42]);
  });
});

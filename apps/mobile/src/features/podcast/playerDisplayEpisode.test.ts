import { describe, expect, it } from "vitest";
import type { PodcastEpisode } from "@lumoralingo/api";

import { resolvePodcastPlayerDisplayEpisode } from "./playerDisplayEpisode";

const episode = (
  overrides: Partial<PodcastEpisode> = {},
): PodcastEpisode =>
  ({
    id: 42,
    guid: "episode-42",
    title: "Episode 42",
    audio_url: "https://example.com/42.mp3",
    transcript_status: "not_started",
    duration_seconds: 300,
    position_seconds: 0,
    is_finished: false,
    ...overrides,
  }) as PodcastEpisode;

describe("resolvePodcastPlayerDisplayEpisode", () => {
  it("uses fresh server progress instead of stale downloaded episode progress", () => {
    const downloadedEpisode = episode({ position_seconds: 0 });
    const fetchedEpisode = episode({ position_seconds: 73 });

    const displayEpisode = resolvePodcastPlayerDisplayEpisode({
      currentEpisode: null,
      episode: fetchedEpisode,
      downloadedEpisode,
      episodeId: 42,
    });

    expect(displayEpisode?.position_seconds).toBe(73);
  });

  it("falls back to the downloaded episode when server metadata is unavailable", () => {
    const downloadedEpisode = episode({ title: "Offline cached episode" });

    const displayEpisode = resolvePodcastPlayerDisplayEpisode({
      currentEpisode: null,
      episode: undefined,
      downloadedEpisode,
      episodeId: 42,
    });

    expect(displayEpisode?.title).toBe("Offline cached episode");
  });

  it("does not let stale downloads start a resume route before fresh progress loads", () => {
    const downloadedEpisode = episode({ position_seconds: 0 });

    const displayEpisode = resolvePodcastPlayerDisplayEpisode({
      currentEpisode: null,
      episode: undefined,
      downloadedEpisode,
      episodeId: 42,
      waitForFreshEpisode: true,
    });

    expect(displayEpisode).toBeUndefined();
  });

  it("does not let cached stale episode metadata start a resume route while refreshing", () => {
    const cachedEpisode = episode({ position_seconds: 0 });

    const displayEpisode = resolvePodcastPlayerDisplayEpisode({
      currentEpisode: null,
      episode: cachedEpisode,
      downloadedEpisode: undefined,
      episodeId: 42,
      waitForFreshEpisode: true,
    });

    expect(displayEpisode).toBeUndefined();
  });

  it("waits for fresh server progress before using stale downloaded metadata", () => {
    const downloadedEpisode = episode({ position_seconds: 0 });

    const displayEpisode = resolvePodcastPlayerDisplayEpisode({
      currentEpisode: null,
      episode: undefined,
      downloadedEpisode,
      episodeId: 42,
      freshEpisodeRequestInFlight: true,
    });

    expect(displayEpisode).toBeUndefined();
  });
});

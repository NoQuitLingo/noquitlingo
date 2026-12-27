import { describe, expect, it, vi } from "vitest";
import type { PodcastEpisode } from "@noquitlingo/api";

vi.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => {
    const trimmed = value?.trim();
    if (!trimmed) return undefined;
    return trimmed.startsWith("/")
      ? `http://127.0.0.1:8000${trimmed}`
      : trimmed;
  },
}));

import {
  resolvePodcastPlayerArtworkUrls,
  resolvePodcastPlayerDisplayEpisode,
} from "./playerDisplayEpisode";

const episode = (overrides: Partial<PodcastEpisode> = {}): PodcastEpisode =>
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

  it("resolves relative artwork urls for native image rendering", () => {
    const displayEpisode = resolvePodcastPlayerDisplayEpisode({
      currentEpisode: null,
      episode: episode({
        artwork: {
          thumbnail_url: "/api/podcast/episode/42/artwork?variant=thumb",
        },
      } as any),
      downloadedEpisode: undefined,
      episodeId: 42,
    });

    expect(displayEpisode?.image_url).toMatch(
      /^https?:\/\/.*\/api\/podcast\/episode\/42\/artwork\?variant=thumb/,
    );
  });
});

describe("resolvePodcastPlayerArtworkUrls", () => {
  it("prefers the large backend variant and retains the current cover as fallback", () => {
    expect(
      resolvePodcastPlayerArtworkUrls(
        episode({
          image_url:
            "http://127.0.0.1:8000/api/podcast/episode/42/artwork?variant=thumb",
        }),
      ),
    ).toEqual([
      "http://127.0.0.1:8000/api/podcast/episode/42/artwork?variant=large",
      "http://127.0.0.1:8000/api/podcast/episode/42/artwork?variant=thumb",
    ]);
  });

  it("still requests backend artwork when cached episode metadata has no cover", () => {
    expect(resolvePodcastPlayerArtworkUrls(episode())).toEqual([
      "http://127.0.0.1:8000/api/podcast/episode/42/artwork?variant=large",
    ]);
  });
});

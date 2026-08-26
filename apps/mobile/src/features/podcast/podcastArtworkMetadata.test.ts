import { describe, expect, it } from "vitest";
import type { PodcastEpisode } from "@lumoralingo/api";

import {
  getPodcastArtworkLogFields,
  resolvePodcastArtworkDescriptor,
} from "./podcastArtworkMetadata";

const episode = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 42,
    guid: "episode-42",
    title: "Episode 42",
    audio_url: "https://example.com/42.mp3",
    ...overrides,
  }) as PodcastEpisode;

const absoluteApiUrl = (value?: string | null) =>
  value ? `https://api.example.test${value}` : undefined;

describe("resolvePodcastArtworkDescriptor", () => {
  it("uses the stable thumb endpoint for native metadata and large for UI", () => {
    const descriptor = resolvePodcastArtworkDescriptor(episode(), {
      resolveUrl: absoluteApiUrl,
    });

    expect(descriptor).toEqual({
      primaryUrl:
        "https://api.example.test/api/podcast/episode/42/artwork?variant=thumb",
      displayUrls: [
        "https://api.example.test/api/podcast/episode/42/artwork?variant=large",
      ],
      source: "episode-endpoint",
    });
  });

  it("prefers episode artwork over feed artwork when endpoint is unavailable", () => {
    const descriptor = resolvePodcastArtworkDescriptor(
      episode({
        id: undefined,
        artwork: {
          thumbnail_url: "https://cdn.example.test/episode-thumb.jpg",
        },
        feed: { image_url: "https://cdn.example.test/feed.jpg" },
      }),
      { resolveUrl: (value) => value },
    );

    expect(descriptor.primaryUrl).toBe(
      "https://cdn.example.test/episode-thumb.jpg",
    );
    expect(descriptor.source).toBe("episode");
    expect(descriptor.displayUrls).toEqual([
      "https://cdn.example.test/episode-thumb.jpg",
      "https://cdn.example.test/feed.jpg",
    ]);
  });

  it("keeps display fallbacks while rejecting non-http native artwork", () => {
    const descriptor = resolvePodcastArtworkDescriptor(
      episode({
        id: undefined,
        image_url: "data:image/png;base64,AAAA",
        feed: { image_url: "blob:https://example.test/feed" },
      }),
      { resolveUrl: (value) => value },
    );

    expect(descriptor.primaryUrl).toBeUndefined();
    expect(descriptor.source).toBe("none");
    expect(descriptor.displayUrls).toEqual([
      "data:image/png;base64,AAAA",
      "blob:https://example.test/feed",
    ]);
  });

  it("logs only safe artwork diagnostics", () => {
    expect(
      getPodcastArtworkLogFields(
        episode({
          id: undefined,
          image_url: "https://cdn.example.test/episode.jpg?token=secret",
        }),
      ),
    ).toEqual({
      artworkPresent: true,
      artworkSource: "episode",
      artworkHost: "cdn.example.test",
    });
  });
});

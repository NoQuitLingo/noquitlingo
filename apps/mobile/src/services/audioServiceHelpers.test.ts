import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/persistenceScope", () => ({
  migrateLegacyStorageKey: vi.fn(),
  resolveScopedPersistenceKey: vi.fn(),
}));

import {
  buildMedia3PodcastMetadata,
  buildPodcastMetadataFingerprint,
} from "./audioServiceHelpers";

describe("audio service metadata helpers", () => {
  it("omits invalid Media3 duration metadata", () => {
    expect(
      buildMedia3PodcastMetadata({
        id: 1,
        title: "Episode",
        audio_url: "https://example.com/audio.mp3",
        duration_seconds: Number.POSITIVE_INFINITY,
      } as any).durationSeconds,
    ).toBeUndefined();
    expect(
      buildMedia3PodcastMetadata({
        id: 1,
        title: "Episode",
        audio_url: "https://example.com/audio.mp3",
        duration_seconds: -10,
      } as any).durationSeconds,
    ).toBeUndefined();
    expect(
      buildMedia3PodcastMetadata({
        id: 1,
        title: "Episode",
        audio_url: "https://example.com/audio.mp3",
        duration_seconds: 42,
      } as any).durationSeconds,
    ).toBe(42);
  });

  it("fingerprints metadata fallback fields used by lock screen metadata", () => {
    const baseEpisode = {
      id: 1,
      title: "Episode",
      audio_url: "https://example.com/audio.mp3",
      feed: {
        image_url: "https://example.com/feed.jpg",
        title: "Feed",
      },
    } as any;

    expect(
      buildPodcastMetadataFingerprint({
        ...baseEpisode,
        feed: {
          ...baseEpisode.feed,
          image_url: "https://example.com/new-feed.jpg",
        },
      }),
    ).not.toBe(buildPodcastMetadataFingerprint(baseEpisode));
    expect(
      buildPodcastMetadataFingerprint({
        ...baseEpisode,
        author: "Author",
      }),
    ).not.toBe(buildPodcastMetadataFingerprint(baseEpisode));
  });
});

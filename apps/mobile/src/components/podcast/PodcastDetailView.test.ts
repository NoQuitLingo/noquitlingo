import { describe, expect, it, vi } from "vitest";

vi.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => {
    const trimmed = value?.trim();
    if (!trimmed) return undefined;
    return trimmed.startsWith("/") ? `http://127.0.0.1:8000${trimmed}` : trimmed;
  },
}));

import { getEpisodeCardPresentation } from "./episodeCardPresentation";
import {
  shouldRefreshEpisodeMetadata,
  withFeedImageFallback,
} from "../../features/podcast/episodeMetadata";
import {
  STYLE_CURRENT_EPISODE_CARD,
  STYLE_TINT_ACCENT_CARD,
} from "./podcastStyles";
import { surfaceStyles } from "../../styles/surfaces";
import { colorTokens } from "../../styles/tokens";

describe("PodcastDetailView episode card presentation", () => {
  it("uses a light current-episode highlight instead of the dark accent tint", () => {
    const current = getEpisodeCardPresentation(true, false);

    expect(current.className).toContain("bg-surface-card");
    expect(current.style).not.toContain(STYLE_TINT_ACCENT_CARD);
  });

  it("uses an opaque light background for the current episode card", () => {
    const backgroundColor = String(STYLE_CURRENT_EPISODE_CARD.backgroundColor);
    const borderColor = String(STYLE_CURRENT_EPISODE_CARD.borderColor);

    expect(backgroundColor).toBe(surfaceStyles.podcastCurrentEpisodeCard.backgroundColor);
    expect(borderColor).toBe(surfaceStyles.podcastCurrentEpisodeCard.borderColor);
    expect(backgroundColor).not.toBe(colorTokens.action.primaryBg);
  });

  it("passes feed cover as episode image fallback for playback metadata", () => {
    const episode = {
      id: 1,
      title: "Episode without own cover",
      audio_url: "https://example.com/audio.mp3",
    } as any;

    const playableEpisode = withFeedImageFallback(
      episode,
      "https://example.com/feed.jpg",
    );

    expect(playableEpisode).toMatchObject({
      id: 1,
      image_url: "https://example.com/feed.jpg",
    });
  });

  it("uses feed cover when episode artwork is blank", () => {
    const episode = {
      id: 1,
      title: "Episode with blank cover",
      audio_url: "https://example.com/audio.mp3",
      image_url: "   ",
    } as any;

    const playableEpisode = withFeedImageFallback(
      episode,
      "https://example.com/feed.jpg",
    );

    expect(playableEpisode.image_url).toBe("https://example.com/feed.jpg");
  });

  it("trims episode artwork and keeps it ahead of feed fallback", () => {
    const episode = {
      id: 1,
      title: "Episode with own cover",
      audio_url: "https://example.com/audio.mp3",
      image_url: "  https://example.com/episode.jpg  ",
    } as any;

    const playableEpisode = withFeedImageFallback(
      episode,
      "https://example.com/feed.jpg",
    );

    expect(playableEpisode.image_url).toBe("https://example.com/episode.jpg");
  });

  it("resolves relative episode artwork before playback", () => {
    const episode = {
      id: 1,
      title: "Episode with relative artwork",
      audio_url: "https://example.com/audio.mp3",
      artwork: {
        thumbnail_url: "/api/podcast/episode/1/artwork?variant=thumb",
      },
    } as any;

    const playableEpisode = withFeedImageFallback(
      episode,
      "https://example.com/feed.jpg",
    );

    expect(playableEpisode.image_url).toMatch(
      /^https?:\/\/.*\/api\/podcast\/episode\/1\/artwork\?variant=thumb/,
    );
  });

  it("reuses feed artwork when episode artwork source matches feed source", () => {
    const episode = {
      id: 1,
      title: "Episode with shared artwork",
      audio_url: "https://example.com/audio.mp3",
      image_url: "https://example.com/shared.jpg",
      artwork: {
        thumbnail_url: "/api/podcast/episode/1/artwork?variant=thumb",
        image_url: "https://example.com/shared.jpg",
      },
    } as any;

    const playableEpisode = withFeedImageFallback(
      episode,
      "http://127.0.0.1:8000/api/podcast/feed/7/artwork?variant=thumb",
      "https://example.com/shared.jpg",
    );

    expect(playableEpisode.image_url).toBe(
      "http://127.0.0.1:8000/api/podcast/feed/7/artwork?variant=thumb",
    );
  });

  it("refreshes metadata when episode artwork replaces a feed fallback", () => {
    const currentEpisode = {
      id: 1,
      title: "Episode with feed fallback",
      audio_url: "https://example.com/audio.mp3",
      image_url: "https://example.com/feed.jpg",
    } as any;
    const displayEpisode = {
      ...currentEpisode,
      image_url: "https://example.com/episode.jpg",
    } as any;

    expect(shouldRefreshEpisodeMetadata(currentEpisode, displayEpisode)).toBe(
      true,
    );
  });

});

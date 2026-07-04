import { beforeEach, describe, expect, it, vi } from "vitest";

const podcastApiMock = vi.hoisted(() => ({
  getEpisodesBatch: vi.fn(),
  getFeedDetail: vi.fn(),
}));

vi.mock("../api/podcast", () => ({
  getEpisodesBatch: podcastApiMock.getEpisodesBatch,
  getFeedDetail: podcastApiMock.getFeedDetail,
}));

import {
  cacheDesktopLocalPodcastEpisode,
  getLocalPodcastEpisodesBatch,
  getLocalPodcastFeedDetail,
  toDesktopLocalPodcastEpisodeInput,
} from "./podcastLocalAdapter";

describe("podcastLocalAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("maps episode and feed metadata into the legacy cache input shape", () => {
    expect(
      toDesktopLocalPodcastEpisodeInput(
        {
          id: 42,
          title: "Shadowing Daily",
          audio_url: "https://example.com/42.mp3",
          artwork: {
            thumbnail_url: "https://example.com/episode-thumb.jpg",
            image_url: "https://example.com/episode.jpg",
          },
          published_at: "2026-07-01T00:00:00.000Z",
          duration_seconds: 1800,
          file_size: 4096,
          transcript_status: "completed",
          position_seconds: 120,
          is_finished: false,
        },
        {
          id: 7,
          title: "Local Feed",
          artwork: {
            image_url: "https://example.com/feed.jpg",
          },
        },
      ),
    ).toEqual({
      episodeId: 42,
      title: "Shadowing Daily",
      audioUrl: "https://example.com/42.mp3",
      feedId: 7,
      feedTitle: "Local Feed",
      feedImageUrl: "https://example.com/feed.jpg",
      imageUrl: "https://example.com/episode-thumb.jpg",
      publishedAt: "2026-07-01T00:00:00.000Z",
      durationSeconds: 1800,
      fileSize: 4096,
      transcriptStatus: "completed",
      positionSeconds: 120,
      isFinished: false,
    });
  });

  it("keeps the old cache function as a no-op compatibility shim", async () => {
    await expect(
      cacheDesktopLocalPodcastEpisode({
        id: 42,
        title: "Shadowing Daily",
        audio_url: "https://example.com/42.mp3",
      }),
    ).resolves.toBeNull();
  });

  it("loads local-only episode snapshots through the Podcast API", async () => {
    podcastApiMock.getEpisodesBatch.mockResolvedValueOnce([{ episode: { id: 1 } }]);
    podcastApiMock.getFeedDetail.mockResolvedValueOnce({
      feed: { id: 2, title: "Feed" },
      episodes: [],
      is_subscribed: true,
      total_episodes: 0,
    });

    await getLocalPodcastEpisodesBatch([1]);
    await getLocalPodcastFeedDetail(2, 25, 50, "news", "unfinished");

    expect(podcastApiMock.getEpisodesBatch).toHaveBeenCalledWith([1]);
    expect(podcastApiMock.getFeedDetail).toHaveBeenCalledWith(
      2,
      25,
      50,
      "news",
      "unfinished",
    );
  });
});

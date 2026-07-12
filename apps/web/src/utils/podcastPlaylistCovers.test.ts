import { describe, expect, it } from "vitest";

import type { PodcastPlaylist } from "./podcastPlaylists";
import {
  buildPodcastPlaylistCoverMap,
  getPodcastPlaylistCoverEpisodeIds,
  type PodcastPlaylistCoverBatchItem,
} from "./podcastPlaylistCovers";

const playlists: PodcastPlaylist[] = [
  {
    id: "focus",
    name: "Focus",
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-01T00:00:00Z",
    items: [1, 2, 3, 4, 5, 6, 7].map((episodeId) => ({
      episodeId,
      addedAt: "2026-07-01T00:00:00Z",
    })),
  },
  {
    id: "review",
    name: "Review",
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-01T00:00:00Z",
    items: [
      { episodeId: 3, addedAt: "2026-07-01T00:00:00Z" },
      { episodeId: 8, addedAt: "2026-07-01T00:00:00Z" },
    ],
  },
];

const batchItems: PodcastPlaylistCoverBatchItem[] = [
  {
    episode: { id: 1, image_url: "https://media.test/episode-1.jpg" },
    feed: { id: 10, image_url: "https://media.test/feed-a.jpg" },
  },
  {
    episode: { id: 2, image_url: "https://media.test/episode-2.jpg" },
    feed: { id: 10, image_url: "https://media.test/feed-a.jpg" },
  },
  {
    episode: { id: 3, image_url: "https://media.test/episode-3.jpg" },
    feed: { id: 11, image_url: "https://media.test/feed-b.jpg" },
  },
  {
    episode: { id: 4, image_url: "https://media.test/episode-4.jpg" },
    feed: { id: 12, image_url: "https://media.test/feed-c.jpg" },
  },
  {
    episode: { id: 8, image_url: "https://media.test/episode-8.jpg" },
    feed: { id: 13 },
  },
];

describe("podcast playlist covers", () => {
  it("requests only the first six unique cover candidates per playlist", () => {
    expect(getPodcastPlaylistCoverEpisodeIds(playlists)).toEqual([
      1, 2, 3, 4, 5, 6, 8,
    ]);
  });

  it("uses distinct episode covers before feed fallbacks, matching playlist detail", () => {
    expect(buildPodcastPlaylistCoverMap(playlists, batchItems)).toEqual({
      focus: [
        "https://media.test/episode-1.jpg",
        "https://media.test/episode-2.jpg",
        "https://media.test/episode-3.jpg",
      ],
      review: [
        "https://media.test/episode-3.jpg",
        "https://media.test/episode-8.jpg",
      ],
    });
  });
});

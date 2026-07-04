import { beforeEach, describe, expect, it, vi } from "vitest";

const { podcastApiMock } = vi.hoisted(() => ({
  podcastApiMock: {
    addFavoriteEpisode: vi.fn(),
    getFavoriteEpisodeIds: vi.fn(),
    getFavorites: vi.fn(),
    removeFavoriteEpisode: vi.fn(),
  },
}));

vi.mock("../api/podcast", () => podcastApiMock);

import {
  addPodcastFavoriteEpisode,
  getPodcastFavoriteEpisodeIds,
  removePodcastFavoriteEpisode,
} from "./podcastFavorites";

describe("podcastFavorites", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses the remote API outside Local-Only mode", async () => {
    podcastApiMock.getFavoriteEpisodeIds.mockResolvedValueOnce({
      episode_ids: [1, 2],
    });

    await expect(getPodcastFavoriteEpisodeIds()).resolves.toEqual([1, 2]);
    await addPodcastFavoriteEpisode(3);
    await removePodcastFavoriteEpisode(2);

    expect(podcastApiMock.getFavoriteEpisodeIds).toHaveBeenCalled();
    expect(podcastApiMock.addFavoriteEpisode).toHaveBeenCalledWith(3);
    expect(podcastApiMock.removeFavoriteEpisode).toHaveBeenCalledWith(2);
  });

  it("uses the sidecar API when local episode snapshots are supplied", async () => {
    podcastApiMock.getFavoriteEpisodeIds.mockResolvedValueOnce({
      episode_ids: [42],
    });

    await expect(getPodcastFavoriteEpisodeIds()).resolves.toEqual([42]);
    await addPodcastFavoriteEpisode(
      {
        id: 42,
        title: "Offline episode",
        audio_url: "file:///episode.mp3",
        image_url: "file:///cover.jpg",
      },
      {
        id: 7,
        title: "Offline feed",
        image_url: "file:///feed.jpg",
      },
    );
    await removePodcastFavoriteEpisode(42);

    expect(podcastApiMock.getFavoriteEpisodeIds).toHaveBeenCalled();
    expect(podcastApiMock.addFavoriteEpisode).toHaveBeenCalledWith(42);
    expect(podcastApiMock.removeFavoriteEpisode).toHaveBeenCalledWith(42);
  });
});

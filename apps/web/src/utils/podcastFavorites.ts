import { podcastActivity } from "@lumoralingo/shared/current-activity";

import * as podcastApi from "../api/podcast";

type FavoriteEpisodeSnapshot = {
  id: number;
  title?: string;
  audio_url?: string;
  image_url?: string | null;
};

type FavoriteFeedSnapshot = {
  id?: number;
  title?: string;
  image_url?: string | null;
};

type FavoriteIdsResponse = {
  episode_ids?: number[];
};

export async function getPodcastFavoriteEpisodeIds(): Promise<number[]> {
  const result = (await podcastApi.getFavoriteEpisodeIds()) as
    | FavoriteIdsResponse
    | number[];
  if (Array.isArray(result)) {
    return result;
  }
  return Array.isArray(result?.episode_ids) ? result.episode_ids : [];
}

export async function getPodcastFavorites(limit = 100, offset = 0) {
  return podcastApi.getFavorites(limit, offset);
}

export async function addPodcastFavoriteEpisode(
  episode: number | FavoriteEpisodeSnapshot,
  feed?: FavoriteFeedSnapshot | null,
): Promise<void> {
  const episodeId = typeof episode === "number" ? episode : episode.id;
  if (!Number.isFinite(episodeId) || episodeId <= 0) {
    throw new Error("Episode id is required");
  }
  await podcastApi.addFavoriteEpisode(episodeId);
  podcastActivity.favoriteAdded({
    sourceId: "web:podcast-favorites",
    resource: {
      type: "podcast_episode",
      id: String(episodeId),
      title: typeof episode === "number" ? undefined : episode.title,
      sourceId: feed?.id === undefined ? undefined : String(feed.id),
      sourceTitle: feed?.title,
    },
  });
}

export async function removePodcastFavoriteEpisode(
  episode: number | FavoriteEpisodeSnapshot,
  feed?: FavoriteFeedSnapshot | null,
): Promise<void> {
  const episodeId = typeof episode === "number" ? episode : episode.id;
  if (!Number.isFinite(episodeId) || episodeId <= 0) {
    throw new Error("Episode id is required");
  }

  await podcastApi.removeFavoriteEpisode(episodeId);
  podcastActivity.favoriteRemoved({
    sourceId: "web:podcast-favorites",
    resource: {
      type: "podcast_episode",
      id: String(episodeId),
      title: typeof episode === "number" ? undefined : episode.title,
      sourceId: feed?.id === undefined ? undefined : String(feed.id),
      sourceTitle: feed?.title,
    },
  });
}

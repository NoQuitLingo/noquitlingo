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
  void feed;

  await podcastApi.addFavoriteEpisode(episodeId);
}

export async function removePodcastFavoriteEpisode(
  episodeId: number,
): Promise<void> {
  if (!Number.isFinite(episodeId) || episodeId <= 0) {
    throw new Error("Episode id is required");
  }

  await podcastApi.removeFavoriteEpisode(episodeId);
}

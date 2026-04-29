import type { PodcastEpisode } from "@lumoralingo/api";

type ResolvePodcastPlayerDisplayEpisodeArgs = {
  currentEpisode: PodcastEpisode | null | undefined;
  episode: PodcastEpisode | null | undefined;
  downloadedEpisode: PodcastEpisode | null | undefined;
  episodeId: number;
  waitForFreshEpisode?: boolean;
};

export const resolvePodcastPlayerDisplayEpisode = ({
  currentEpisode,
  episode,
  downloadedEpisode,
  episodeId,
  waitForFreshEpisode = false,
}: ResolvePodcastPlayerDisplayEpisodeArgs): PodcastEpisode | undefined => {
  if (currentEpisode?.id === episodeId) {
    const imageUrl =
      episode?.image_url ||
      downloadedEpisode?.image_url ||
      currentEpisode.image_url;
    return imageUrl === currentEpisode.image_url
      ? currentEpisode
      : { ...currentEpisode, image_url: imageUrl };
  }

  if (waitForFreshEpisode) {
    return undefined;
  }

  if (episode) {
    const imageUrl = episode.image_url || downloadedEpisode?.image_url;
    return {
      ...(downloadedEpisode ?? {}),
      ...episode,
      ...(imageUrl ? { image_url: imageUrl } : {}),
    };
  }

  return downloadedEpisode || undefined;
};

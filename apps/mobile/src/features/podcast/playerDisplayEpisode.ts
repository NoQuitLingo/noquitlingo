import type { PodcastEpisode } from "@lumoralingo/api";

import { resolvePodcastArtworkImageUrl } from "./podcastHomeHelpers";

type ResolvePodcastPlayerDisplayEpisodeArgs = {
  currentEpisode: PodcastEpisode | null | undefined;
  episode: PodcastEpisode | null | undefined;
  downloadedEpisode: PodcastEpisode | null | undefined;
  episodeId: number;
  waitForFreshEpisode?: boolean;
  freshEpisodeRequestInFlight?: boolean;
};

export const resolvePodcastPlayerDisplayEpisode = ({
  currentEpisode,
  episode,
  downloadedEpisode,
  episodeId,
  waitForFreshEpisode = false,
  freshEpisodeRequestInFlight = false,
}: ResolvePodcastPlayerDisplayEpisodeArgs): PodcastEpisode | undefined => {
  if (currentEpisode?.id === episodeId) {
    const imageUrl =
      resolvePodcastArtworkImageUrl(episode) ||
      resolvePodcastArtworkImageUrl(downloadedEpisode) ||
      resolvePodcastArtworkImageUrl(currentEpisode);
    return imageUrl === currentEpisode.image_url
      ? currentEpisode
      : { ...currentEpisode, image_url: imageUrl };
  }

  if (
    waitForFreshEpisode ||
    (downloadedEpisode && freshEpisodeRequestInFlight)
  ) {
    return undefined;
  }

  if (episode) {
    const imageUrl =
      resolvePodcastArtworkImageUrl(episode) ||
      resolvePodcastArtworkImageUrl(downloadedEpisode);
    return {
      ...(downloadedEpisode ?? {}),
      ...episode,
      ...(imageUrl ? { image_url: imageUrl } : {}),
    };
  }

  return downloadedEpisode || undefined;
};

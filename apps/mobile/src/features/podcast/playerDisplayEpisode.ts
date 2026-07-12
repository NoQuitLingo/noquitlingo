import {
  buildPodcastEpisodeArtworkPath,
  type PodcastEpisode,
} from "@lumoralingo/api";

import { resolveAssetUrl } from "../../utils/navHelpers";
import { resolvePodcastArtworkImageUrl } from "./podcastHomeHelpers";

type ResolvePodcastPlayerDisplayEpisodeArgs = {
  currentEpisode: PodcastEpisode | null | undefined;
  episode: PodcastEpisode | null | undefined;
  downloadedEpisode: PodcastEpisode | null | undefined;
  episodeId: number;
  waitForFreshEpisode?: boolean;
  freshEpisodeRequestInFlight?: boolean;
};

export const resolvePodcastPlayerArtworkUrls = (
  episode: Pick<PodcastEpisode, "id" | "image_url">,
) => {
  const urls = [
    resolveAssetUrl(buildPodcastEpisodeArtworkPath(episode.id, "large")),
    resolveAssetUrl(episode.image_url),
  ];
  return urls.filter((url): url is string => Boolean(url));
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
      resolvePodcastArtworkImageUrl(episode, resolveAssetUrl) ||
      resolvePodcastArtworkImageUrl(downloadedEpisode, resolveAssetUrl) ||
      resolvePodcastArtworkImageUrl(currentEpisode, resolveAssetUrl);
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
      resolvePodcastArtworkImageUrl(episode, resolveAssetUrl) ||
      resolvePodcastArtworkImageUrl(downloadedEpisode, resolveAssetUrl);
    return {
      ...(downloadedEpisode ?? {}),
      ...episode,
      ...(imageUrl ? { image_url: imageUrl } : {}),
    };
  }

  return downloadedEpisode || undefined;
};

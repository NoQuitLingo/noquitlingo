import type { PodcastEpisode } from "@lumoralingo/api";

import { resolveAssetUrl } from "../../utils/navHelpers";
import { resolvePodcastArtworkImageUrl } from "./podcastHomeHelpers";

export function withFeedImageFallback(
  episode: PodcastEpisode,
  feedImageUrl?: string,
): PodcastEpisode {
  const episodeImage = resolvePodcastArtworkImageUrl(episode, resolveAssetUrl);
  const fallback = feedImageUrl?.trim();
  if (episodeImage) {
    return episodeImage === episode.image_url
      ? episode
      : { ...episode, image_url: episodeImage };
  }
  if (!fallback) {
    return episodeImage === episode.image_url
      ? episode
      : { ...episode, image_url: episodeImage };
  }
  return { ...episode, image_url: fallback };
}

export function shouldRefreshEpisodeMetadata(
  currentEpisode?: PodcastEpisode | null,
  displayEpisode?: PodcastEpisode | null,
): boolean {
  if (
    !currentEpisode ||
    !displayEpisode ||
    currentEpisode.id !== displayEpisode.id
  ) {
    return false;
  }
  const currentImage = currentEpisode.image_url?.trim();
  const displayImage = displayEpisode.image_url?.trim();
  return !!displayImage && displayImage !== currentImage;
}

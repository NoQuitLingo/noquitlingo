import type { PodcastEpisode } from "@noquitlingo/api";

import { resolveAssetUrl } from "../../utils/navHelpers";
import { resolvePodcastEpisodeArtworkImageUrl } from "./podcastHomeHelpers";

export function withFeedImageFallback(
  episode: PodcastEpisode,
  feedImageUrl?: string,
  feedImageSourceUrl?: string,
): PodcastEpisode {
  const fallback = feedImageUrl?.trim();
  const feed =
    fallback || feedImageSourceUrl?.trim()
      ? {
          image_url: feedImageSourceUrl || fallback,
          artwork:
            fallback && feedImageSourceUrl
              ? { thumbnail_url: fallback, image_url: feedImageSourceUrl }
              : undefined,
        }
      : undefined;
  const episodeImage = resolvePodcastEpisodeArtworkImageUrl(
    episode,
    feed,
    resolveAssetUrl,
  );
  if (episodeImage) {
    return episodeImage === episode.image_url
      ? episode
      : { ...episode, image_url: episodeImage };
  }
  if (!fallback) {
    return episode;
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

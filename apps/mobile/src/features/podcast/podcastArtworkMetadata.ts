import {
  buildPodcastEpisodeArtworkPath,
  type PodcastArtworkVariant,
  type PodcastEpisode,
} from "@lumoralingo/api";

import { resolveAssetUrl } from "../../utils/navHelpers";
import {
  resolvePodcastArtworkImageUrls,
  type PodcastArtworkCandidate,
} from "./podcastHomeHelpers";

export type PodcastArtworkSource =
  | "episode-endpoint"
  | "episode"
  | "feed"
  | "none";

export type PodcastArtworkDescriptor = {
  /** Stable absolute URL for MediaSession/native metadata. */
  primaryUrl?: string;
  /** Ordered UI candidates. The first candidate uses the display variant. */
  displayUrls: string[];
  source: PodcastArtworkSource;
};

type PodcastArtworkEpisode = Partial<PodcastEpisode> & {
  cover?: PodcastArtworkCandidate["cover"];
  feed?: (PodcastArtworkCandidate & { title?: string | null }) | null;
};

type PodcastArtworkResolver = (value?: string | null) => string | undefined;

type PodcastArtworkDescriptorOptions = {
  displayVariant?: PodcastArtworkVariant;
  resolveUrl?: PodcastArtworkResolver;
  systemVariant?: PodcastArtworkVariant;
};

const HTTP_URL_PATTERN = /^https?:\/\//i;

const uniqueUrls = (urls: readonly (string | undefined)[]) =>
  urls.filter(
    (url, index): url is string => Boolean(url) && urls.indexOf(url) === index,
  );

const isHttpUrl = (value?: string): value is string =>
  Boolean(value && HTTP_URL_PATTERN.test(value));

const firstHttpUrl = (urls: readonly string[]) =>
  urls.find((url): url is string => isHttpUrl(url));

function resolveEpisodeArtworkEndpoint(
  episodeId: unknown,
  variant: PodcastArtworkVariant,
  resolver: PodcastArtworkResolver,
) {
  if (
    typeof episodeId !== "number" ||
    !Number.isSafeInteger(episodeId) ||
    episodeId <= 0
  ) {
    return undefined;
  }

  try {
    return resolver(buildPodcastEpisodeArtworkPath(episodeId, variant));
  } catch {
    return undefined;
  }
}

/**
 * Resolve all Podcast artwork candidates once, with a stable native URL.
 *
 * The episode endpoint is intentionally preferred for native metadata. It is
 * public/cacheable and lets the backend select episode artwork or feed
 * fallback without passing a short-lived signed image URL into Media3.
 */
export function resolvePodcastArtworkDescriptor(
  episode?: PodcastArtworkEpisode | null,
  options: PodcastArtworkDescriptorOptions = {},
): PodcastArtworkDescriptor {
  const resolver = options.resolveUrl ?? resolveAssetUrl;
  const systemVariant = options.systemVariant ?? "thumb";
  const displayVariant = options.displayVariant ?? "large";
  const richEpisode = episode as PodcastArtworkEpisode | null | undefined;

  const systemEndpoint = resolveEpisodeArtworkEndpoint(
    richEpisode?.id,
    systemVariant,
    resolver,
  );
  const displayEndpoint = resolveEpisodeArtworkEndpoint(
    richEpisode?.id,
    displayVariant,
    resolver,
  );
  const episodeUrls = resolvePodcastArtworkImageUrls(richEpisode, resolver);
  const feedUrls = resolvePodcastArtworkImageUrls(richEpisode?.feed, resolver);
  const episodeHttpUrl = firstHttpUrl(episodeUrls);
  const feedHttpUrl = firstHttpUrl(feedUrls);
  const primaryUrl =
    (isHttpUrl(systemEndpoint) ? systemEndpoint : undefined) ??
    episodeHttpUrl ??
    feedHttpUrl;
  const endpointForDisplay = displayEndpoint ?? systemEndpoint;
  const displayUrls = uniqueUrls([
    endpointForDisplay,
    ...episodeUrls,
    ...feedUrls,
  ]);

  return {
    ...(primaryUrl ? { primaryUrl } : {}),
    displayUrls,
    source: isHttpUrl(systemEndpoint)
      ? "episode-endpoint"
      : episodeHttpUrl
        ? "episode"
        : feedHttpUrl
          ? "feed"
          : "none",
  };
}

export function getPodcastArtworkLogFields(episode?: PodcastEpisode | null) {
  const descriptor = resolvePodcastArtworkDescriptor(episode);
  let artworkHost: string | undefined;
  if (descriptor.primaryUrl) {
    try {
      artworkHost = new URL(descriptor.primaryUrl).host || undefined;
    } catch {
      artworkHost = undefined;
    }
  }

  return {
    artworkPresent: Boolean(descriptor.primaryUrl),
    artworkSource: descriptor.source,
    ...(artworkHost ? { artworkHost } : {}),
  };
}

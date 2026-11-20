import type { PodcastEpisode, PodcastFavoriteItem } from "@lumoralingo/api";
import type { I18nRuntime, LocaleFormatter } from "@lumoralingo/i18n";

export const PODCAST_DISCOVERY_LIMIT = 100;

export type PodcastHomeHelpersLocalization = {
  formatter: LocaleFormatter;
  t: I18nRuntime["t"];
};

export type PodcastTopTab =
  "library" | "search" | "downloads" | "favorites" | "playlists";

// UI-narrowed shape: the home screen normalizes unknown API payloads and keeps
// only fields rendered here, so it intentionally omits fields such as audio_url.
export interface RecentlyPlayedItem {
  episode: {
    id: number;
    title: string;
    duration_seconds?: number;
    image_url?: string | null;
    artwork?: PodcastArtworkResource | null;
    cover?: PodcastArtworkResource | null;
    position_seconds?: number;
    progress_percent?: number | null;
    is_finished?: boolean;
  };
  feed: {
    id: number;
    title: string;
    image_url?: string | null;
    artwork?: PodcastArtworkResource | null;
    cover?: PodcastArtworkResource | null;
  };
  last_played_at?: string | null;
}

type PodcastArtworkResource = {
  thumbnail_url?: string | null;
  image_url?: string | null;
  version?: string | null;
};

export type PodcastArtworkUrlResolver = (
  value?: string | null,
) => string | undefined;

export type PodcastArtworkCandidate = {
  artwork_url?: string | null;
  image_url?: string | null;
  thumbnail_url?: string | null;
  artwork?: PodcastArtworkResource | null;
  cover?: PodcastArtworkResource | null;
};

type FavoritePodcastItem = {
  favorited_at?: PodcastFavoriteItem["favorited_at"] | null;
  episode: Pick<PodcastFavoriteItem["episode"], "id">;
  feed: Pick<PodcastFavoriteItem["feed"], "id" | "title">;
};

type DownloadEpisodeMetadataItem = {
  episode: Partial<PodcastEpisode> & Pick<PodcastEpisode, "id">;
  feed?: PodcastArtworkCandidate | null;
};

type PodcastEpisodeIdentityCandidate = {
  id?: number | null;
  guid?: string | null;
  audio_url?: string | null;
};

const cleanUrl = (value?: string | null) => {
  const trimmed = value?.trim();
  return trimmed || undefined;
};

const identityUrlResolver: PodcastArtworkUrlResolver = (value) =>
  cleanUrl(value);

const resolveCandidateUrl = (
  value: string | null | undefined,
  resolver: PodcastArtworkUrlResolver,
) => {
  const cleaned = cleanUrl(value);
  return cleaned ? resolver(cleaned) || cleaned : undefined;
};

export const resolvePodcastArtworkImageUrls = (
  item?: PodcastArtworkCandidate | null,
  resolver: PodcastArtworkUrlResolver = identityUrlResolver,
) => {
  const urls = [
    resolveCandidateUrl(item?.artwork?.thumbnail_url, resolver),
    resolveCandidateUrl(item?.cover?.thumbnail_url, resolver),
    resolveCandidateUrl(item?.thumbnail_url, resolver),
    resolveCandidateUrl(item?.artwork?.image_url, resolver),
    resolveCandidateUrl(item?.image_url, resolver),
    resolveCandidateUrl(item?.artwork_url, resolver),
    resolveCandidateUrl(item?.cover?.image_url, resolver),
  ];
  return urls.filter(
    (url, index): url is string => Boolean(url) && urls.indexOf(url) === index,
  );
};

export const resolvePodcastArtworkImageUrl = (
  item?: PodcastArtworkCandidate | null,
  resolver: PodcastArtworkUrlResolver = identityUrlResolver,
) => resolvePodcastArtworkImageUrls(item, resolver)[0];

export const resolvePodcastArtworkSourceUrl = (
  item?: PodcastArtworkCandidate | null,
) =>
  cleanUrl(item?.artwork?.image_url) ||
  cleanUrl(item?.cover?.image_url) ||
  cleanUrl(item?.image_url) ||
  cleanUrl(item?.artwork_url);

export const resolvePodcastEpisodeArtworkImageUrls = (
  episode?: PodcastArtworkCandidate | null,
  feed?: PodcastArtworkCandidate | null,
  resolver: PodcastArtworkUrlResolver = identityUrlResolver,
) => {
  const episodeUrls = resolvePodcastArtworkImageUrls(episode, resolver);
  const feedUrls = resolvePodcastArtworkImageUrls(feed, resolver);
  const episodeSource = resolvePodcastArtworkSourceUrl(episode);
  const feedSource = resolvePodcastArtworkSourceUrl(feed);
  const preferFeed = Boolean(
    episodeSource && feedSource && episodeSource === feedSource,
  );
  const urls = preferFeed
    ? [...feedUrls, ...episodeUrls]
    : [...episodeUrls, ...feedUrls];
  return urls.filter(
    (url, index): url is string => Boolean(url) && urls.indexOf(url) === index,
  );
};

export const resolvePodcastEpisodeArtworkImageUrl = (
  episode?: PodcastArtworkCandidate | null,
  feed?: PodcastArtworkCandidate | null,
  resolver: PodcastArtworkUrlResolver = identityUrlResolver,
) => resolvePodcastEpisodeArtworkImageUrls(episode, feed, resolver)[0];

export const readStringParam = (value: string | string[] | undefined) => {
  if (Array.isArray(value)) {
    return value[0] ?? "";
  }
  return value ?? "";
};

export const normalizeTopTab = (value: string): PodcastTopTab => {
  switch (value) {
    case "search":
    case "downloads":
    case "favorites":
    case "playlists":
      return value;
    default:
      return "library";
  }
};

export type PodcastFavoritePlaybackBadgeState =
  "idle" | "playing" | "buffering";

export const resolvePodcastFavoritePlaybackBadgeState = ({
  isCurrent,
  isPlaying,
  isBuffering,
}: {
  isCurrent: boolean;
  isPlaying: boolean;
  isBuffering: boolean;
}): PodcastFavoritePlaybackBadgeState => {
  if (!isCurrent) return "idle";
  if (isBuffering) return "buffering";
  return isPlaying ? "playing" : "idle";
};

export const normalizeDownloadEpisodeMetadata = (
  item: DownloadEpisodeMetadataItem,
  resolver: PodcastArtworkUrlResolver = identityUrlResolver,
) => {
  const imageUrl = resolvePodcastEpisodeArtworkImageUrl(
    item.episode,
    item.feed,
    resolver,
  );
  return {
    ...item.episode,
    image_url: imageUrl,
  } satisfies Partial<PodcastEpisode> & Pick<PodcastEpisode, "id">;
};

export const buildDownloadCoverImageMap = (
  items: readonly DownloadEpisodeMetadataItem[],
  resolver: PodcastArtworkUrlResolver = identityUrlResolver,
) => {
  const coverByEpisodeId: Record<number, string> = {};
  for (const item of items) {
    const imageUrl = resolvePodcastEpisodeArtworkImageUrl(
      item.episode,
      item.feed,
      resolver,
    );
    if (imageUrl) {
      coverByEpisodeId[item.episode.id] = imageUrl;
    }
  }
  return coverByEpisodeId;
};

export const isSamePodcastEpisodeIdentity = (
  left: PodcastEpisodeIdentityCandidate | null | undefined,
  right: PodcastEpisodeIdentityCandidate | null | undefined,
) => {
  if (!left?.id || !right?.id || left.id !== right.id) {
    return false;
  }

  const leftGuid = cleanUrl(left.guid);
  const rightGuid = cleanUrl(right.guid);
  if (leftGuid && rightGuid) {
    return leftGuid === rightGuid;
  }

  const leftAudioUrl = cleanUrl(left.audio_url);
  const rightAudioUrl = cleanUrl(right.audio_url);
  if (leftAudioUrl && rightAudioUrl) {
    return leftAudioUrl === rightAudioUrl;
  }

  return false;
};

export const resolveDownloadedEpisodeCoverImageUrls = (
  episodeImageUrl: string | null | undefined,
  hydratedImageUrl: string | null | undefined,
  placeholderImageUrl: string,
  resolver: PodcastArtworkUrlResolver = identityUrlResolver,
) => {
  const urls = [
    resolveCandidateUrl(hydratedImageUrl, resolver),
    resolveCandidateUrl(episodeImageUrl, resolver),
    cleanUrl(placeholderImageUrl),
  ];
  return urls.filter(
    (url, index): url is string => Boolean(url) && urls.indexOf(url) === index,
  );
};

export const resolveDownloadedEpisodeCoverImageUrl = (
  episodeImageUrl: string | null | undefined,
  hydratedImageUrl: string | null | undefined,
  placeholderImageUrl: string,
  resolver: PodcastArtworkUrlResolver = identityUrlResolver,
) =>
  resolveDownloadedEpisodeCoverImageUrls(
    episodeImageUrl,
    hydratedImageUrl,
    placeholderImageUrl,
    resolver,
  )[0] || placeholderImageUrl;

export const formatDownloadSize = (bytes: number, formatter: LocaleFormatter) =>
  formatter.formatFileSize(bytes);

export const formatClockTime = (seconds: number) => {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
};

export const getProgressPercent = (position: number, duration: number) => {
  if (!duration || duration <= 0) return 0;
  return Math.min(100, Math.round((position / duration) * 1000) / 10);
};

export const getRecentlyPlayedProgressPercent = (
  episode: RecentlyPlayedItem["episode"],
) => {
  if (typeof episode.progress_percent === "number") {
    return Math.min(100, Math.max(0, episode.progress_percent));
  }
  return getProgressPercent(
    episode.position_seconds || 0,
    episode.duration_seconds || 0,
  );
};

export const normalizeRecentlyPlayedItems = (
  payload: unknown,
  { formatter, t }: PodcastHomeHelpersLocalization,
  resolver: PodcastArtworkUrlResolver = identityUrlResolver,
) => {
  const list = Array.isArray(payload) ? payload : [];
  return list
    .map((item) => {
      const candidate = item as Partial<RecentlyPlayedItem>;
      if (!candidate.episode || !candidate.feed || !candidate.episode.id) {
        return null;
      }
      return {
        episode: {
          id: candidate.episode.id,
          title:
            candidate.episode.title ||
            t("podcast:labels.episodeFallback", {
              id: formatter.formatNumber(candidate.episode.id),
            }),
          duration_seconds: candidate.episode.duration_seconds,
          image_url:
            resolvePodcastEpisodeArtworkImageUrl(
              candidate.episode,
              candidate.feed,
              resolver,
            ) ?? candidate.episode.image_url,
          position_seconds: candidate.episode.position_seconds || 0,
          progress_percent: candidate.episode.progress_percent,
          is_finished: candidate.episode.is_finished,
        },
        feed: {
          id: candidate.feed.id,
          title: candidate.feed.title || t("podcast:labels.unknownFeed"),
          image_url:
            resolvePodcastArtworkImageUrl(candidate.feed, resolver) ??
            candidate.feed.image_url,
        },
        last_played_at: candidate.last_played_at,
      } satisfies RecentlyPlayedItem;
    })
    .filter((item) => Boolean(item)) as RecentlyPlayedItem[];
};

export const filterRecentlyPlayedItems = (
  items: readonly RecentlyPlayedItem[],
) =>
  items.filter((item) => {
    if (item.episode.is_finished) return false;
    const duration = item.episode.duration_seconds || 0;
    if (!duration) return true;
    const remaining = Math.max(
      0,
      duration - (item.episode.position_seconds || 0),
    );
    return remaining > 3;
  });

const parseFavoriteTime = (value: string | null | undefined) => {
  const parsed = value ? Date.parse(value) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
};

export const sortFavoritesByFavoriteTime = <T extends FavoritePodcastItem>(
  items: readonly T[],
) =>
  [...items].sort((a, b) => {
    const left = parseFavoriteTime(a.favorited_at);
    const right = parseFavoriteTime(b.favorited_at);
    return right - left;
  });

export const groupFavoritesByFeed = <T extends FavoritePodcastItem>(
  items: readonly T[],
  compareTitles: (left: string, right: string) => number,
) => {
  const sortedByFavoriteTime = sortFavoritesByFavoriteTime(items);
  const groups = new Map<
    number,
    {
      title: string;
      latestFavoritedAt: number;
      data: T[];
    }
  >();

  for (const item of sortedByFavoriteTime) {
    const favoritedAt = parseFavoriteTime(item.favorited_at);
    const group = groups.get(item.feed.id);
    if (!group) {
      groups.set(item.feed.id, {
        title: item.feed.title,
        latestFavoritedAt: favoritedAt,
        data: [item],
      });
      continue;
    }

    group.data.push(item);
    group.latestFavoritedAt = Math.max(group.latestFavoritedAt, favoritedAt);
  }

  return [...groups.entries()]
    .map(([feedId, group]) => ({ feedId, ...group }))
    .sort((a, b) => {
      if (b.latestFavoritedAt !== a.latestFavoritedAt) {
        return b.latestFavoritedAt - a.latestFavoritedAt;
      }
      return compareTitles(a.title, b.title);
    });
};

export const getVisibleFavoriteFeedSections = <
  TSection extends { feedId: number; data: unknown[] },
>(
  sections: readonly TSection[],
  collapsedFeedIds: ReadonlySet<number>,
): Array<
  Omit<TSection, "data"> & { itemCount: number; data: TSection["data"] }
> =>
  sections.map((section) => ({
    ...section,
    itemCount: section.data.length,
    data: collapsedFeedIds.has(section.feedId)
      ? ([] as TSection["data"])
      : section.data,
  }));

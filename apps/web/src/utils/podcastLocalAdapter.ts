import {
  getEpisodesBatch,
  getFeedDetail,
  type PodcastEpisodeProgressFilter,
} from "../api/podcast";

export type LocalPodcastEpisodeLike = {
  id: number;
  title?: string | null;
  audio_url?: string | null;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
  } | null;
  published_at?: string | null;
  duration_seconds?: number | null;
  file_size?: number | null;
  transcript_status?: string | null;
  position_seconds?: number | null;
  is_finished?: boolean | null;
};

export type LocalPodcastFeedLike = {
  id?: number | null;
  title?: string | null;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
  } | null;
};

export type LocalPodcastEpisodeSnapshot = {
  id: number;
  title: string;
  audio_url: string;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
  published_at?: string | null;
  duration_seconds?: number;
  file_size?: number;
  transcript_status?: string;
  position_seconds?: number;
  progress_percent?: number | null;
  is_finished?: boolean;
  chapters?: unknown[];
};

export type LocalPodcastFeedSnapshot = {
  id: number;
  title: string;
  rss_url?: string;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
  author?: string | null;
  website_url?: string | null;
  description?: string | null;
  episode_count?: number;
};

export type PodcastEpisodeCacheInput = {
  episodeId: number;
  title: string;
  audioUrl: string;
  feedId?: number | null;
  feedTitle?: string | null;
  feedImageUrl?: string | null;
  imageUrl?: string | null;
  publishedAt?: string | null;
  durationSeconds?: number | null;
  fileSize?: number | null;
  transcriptStatus?: string | null;
  positionSeconds?: number | null;
  isFinished?: boolean | null;
};

export type PodcastEpisodeBatchItem = {
  episode: LocalPodcastEpisodeSnapshot;
  feed: LocalPodcastFeedSnapshot;
  is_finished?: boolean;
  transcript_status?: string;
};

export type PodcastFeedDetail = {
  feed: LocalPodcastFeedSnapshot & { rss_url: string };
  episodes: LocalPodcastEpisodeSnapshot[];
  is_subscribed: boolean;
  total_episodes: number;
};

function pickImageUrl(
  item?: {
    image_url?: string | null;
    artwork?: { thumbnail_url?: string | null; image_url?: string | null } | null;
  } | null,
): string | null {
  return item?.image_url || item?.artwork?.thumbnail_url || item?.artwork?.image_url || null;
}

export function toDesktopLocalPodcastEpisodeInput(
  episode: LocalPodcastEpisodeLike,
  feed?: LocalPodcastFeedLike | null,
): PodcastEpisodeCacheInput {
  return {
    episodeId: episode.id,
    title: episode.title || `Episode ${episode.id}`,
    audioUrl: episode.audio_url || "",
    feedId: typeof feed?.id === "number" ? feed.id : undefined,
    feedTitle: feed?.title || undefined,
    feedImageUrl: pickImageUrl(feed),
    imageUrl: pickImageUrl(episode),
    publishedAt: episode.published_at || undefined,
    durationSeconds:
      typeof episode.duration_seconds === "number"
        ? episode.duration_seconds
        : undefined,
    fileSize: typeof episode.file_size === "number" ? episode.file_size : undefined,
    transcriptStatus: episode.transcript_status || undefined,
    positionSeconds:
      typeof episode.position_seconds === "number"
        ? episode.position_seconds
        : undefined,
    isFinished:
      typeof episode.is_finished === "boolean" ? episode.is_finished : undefined,
  };
}

export async function cacheDesktopLocalPodcastEpisode(
  episode: LocalPodcastEpisodeLike,
  feed?: LocalPodcastFeedLike | null,
): Promise<null> {
  void toDesktopLocalPodcastEpisodeInput(episode, feed);
  return null;
}

export async function getLocalPodcastEpisodesBatch(
  episodeIds: number[],
): Promise<PodcastEpisodeBatchItem[]> {
  return getEpisodesBatch(episodeIds) as Promise<PodcastEpisodeBatchItem[]>;
}

export async function getLocalPodcastFeedDetail(
  feedId: number,
  limit: number,
  offset: number,
  query = "",
  progressFilter: PodcastEpisodeProgressFilter = "all",
): Promise<PodcastFeedDetail | null> {
  return getFeedDetail(feedId, limit, offset, query, progressFilter) as Promise<
    PodcastFeedDetail
  >;
}

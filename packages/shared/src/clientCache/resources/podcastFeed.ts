import type {
  PodcastEpisodeProgressFilter,
  PodcastArtworkResource,
} from "@noquitlingo/api";
import { CacheReadError } from "../errors";
import { fetchConditionalCacheJson } from "../conditionalJson";
import type { CacheResource } from "../types";
import { cacheSafeResourceUrl, type NavigationRequest } from "./navigation";
import {
  projectPodcastSubscriptions,
  type CachedPodcastFeed,
} from "./podcastCatalog";

export interface CachedPodcastEpisodeCore {
  id: number;
  guid: string;
  title: string;
  audio_url: string;
  feed_title?: string;
  description?: string;
  duration_seconds?: number;
  file_size?: number;
  image_url?: string;
  artwork?: PodcastArtworkResource;
  published_at?: string;
  /** Content availability only. Active/failed provider jobs have a live owner. */
  transcript_available: boolean;
}
export interface CachedPodcastFeedPage {
  offset: number;
  total_episodes: number;
  feed: CachedPodcastFeed;
  episodes: CachedPodcastEpisodeCore[];
}
export interface CachedPodcastFeedStatePage {
  offset: number;
  total_episodes: number;
  is_subscribed: boolean;
  episodes: Array<{
    id: number;
    position_seconds: number;
    position_updated_at_ms?: number;
    progress_percent?: number;
    is_finished: boolean;
  }>;
}
export interface PodcastFeedPageOptions {
  feedId: number;
  pageSize: number;
  offset: number;
  index: number;
  revision?: number;
  locale: string;
  query?: string;
  progressFilter?: PodcastEpisodeProgressFilter;
}
const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const string = (value: unknown): string =>
  typeof value === "string" ? value : invalid();
const number = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : invalid();
const integer = (value: unknown): number =>
  Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : invalid();
const boolean = (value: unknown): boolean =>
  typeof value === "boolean" ? value : invalid();
const id = (value: unknown): number =>
  integer(value) > 0 ? Number(value) : invalid();

function pageInput(value: unknown, options: PodcastFeedPageOptions) {
  const row = object(value);
  const feed = object(row.feed);
  if (
    id(feed.id) !== options.feedId ||
    !Array.isArray(row.episodes) ||
    row.episodes.length > options.pageSize
  )
    invalid();
  const episodes = row.episodes as unknown[];
  if (
    new Set(episodes.map((episode) => id(object(episode).id))).size !==
    episodes.length
  )
    invalid();
  return { row, feed, episodes, total: integer(row.total_episodes) };
}
export function projectPodcastFeedPage(
  value: unknown,
  options: PodcastFeedPageOptions,
): CachedPodcastFeedPage {
  const { feed, episodes, total } = pageInput(value, options);
  const projectedFeed = projectPodcastSubscriptions([feed])[0];
  return {
    offset: options.offset,
    total_episodes: total,
    feed: projectedFeed,
    episodes: episodes.map((value) => {
      const row = object(value);
      const episode: CachedPodcastEpisodeCore = {
        id: id(row.id),
        guid: /^https?:/i.test(string(row.guid))
          ? (cacheSafeResourceUrl(row.guid) ?? "")
          : string(row.guid),
        title: string(row.title),
        // A stripped URL must be resolved live, never reconstructed from a preview.
        audio_url: cacheSafeResourceUrl(row.audio_url) ?? "",
        feed_title: projectedFeed.title,
        transcript_available:
          row.transcript_available === true ||
          row.transcript_status === "completed",
      };
      for (const key of ["description", "published_at"] as const) {
        if (row[key] != null) episode[key] = string(row[key]);
      }
      for (const key of ["duration_seconds", "file_size"] as const) {
        if (row[key] != null) episode[key] = number(row[key]);
      }
      const image = cacheSafeResourceUrl(row.image_url);
      if (image) episode.image_url = image;
      if (row.artwork != null) {
        const artwork = object(row.artwork);
        episode.artwork = {
          thumbnail_url: cacheSafeResourceUrl(artwork.thumbnail_url),
          image_url: cacheSafeResourceUrl(artwork.image_url),
          version: artwork.version == null ? null : string(artwork.version),
        };
      }
      return episode;
    }),
  };
}
export function projectPodcastFeedStatePage(
  value: unknown,
  options: PodcastFeedPageOptions,
): CachedPodcastFeedStatePage {
  const { row, episodes, total } = pageInput(value, options);
  return {
    offset: options.offset,
    total_episodes: total,
    is_subscribed: boolean(row.is_subscribed),
    episodes: episodes.map((value) => {
      const row = object(value);
      const progress =
        row.progress_percent == null ? undefined : number(row.progress_percent);
      if (progress != null && progress > 100) invalid();
      return {
        id: id(row.id),
        position_seconds: number(row.position_seconds),
        ...(row.position_updated_at_ms == null
          ? {}
          : { position_updated_at_ms: integer(row.position_updated_at_ms) }),
        ...(progress == null ? {} : { progress_percent: progress }),
        is_finished: boolean(row.is_finished),
      };
    }),
  };
}

function resource<T extends { offset: number }>(
  request: NavigationRequest,
  options: PodcastFeedPageOptions,
  state: boolean,
  project: (value: unknown, options: PodcastFeedPageOptions) => T,
): CacheResource<T> {
  const { feedId, pageSize, offset, index, revision, locale } = options;
  const query = options.query?.trim() ?? "";
  const progressFilter = options.progressFilter ?? "all";
  if (
    !Number.isSafeInteger(feedId) ||
    feedId < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    (index === 0 && offset !== 0) ||
    !["all", "unfinished", "finished"].includes(progressFilter) ||
    query.length > 256
  )
    invalid();
  const params = new URLSearchParams({
    limit: String(pageSize),
    offset: String(offset),
  });
  if (query) params.set("q", query);
  if (progressFilter !== "all") params.set("progress_filter", progressFilter);
  return {
    denialDomains: ["podcast-catalog", "user-state-preview"],
    // A progress-filtered list's membership is user state, even when individual
    // episode metadata is stable. Never keep that membership for a whole day.
    domain:
      state || progressFilter !== "all"
        ? "user-state-preview"
        : "podcast-catalog",
    representation: state
      ? "podcast-feed-state-page-v1"
      : "podcast-feed-core-page-v1",
    id: String(feedId),
    parameters: {
      pageSize,
      locale,
      progressFilter,
      // Text can look like a URL or contain an unmatched UTF-16 surrogate.
      // Prefix it as text; URI encoding can throw during an in-progress edit.
      queryText: query ? `text:${query}` : null,
    },
    page: { index, ...(revision == null ? {} : { revision }) },
    validate: (value): value is T => {
      try {
        const row = object(value);
        if (row.offset !== offset) return false;
        // The state snapshot intentionally has no feed metadata. Supply only the
        // requested identity to the same projection validator when restoring it.
        const input = state ? { ...row, feed: { id: feedId } } : row;
        return (
          JSON.stringify(project(input, options)) === JSON.stringify(value)
        );
      } catch {
        return false;
      }
    },
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        request: (init) =>
          request(`/api/podcast/feed/${feedId}?${params}`, init),
        project: (value) => project(value, options),
      }),
  };
}

export const podcastFeedPageResource = (
  request: NavigationRequest,
  options: PodcastFeedPageOptions,
) => resource(request, options, false, projectPodcastFeedPage);
export const podcastFeedStatePageResource = (
  request: NavigationRequest,
  options: PodcastFeedPageOptions,
) => resource(request, options, true, projectPodcastFeedStatePage);

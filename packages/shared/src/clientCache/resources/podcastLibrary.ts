import type {
  PodcastCategory,
  PodcastDiscoveryEntry,
  PodcastFavoriteItem,
  PodcastPlaylist,
} from "@lumoralingo/api";
import { CacheReadError, cacheReadErrorForStatus } from "../errors";
import type { CacheParameters, CacheResource } from "../types";
import { cacheSafeResourceUrl } from "./navigation";
import { projectPodcastFeedPage } from "./podcastFeed";

const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const text = (value: unknown): string =>
  typeof value === "string" && value.length <= 32_768 ? value : invalid();
const id = (value: unknown): number =>
  Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : invalid();
const array = (value: unknown, limit: number): unknown[] =>
  Array.isArray(value) && value.length <= limit ? value : invalid();

/** An explicit allowlisted API read, not a general HTTP/Query persister. */
function resource<T>(
  name: string,
  load: () => Promise<unknown>,
  parameters: Record<string, CacheParameters>,
  project: (value: unknown) => T,
): CacheResource<T> {
  return {
    domain: "podcast-catalog",
    representation: `podcast-${name}-v1`,
    id: name,
    parameters,
    validate: (value): value is T => {
      try {
        return JSON.stringify(project(value)) === JSON.stringify(value);
      } catch {
        return false;
      }
    },
    fetch: async ({ signal }) => {
      try {
        const value = await load();
        if (signal.aborted) throw new CacheReadError("obsolete");
        return { status: "modified", data: project(value), cacheable: true };
      } catch (error) {
        if (signal.aborted) throw new CacheReadError("obsolete");
        if (error instanceof CacheReadError) throw error;
        const status = (error as { status?: unknown } | null)?.status;
        throw typeof status === "number"
          ? cacheReadErrorForStatus(status)
          : new CacheReadError("unavailable");
      }
    },
  };
}

export function projectPodcastCategories(value: unknown): PodcastCategory[] {
  return array(value, 100).map((value) => {
    const row = object(value);
    return { slug: text(row.slug), name: text(row.name), id: text(row.id) };
  });
}

export function projectPodcastTrending(
  value: unknown,
): PodcastDiscoveryEntry[] {
  return array(value, 100).map((value) => {
    const row = object(value);
    const rss = cacheSafeResourceUrl(row.rss_url);
    if (!rss) return invalid();
    const artwork = row.artwork == null ? null : object(row.artwork);
    return {
      title: text(row.title),
      rss_url: rss,
      author: row.author == null ? null : text(row.author),
      description: row.description == null ? null : text(row.description),
      artwork_url: cacheSafeResourceUrl(row.artwork_url),
      artwork: artwork
        ? {
            thumbnail_url: cacheSafeResourceUrl(artwork.thumbnail_url),
            image_url: cacheSafeResourceUrl(artwork.image_url),
          }
        : null,
      language: row.language == null ? null : text(row.language),
      categories: array(row.categories ?? [], 100).map((value) => {
        const category = object(value);
        return { slug: text(category.slug), name: text(category.name) };
      }),
      // This is a display snapshot. Subscription actions still resolve live state.
      is_subscribed: row.is_subscribed === true,
    };
  });
}

export type CachedPodcastLibraryEpisode = Pick<
  PodcastFavoriteItem,
  "episode" | "feed"
>;

export function projectPodcastLibraryEpisodes(
  value: unknown,
): CachedPodcastLibraryEpisode[] {
  return array(value, 500).map((value) => {
    const row = object(value);
    const episode = object(row.episode);
    const feed = object(row.feed);
    const projected = projectPodcastFeedPage(
      {
        feed,
        total_episodes: 1,
        episodes: [
          { ...episode, guid: episode.guid ?? String(id(episode.id)) },
        ],
      },
      {
        feedId: id(feed.id),
        pageSize: 1,
        offset: 0,
        index: 0,
        locale: "en-US",
      },
    );
    const { transcript_available, ...core } = projected.episodes[0];
    return {
      episode: {
        ...core,
        // Library metadata cannot restore progress or in-flight transcription jobs.
        // Playback resolves the authoritative resume position/download independently.
        transcript_status: transcript_available ? "completed" : "none",
        position_seconds: 0,
        is_finished: false,
      },
      feed: projected.feed,
    };
  });
}

export function projectPodcastFavorites(value: unknown): PodcastFavoriteItem[] {
  const rows = array(value, 500);
  return projectPodcastLibraryEpisodes(rows).map((item, index) => {
    const row = object(rows[index]);
    return {
      ...item,
      ...(row.favorited_at == null
        ? {}
        : { favorited_at: text(row.favorited_at) }),
    };
  });
}

export function projectPodcastPlaylist(value: unknown): PodcastPlaylist {
  const row = object(value);
  return {
    id: text(row.id),
    name: text(row.name),
    is_default: row.is_default === true,
    created_at: text(row.created_at),
    updated_at: text(row.updated_at),
    items: array(row.items, 10_000).map((value) => {
      const item = object(value);
      return { episode_id: id(item.episode_id), added_at: text(item.added_at) };
    }),
  };
}

export const podcastTrendingResource = (
  load: () => Promise<unknown>,
  options: { locale: string; limit: number; category?: string | null },
) =>
  resource(
    "trending",
    load,
    { ...options, category: options.category ?? null },
    projectPodcastTrending,
  );

export const podcastCategoriesResource = (
  load: () => Promise<unknown>,
  locale: string,
) => resource("categories", load, { locale }, projectPodcastCategories);

export const podcastFavoritesResource = (
  load: () => Promise<unknown>,
  options: { locale: string; limit: number; offset: number },
) => resource("favorites", load, options, projectPodcastFavorites);

export const podcastPlaylistsResource = (load: () => Promise<unknown>) =>
  resource("playlists", load, {}, (value) =>
    array(value, 500).map(projectPodcastPlaylist),
  );

export const podcastPlaylistResource = (
  load: () => Promise<unknown>,
  playlistId: string,
) =>
  resource("playlist", load, { playlistId }, (value) => {
    const playlist = projectPodcastPlaylist(value);
    return playlist.id === playlistId ? playlist : invalid();
  });

export const podcastLibraryEpisodesResource = (
  load: () => Promise<unknown>,
  episodeIds: number[],
) => {
  const ids = [...new Set(episodeIds.map(id))].sort((a, b) => a - b);
  if (ids.length > 500) invalid();
  return resource("library-episodes", load, { episodeIds: ids }, (value) => {
    const items = projectPodcastLibraryEpisodes(value);
    if (items.some((item) => !ids.includes(item.episode.id))) invalid();
    return items;
  });
};

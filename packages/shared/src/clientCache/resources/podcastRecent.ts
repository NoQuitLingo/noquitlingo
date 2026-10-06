import type { PodcastArtworkResource } from "@lumoralingo/api";
import { CacheReadError } from "../errors";
import { fetchConditionalCacheJson } from "../conditionalJson";
import type { CacheResource } from "../types";
import { cacheSafeResourceUrl, type NavigationRequest } from "./navigation";

/** Display-only resume preview. Playback still resolves current server progress. */
export interface CachedPodcastRecentItem {
  episode: {
    id: number;
    title: string;
    duration_seconds: number;
    position_seconds: number;
    is_finished: boolean;
    image_url?: string;
    artwork?: PodcastArtworkResource;
  };
  feed: {
    id: number;
    title: string;
    image_url?: string;
    artwork?: PodcastArtworkResource;
  };
}

const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const nonnegative = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : invalid();
function identity(value: unknown) {
  const row = object(value);
  if (
    !Number.isSafeInteger(row.id) ||
    Number(row.id) < 1 ||
    typeof row.title !== "string"
  )
    invalid();
  const image = cacheSafeResourceUrl(row.image_url);
  const artwork = row.artwork == null ? null : object(row.artwork);
  return {
    id: row.id as number,
    title: row.title as string,
    ...(image ? { image_url: image } : {}),
    ...(artwork
      ? {
          artwork: {
            thumbnail_url: cacheSafeResourceUrl(artwork.thumbnail_url),
            image_url: cacheSafeResourceUrl(artwork.image_url),
            version:
              typeof artwork.version === "string" ? artwork.version : null,
          },
        }
      : {}),
  };
}
export function projectPodcastRecent(
  value: unknown,
): CachedPodcastRecentItem[] {
  if (!Array.isArray(value) || value.length > 100) return invalid();
  return value.map((input) => {
    const row = object(input);
    const episode = object(row.episode);
    return {
      episode: {
        ...identity(episode),
        duration_seconds: nonnegative(episode.duration_seconds ?? 0),
        position_seconds: nonnegative(episode.position_seconds ?? 0),
        is_finished: episode.is_finished === true,
      },
      feed: identity(row.feed),
    };
  });
}
export function podcastRecentResource(
  request: NavigationRequest,
  locale: string,
): CacheResource<CachedPodcastRecentItem[]> {
  return {
    domain: "user-state-preview",
    representation: "podcast-recent-v1",
    id: "recently-played",
    parameters: {}, // Numerical/catalog identity is independent of UI labels.
    validate: (value): value is CachedPodcastRecentItem[] => {
      try {
        return (
          JSON.stringify(projectPodcastRecent(value)) === JSON.stringify(value)
        );
      } catch {
        return false;
      }
    },
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        request: (init) => request("/api/podcast/recently-played", init),
        project: projectPodcastRecent,
      }),
  };
}

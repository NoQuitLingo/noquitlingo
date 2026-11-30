import type { PodcastFeed, PodcastArtworkResource } from "@lumoralingo/api";
import { CacheReadError } from "../errors";
import { fetchConditionalCacheJson } from "../conditionalJson";
import { cacheSafeResourceUrl, type NavigationRequest } from "./navigation";
import type { CacheResource } from "../types";

export interface CachedPodcastFeed extends PodcastFeed {
  artwork?: PodcastArtworkResource | null;
}
export function projectPodcastSubscriptions(
  value: unknown,
): CachedPodcastFeed[] {
  if (!Array.isArray(value)) throw new CacheReadError("invalid-response");
  return value.map((input: unknown) => {
    if (!input || typeof input !== "object")
      throw new CacheReadError("invalid-response");
    const row = input as Record<string, unknown>;
    if (
      !Number.isSafeInteger(row.id) ||
      Number(row.id) < 1 ||
      typeof row.title !== "string"
    )
      throw new CacheReadError("invalid-response");
    const feed: CachedPodcastFeed = {
      id: row.id as number,
      title: row.title,
      rss_url: cacheSafeResourceUrl(row.rss_url) ?? "",
    };
    for (const key of ["description", "author", "category"] as const) {
      if (row[key] == null) continue;
      if (typeof row[key] !== "string")
        throw new CacheReadError("invalid-response");
      feed[key] = row[key];
    }
    for (const key of ["image_url", "website_url"] as const) {
      const url = cacheSafeResourceUrl(row[key]);
      if (url) feed[key] = url;
    }
    if (row.episode_import_status != null) {
      const status = row.episode_import_status;
      if (status !== "ready" && status !== "pending" && status !== "failed")
        throw new CacheReadError("invalid-response");
      feed.episode_import_status = status;
    }
    if (row.episode_count != null) {
      if (
        !Number.isSafeInteger(row.episode_count) ||
        Number(row.episode_count) < 0
      )
        throw new CacheReadError("invalid-response");
      feed.episode_count = row.episode_count as number;
    }
    if (
      row.artwork &&
      typeof row.artwork === "object" &&
      !Array.isArray(row.artwork)
    ) {
      const artwork = row.artwork as Record<string, unknown>;
      feed.artwork = {
        thumbnail_url: cacheSafeResourceUrl(artwork.thumbnail_url),
        image_url: cacheSafeResourceUrl(artwork.image_url),
        version: typeof artwork.version === "string" ? artwork.version : null,
      };
    }
    return feed;
  });
}

export function podcastSubscriptionsResource(
  request: NavigationRequest,
  locale: string,
): CacheResource<CachedPodcastFeed[]> {
  return {
    domain: "podcast-catalog",
    representation: "podcast-subscriptions-v1",
    id: "subscriptions",
    parameters: { locale },
    validate: (value): value is CachedPodcastFeed[] => {
      try {
        return (
          JSON.stringify(projectPodcastSubscriptions(value)) ===
          JSON.stringify(value)
        );
      } catch {
        return false;
      }
    },
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        request: (init) => request("/api/podcast/feeds", init),
        project: projectPodcastSubscriptions,
      }),
  };
}

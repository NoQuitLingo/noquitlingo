import type { CacheLimits, CachePolicy, CacheResource } from "./types";

const second = 1_000;
const minute = 60 * second;
const hour = 60 * minute;
const day = 24 * hour;
const MiB = 1024 * 1024;

function policy(
  freshMs: number,
  displayMs: number,
  retainMs: number,
  maxEntries: number,
  maxBytes: number,
  maxEntryBytes: number,
): CachePolicy {
  return Object.freeze({
    freshMs,
    displayMs,
    retainMs,
    maxEntries,
    maxBytes,
    maxEntryBytes,
  });
}

export const CLIENT_CACHE_LIMITS: CacheLimits = Object.freeze({
  maxEntries: 1_200,
  maxBytes: 192 * MiB,
  domains: Object.freeze({
    navigation: policy(minute, day, 7 * day, 80, 8 * MiB, MiB),
    "podcast-catalog": policy(5 * minute, day, 7 * day, 120, 12 * MiB, MiB),
    "player-core": policy(hour, 7 * day, 30 * day, 40, 48 * MiB, 4 * MiB),
    // Active + 20 recent roots, each with three neighbors and two variants,
    // can require 168 entries before Review/on-demand material. Keep the byte cap.
    "reading-core": policy(hour, 7 * day, 30 * day, 256, 64 * MiB, 4 * MiB),
    dictionary: policy(day, 7 * day, 30 * day, 300, 16 * MiB, MiB / 2),
    statistics: policy(minute, day, 7 * day, 80, 8 * MiB, MiB),
    "visual-content": policy(hour, 7 * day, 30 * day, 120, 32 * MiB, 2 * MiB),
    "ocr-result": policy(5 * minute, 7 * day, 30 * day, 120, 24 * MiB, MiB),
    "review-preview": policy(
      5 * second,
      15 * minute,
      day,
      20,
      2 * MiB,
      MiB / 4,
    ),
    "user-state-preview": policy(
      5 * second,
      15 * minute,
      day,
      80,
      4 * MiB,
      MiB / 2,
    ),
  }),
});

/** Last-known Continue and Podcast Search previews may restore throughout
 * their retention window without extending freshness or authentication. */
export function getCacheDisplayMs(
  resource: Pick<CacheResource<unknown>, "domain" | "representation">,
  limits: CacheLimits = CLIENT_CACHE_LIMITS,
): number {
  const policy = limits.domains[resource.domain];
  const displayThroughRetention =
    (resource.domain === "user-state-preview" &&
      resource.representation === "navigation-continue-v1") ||
    (resource.domain === "podcast-catalog" &&
      (resource.representation === "podcast-trending-v1" ||
        resource.representation === "podcast-categories-v1"));
  return displayThroughRetention ? policy.retainMs : policy.displayMs;
}

export const CLIENT_CACHE_MAX_PAGES = 3;
export const CLIENT_CACHE_SCHEMA = 1 as const;
// v4 rebuilds disposable JSON rows when replacing native-unsafe NUL tombstones.
// Existing adapter upgrades preserve/increment old tombstones to fence writers.
export const CLIENT_CACHE_STORAGE_VERSION = 4;

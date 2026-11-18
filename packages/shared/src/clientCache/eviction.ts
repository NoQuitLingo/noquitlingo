import type { CacheDomain, CacheLimits, CacheMetadata } from "./types";
import { hasRevisionRetention } from "./localRetention";

/** Shared deterministic LRU policy; adapters apply the plan inside their transaction. */
export function planCacheEviction(
  entries: readonly CacheMetadata[],
  limits: CacheLimits,
  now: number,
): CacheMetadata[] {
  const ordered = [...entries].sort(
    (a, b) =>
      b.accessedAt - a.accessedAt ||
      (a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  const removed: CacheMetadata[] = [];
  let totalBytes = 0;
  let totalEntries = 0;
  const domainUsage = new Map<
    CacheDomain,
    { bytes: number; entries: number }
  >();
  for (const entry of ordered) {
    const policy = limits.domains[entry.domain];
    const usage = domainUsage.get(entry.domain) ?? { bytes: 0, entries: 0 };
    if (
      !policy ||
      !Number.isSafeInteger(entry.bytes) ||
      entry.bytes < 0 ||
      !Number.isFinite(entry.retainUntil) ||
      (!hasRevisionRetention(entry) && entry.retainUntil <= now) ||
      entry.bytes > policy.maxEntryBytes ||
      usage.entries + 1 > policy.maxEntries ||
      usage.bytes + entry.bytes > policy.maxBytes ||
      totalEntries + 1 > limits.maxEntries ||
      totalBytes + entry.bytes > limits.maxBytes
    ) {
      removed.push(entry);
      continue;
    }
    usage.bytes += entry.bytes;
    usage.entries += 1;
    domainUsage.set(entry.domain, usage);
    totalBytes += entry.bytes;
    totalEntries += 1;
  }
  return removed;
}

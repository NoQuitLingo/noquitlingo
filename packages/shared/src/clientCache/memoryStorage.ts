import { planCacheEviction } from "./eviction";
import { hasRevisionRetention } from "./localRetention";
import {
  isCachePageMetadataValid,
  isCachePageCurrent,
  planCachePageWrite,
  reserveCachePageRevision,
} from "./pagination";
import { utf8ByteLength } from "./identity";
import { cacheGenerationScope, cacheInvalidationScopes } from "./generations";
import type { CacheEntry, ClientCacheStorage } from "./types";

/** Bounded fallback and reusable storage contract fixture; not a disk substitute. */
export function createMemoryCacheStorage(): ClientCacheStorage {
  const entries = new Map<string, CacheEntry>();
  const generations = new Map<string, number>();
  const pageCounters = new Map<string, number>();
  const id = (scope: string, key: string) => JSON.stringify([scope, key]);
  return {
    async read(scope, key, now, options) {
      const pageRevision = options?.reservePageRevision
        ? reserveCachePageRevision(pageCounters.get(scope) ?? 0)
        : undefined;
      if (pageRevision !== undefined) pageCounters.set(scope, pageRevision);
      let entry = entries.get(id(scope, key));
      if (
        entry &&
        !isCachePageCurrent(
          entry,
          entry.pageFamily
            ? entries.get(id(scope, entry.pageFamily))
            : undefined,
          now,
        )
      )
        entry = undefined;
      if (entry) entry.accessedAt = now;
      return {
        generation: generations.get(cacheGenerationScope(scope, key)) ?? 0,
        entry: entry ? { ...entry } : null,
        ...(pageRevision !== undefined ? { pageRevision } : {}),
      };
    },
    async commit(entry, expectedGeneration, limits, now) {
      if (
        (generations.get(cacheGenerationScope(entry.scope, entry.key)) ?? 0) !==
        expectedGeneration
      ) {
        return { status: "obsolete", evicted: 0 };
      }
      const policy = limits.domains[entry.domain];
      if (
        !policy ||
        utf8ByteLength(entry.payload) !== entry.bytes ||
        !isCachePageMetadataValid(entry) ||
        (entry.retention !== undefined && !hasRevisionRetention(entry)) ||
        (entry.needsRevalidation !== undefined &&
          typeof entry.needsRevalidation !== "boolean") ||
        entry.bytes > policy.maxEntryBytes ||
        entry.bytes > limits.maxBytes
      ) {
        entries.delete(id(entry.scope, entry.key));
        return { status: "rejected", evicted: 0 };
      }
      const page = planCachePageWrite(
        entry,
        entry.pageFamily
          ? entries.get(id(entry.scope, entry.pageFamily))
          : undefined,
        pageCounters.get(entry.scope) ?? 0,
        now,
        entries.get(id(entry.scope, entry.key)),
      );
      if (!page) return { status: "obsolete", evicted: 0 };
      entry = page.entry;
      pageCounters.set(entry.scope, page.counter);
      let removedPages = 0;
      if (page.replaceTail || page.discardFamily) {
        for (const [key, old] of entries) {
          if (
            old.scope === entry.scope &&
            old.pageFamily === entry.pageFamily &&
            (page.discardFamily || old.key !== entry.key)
          ) {
            entries.delete(key);
            removedPages++;
          }
        }
      }
      if (page.discardFamily)
        return { status: "rejected", evicted: removedPages };
      entries.set(id(entry.scope, entry.key), { ...entry });
      const evictions = planCacheEviction([...entries.values()], limits, now);
      for (const removed of evictions)
        entries.delete(id(removed.scope, removed.key));
      return {
        status: entries.has(id(entry.scope, entry.key)) ? "stored" : "rejected",
        evicted: evictions.length + removedPages,
        ...(entries.has(id(entry.scope, entry.key)) &&
        entry.pageRevision != null
          ? { pageRevision: entry.pageRevision }
          : {}),
      };
    },
    async invalidate(scope, domains, reason, mode) {
      for (const target of cacheInvalidationScopes(scope, domains))
        generations.set(target, (generations.get(target) ?? 0) + 1);
      for (const [key, entry] of entries) {
        if (
          entry.scope === scope &&
          (!domains || domains.includes(entry.domain))
        ) {
          if (
            !reason &&
            domains &&
            mode === "refresh" &&
            hasRevisionRetention(entry)
          )
            entries.set(key, { ...entry, needsRevalidation: true });
          else entries.delete(key);
        }
      }
    },
    async usage(scope, domains) {
      let count = 0;
      let bytes = 0;
      for (const entry of entries.values()) {
        if (scope !== undefined && entry.scope !== scope) continue;
        if (domains && !domains.includes(entry.domain)) continue;
        count++;
        bytes += entry.bytes;
      }
      return { entries: count, bytes };
    },
  };
}

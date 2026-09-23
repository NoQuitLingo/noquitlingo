import { CLIENT_CACHE_LIMITS } from "./policies";
import { createPersistenceDiagnostics } from "./persistenceDiagnostics";
import type { CacheDiagnostics, CacheDomain, CacheEvent } from "./types";

const events: CacheEvent[] = [
  "hit",
  "stale-hit",
  "miss",
  "revalidate",
  "storage-failure",
  "eviction",
  "obsolete",
];
export interface CacheDomainDiagnostics {
  events: Record<CacheEvent, number>;
  /** Entire cache.read operation, including an awaited refresh, not first paint. */
  readCount: number;
  averageReadMs: number;
  maxReadMs: number;
}

/** Bounded counters only: no keys, paths, content, tokens, scope IDs or errors. */
export function createClientCacheDiagnostics(): CacheDiagnostics &
  ReturnType<typeof createPersistenceDiagnostics> & {
    snapshot(): Record<CacheDomain, CacheDomainDiagnostics>;
  } {
  const counters = Object.fromEntries(
    Object.keys(CLIENT_CACHE_LIMITS.domains).map((domain) => [
      domain,
      {
        events: Object.fromEntries(events.map((event) => [event, 0])) as Record<
          CacheEvent,
          number
        >,
        readCount: 0,
        averageReadMs: 0,
        maxReadMs: 0,
      },
    ]),
  ) as Record<CacheDomain, CacheDomainDiagnostics>;
  return {
    ...createPersistenceDiagnostics(),
    record(domain, event, count = 1) {
      if (
        !Object.hasOwn(counters, domain) ||
        !events.includes(event) ||
        !Number.isSafeInteger(count) ||
        count < 0
      )
        return;
      counters[domain].events[event] = Math.min(
        Number.MAX_SAFE_INTEGER,
        counters[domain].events[event] + count,
      );
    },
    readDuration(domain, duration) {
      if (
        !Object.hasOwn(counters, domain) ||
        !Number.isFinite(duration) ||
        duration < 0
      )
        return;
      const value = counters[domain];
      const bounded = Math.min(duration, 24 * 60 * 60 * 1000);
      value.readCount = Math.min(Number.MAX_SAFE_INTEGER, value.readCount + 1);
      value.averageReadMs += (bounded - value.averageReadMs) / value.readCount;
      value.maxReadMs = Math.max(value.maxReadMs, bounded);
    },
    snapshot: () =>
      Object.fromEntries(
        Object.entries(counters).map(([domain, value]) => [
          domain,
          { ...value, events: { ...value.events } },
        ]),
      ) as Record<CacheDomain, CacheDomainDiagnostics>,
  };
}

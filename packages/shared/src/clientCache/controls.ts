import type { ClientReadCache } from "./clientReadCache";
import type { MediaReadCache } from "./media/mediaReadCache";
import { MEDIA_CACHE_LIMITS, PAGE_IMAGE_CACHE_LIMITS } from "./media/types";
import { CLIENT_CACHE_LIMITS } from "./policies";
import { CacheReadError } from "./errors";
import type { CacheDomain, CacheUsage } from "./types";

export type ClientCacheCategory = CacheDomain | "cover-images" | "page-images";
export interface ClientCacheUsageRow {
  category: ClientCacheCategory;
  /** Payload/indexed media bytes, not SQLite allocated pages or WAL size. */
  usage: CacheUsage | null;
  maxBytes: number | null;
}
type ImageOwner = Pick<MediaReadCache, "usage" | "invalidateScope">;

/** Settings use only disposable read-cache owners. No dependency on progress
 * outboxes, explicit downloads, Media3 playback cache or a business database. */
export function createClientCacheControls(
  cache: ClientReadCache,
  covers?: ImageOwner,
  pages?: ImageOwner,
) {
  let epoch = 0;
  let snapshotEpoch = 0;
  let disposed = false;
  let pendingSnapshot:
    | {
        current: () => boolean;
        promise: Promise<{ rows: ClientCacheUsageRow[] }>;
      }
    | undefined;
  const unsubscribe = cache.subscribe((change) => {
    if (change.kind === "scope") epoch++;
    snapshotEpoch++;
  });
  const lease = () => {
    const scope = cache.getScope();
    const generation = epoch;
    return {
      scope,
      current: () =>
        Boolean(
          !disposed &&
          scope &&
          cache.getScope() === scope &&
          epoch === generation,
        ),
    };
  };
  return {
    dispose() {
      disposed = true;
      epoch++;
      unsubscribe();
    },
    snapshot(): Promise<{ rows: ClientCacheUsageRow[] }> {
      if (pendingSnapshot?.current()) return pendingSnapshot.promise;
      const owner = lease();
      const version = snapshotEpoch;
      const current = () => owner.current() && snapshotEpoch === version;
      if (!current()) return Promise.reject(new CacheReadError("obsolete"));
      const jobs = (
        Object.keys(CLIENT_CACHE_LIMITS.domains) as CacheDomain[]
      ).map((category) => async (): Promise<ClientCacheUsageRow> => ({
        category,
        maxBytes: CLIENT_CACHE_LIMITS.domains[category].maxBytes,
        usage: await cache.usage(owner.scope!, [category]).catch(() => null),
      }));
      for (const [category, images, limit] of [
        ["cover-images", covers, MEDIA_CACHE_LIMITS],
        ["page-images", pages, PAGE_IMAGE_CACHE_LIMITS],
      ] as const) {
        if (images)
          jobs.push(async () => ({
            category,
            maxBytes: limit.maxBytes,
            usage: await images.usage(owner.scope!).catch(() => null),
          }));
      }
      // The underlying owner permits at most eight pending disk operations.
      // Do not exhaust that bound merely by opening Settings, or multiply the
      // work when several refresh callers ask for the same current snapshot.
      const snapshot = {
        current,
        promise: Promise.resolve().then(async () => {
          const rows = new Array<ClientCacheUsageRow>(jobs.length);
          let next = 0;
          const worker = async () => {
            while (next < jobs.length) {
              if (!current()) throw new CacheReadError("obsolete");
              const index = next++;
              rows[index] = await jobs[index]();
            }
          };
          await Promise.all([worker(), worker()]);
          if (!current()) throw new CacheReadError("obsolete");
          return { rows };
        }),
      };
      pendingSnapshot = snapshot;
      void snapshot.promise
        .finally(() => {
          if (pendingSnapshot === snapshot) pendingSnapshot = undefined;
        })
        .catch(() => undefined);
      return snapshot.promise;
    },
    /** Capture BEFORE asking for confirmation; an A→B→A transition retires it.
     * JSON-domain invalidation also retires associated temporary image owners
     * according to runtime policy. UI confirmation must state that scope. */
    prepareClear(
      category: ClientCacheCategory | "all",
    ): () => Promise<boolean> {
      const owner = lease();
      let consumed = false;
      return async () => {
        if (consumed || !owner.current()) return false;
        consumed = true;
        try {
          let cleared: boolean;
          if (category === "cover-images")
            cleared = covers
              ? await covers.invalidateScope(owner.scope!)
              : false;
          else if (category === "page-images")
            cleared = pages ? await pages.invalidateScope(owner.scope!) : false;
          else {
            if (
              category !== "all" &&
              !Object.hasOwn(CLIENT_CACHE_LIMITS.domains, category)
            )
              return false;
            try {
              cleared = await cache.invalidateScope(
                owner.scope!,
                category === "all" ? undefined : [category],
              );
            } catch {
              if (category !== "all") return false;
              cleared = false;
            }
            if (category === "all") {
              for (const images of [covers, pages]) {
                if (!images) continue;
                if (!owner.current()) return false;
                try {
                  const imageCleared = await images.invalidateScope(
                    owner.scope!,
                  );
                  cleared = imageCleared && cleared;
                } catch {
                  cleared = false;
                }
              }
            }
          }
          return cleared && owner.current();
        } catch {
          return false;
        } finally {
          // Invalidation is announced before its durable deletion finishes.
          // The caller's post-clear refresh must not join a pre-clear usage read.
          snapshotEpoch++;
        }
      };
    },
  };
}

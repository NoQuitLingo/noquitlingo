import {
  type ClientReadCache,
  createClientCacheRuntime,
  deferMediaStorage,
  createSqliteCacheStorage,
  deferClientCacheStorage,
  bindClientCacheMutations,
  type ClientCacheStorage,
  type CacheInvalidation,
} from "@lumoralingo/shared/client-cache";
import { createMobileCacheDatabase } from "./mobileCacheDatabase";
import { bindLocalDataRuntime, registerPodcastPreparation, registerLibraryPreparation, registerReadingPreparation, localImageOwner, registerThumbnailPreparation, registerNavigationPreparation, bindLocalDataLifecycle, registerActivityCommands, registerStatisticsPreparation, registerPodcastActivity, registerReviewActivity } from "@lumoralingo/shared/local-data";
import { mobileReadingRequest, mobileChapterDelivery } from "./mobileChapterDelivery";
import { openMobileLocalData } from "./mobileLocalData";
import {
  subscribeContentProgressChanged,
  bindPageProgressSync,
  bindReadingBookmarkSync,
} from "@lumoralingo/shared";
import { authFetch, authService } from "@lumoralingo/api";
import { createMobileImageResource } from "./mobileImageResource";
import { mobilePageProgressStore } from "./mobilePageProgress";
import { mobileStorageAsync } from "./mmkvStorage";

let openedStorage: Promise<ClientCacheStorage> | undefined;
let retryStorageAfter = 0;
const storageListeners = new Set<(change: CacheInvalidation) => void>();

/** The native PDF host shares this connection, never opens another database. */
export function openMobileCacheStorage(): Promise<ClientCacheStorage> {
  if (openedStorage) return openedStorage;
  if (Date.now() < retryStorageAfter)
    return Promise.reject(new Error("Client cache unavailable"));
  openedStorage = createMobileCacheDatabase(
    "client-read",
    "client-read.sqlite",
    createSqliteCacheStorage,
    (event) => runtime?.diagnostics.persistence?.(event),
  )
    .then((storage) => ({
      ...storage,
      async invalidate(scope, domains, reason, mode) {
        await storage.invalidate(scope, domains, reason, mode);
        for (const listener of storageListeners) {
          try {
            listener({ scope, domains, reason, ...(mode ? { mode } : {}) });
          } catch {
            /* Other owners still receive invalidation. */
          }
        }
      },
    }))
    .catch((error: unknown) => {
      openedStorage = undefined;
      retryStorageAfter = Date.now() + 30_000;
      throw error;
    });
  return openedStorage;
}

export function subscribeMobileCacheStorage(
  listener: (change: CacheInvalidation) => void,
) {
  storageListeners.add(listener);
  return () => {
    storageListeners.delete(listener);
  };
}

let runtime: ReturnType<typeof createClientCacheRuntime> | undefined;

export function getMobileClientCache(): ClientReadCache {
  if (runtime) return runtime.cache;
  runtime = createClientCacheRuntime(
    deferClientCacheStorage(openMobileCacheStorage),
    deferMediaStorage(async () => {
      const { createMobileMediaStorage } = await import("./mobileMediaStorage");
      return createMobileMediaStorage();
    }),
    deferMediaStorage(async () => {
      const { createMobileMediaStorage } = await import("./mobileMediaStorage");
      return createMobileMediaStorage("pages");
    }),
  );
  // Native module loading, schema checks and media repair must not all start
  // inside the first screen's bounded restoration wait. Prepare the drivers
  // while auth/bootstrap runs, without delaying admission or requiring SQLite
  // support from an older development shell. Actual reads retain their retry.
  void openMobileCacheStorage().catch(() => undefined);
  void runtime.media.usage().catch(() => undefined);
  const cache = runtime.cache;
  const localData = bindLocalDataRuntime(cache, openMobileLocalData);
  bindLocalDataLifecycle(localData);
  registerActivityCommands(localData);
  registerReviewActivity(localData);
  registerPodcastActivity(localData);
  registerStatisticsPreparation(localData);
  registerPodcastPreparation(localData, authFetch);
  registerLibraryPreparation(localData, authFetch);
  const images = localImageOwner({
    cache: (kind) => kind === "pages" ? runtime!.pageImages! : runtime!.media,
    resource: (uri, kind, version) => createMobileImageResource(uri, authService.getBaseUrl(), kind, version),
  });
  registerThumbnailPreparation(localData, images);
  registerNavigationPreparation(localData, authFetch, mobileStorageAsync);
  registerReadingPreparation(localData, mobileReadingRequest, cache, mobileChapterDelivery, images);
  bindClientCacheMutations(cache);
  bindPageProgressSync(cache, mobilePageProgressStore, authFetch);
  bindReadingBookmarkSync(cache, mobileStorageAsync);
  subscribeContentProgressChanged(() => {
    void cache.refresh(["user-state-preview", "statistics"]);
  });
  return cache;
}

export function getMobileMediaCache() {
  getMobileClientCache();
  return runtime!.media;
}

export function getMobilePageImageCache() {
  getMobileClientCache();
  return runtime!.pageImages!;
}

export function getMobileClientCacheDiagnostics() {
  getMobileClientCache();
  return runtime!.diagnostics;
}

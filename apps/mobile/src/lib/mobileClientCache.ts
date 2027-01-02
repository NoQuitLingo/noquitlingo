import { randomUUID } from "expo-crypto";
import {
  type ClientReadCache,
  createClientCacheRuntime,
  deferMediaStorage,
  createSqliteCacheStorage,
  deferClientCacheStorage,
  bindClientCacheMutations,
  type ClientCacheStorage,
  type CacheInvalidation,
} from "@noquitlingo/shared/client-cache";
import { bindClientPolicyAdmission } from "@noquitlingo/shared/client-policy";
import { createMobileCacheDatabase } from "./mobileCacheDatabase";
import { buildMobileContentAssetUrl } from "../features/visual-reading/comicAssetUrl";
import { bindActiveWordbookSnapshot } from "./activeWordbookSnapshot";
import {
  bindLocalDataRuntime,
  registerPodcastPreparation,
  registerLibraryPreparation,
  registerReadingPreparation,
  localImageOwner,
  registerThumbnailPreparation,
  registerNavigationPreparation,
  bindLocalDataLifecycle,
  registerActivityCommands,
  registerStatisticsPreparation,
  registerPodcastActivity,
  registerReviewActivity,
  registerPodcastLists,
  registerNotes,
  registerVocabulary,
  registerLearning,
  registerVisualPreparation,
  registerAudioContent,
} from "@noquitlingo/shared/local-data";
import { mobileStreamingRequest } from "./mobileStreamingRequest";
import {
  mobileReadingRequest,
  mobileChapterDelivery,
} from "./mobileChapterDelivery";
import { openMobileLocalData } from "./mobileLocalData";
import { createMobilePodcastClipAudioStorage } from "./mobilePodcastClipAudio";
import {
  productFeatureRegistry,
  registerPodcastClips,
  registerPdfAnnotations,
} from "@noquitlingo/shared/local-data";
import {
  bindPageProgressSync,
  bindReadingBookmarkSync,
} from "@noquitlingo/shared";
import { authFetch, authService } from "@noquitlingo/api";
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
  const owner = createClientCacheRuntime(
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
  void owner.media.usage().catch(() => undefined);
  const cache = owner.cache;
  bindClientPolicyAdmission(cache);
  authService.setAccountDeletionHandler(async (scope, result, storage) => {
    const { eraseMobileAccount } = await import("./accountDeletion");
    await eraseMobileAccount(scope, result, storage);
  }, randomUUID);
  const localData = bindLocalDataRuntime(cache, openMobileLocalData);
  // Never publish a cache that screens cannot resolve to a local data owner.
  runtime = owner;
  localData.useFeatureRegistry(productFeatureRegistry, "mobile");
  bindLocalDataLifecycle(localData);
  registerActivityCommands(localData);
  registerReviewActivity(localData);
  registerPodcastActivity(localData);
  registerPodcastLists(localData);
  registerNotes(localData);
  registerPdfAnnotations(localData);
  registerVocabulary(localData);
  registerAudioContent(localData, cache, mobileStreamingRequest);
  registerPodcastClips(
    localData,
    createMobilePodcastClipAudioStorage(),
    authFetch,
  );
  bindActiveWordbookSnapshot(localData);
  registerStatisticsPreparation(localData);
  registerPodcastPreparation(localData, mobileStreamingRequest);
  registerLibraryPreparation(localData, authFetch);
  const images = localImageOwner({
    cache: (kind) => (kind === "pages" ? owner.pageImages! : owner.media),
    resource: (uri, kind, version) =>
      createMobileImageResource(uri, authService.getBaseUrl(), kind, version),
  });
  registerLearning(localData, {
    cache,
    request: mobileReadingRequest,
    delivery: mobileChapterDelivery,
    images,
  });
  registerThumbnailPreparation(localData, images);
  registerVisualPreparation(
    localData,
    authFetch,
    cache,
    images,
    (sourceId, path, revision, hints) =>
      buildMobileContentAssetUrl(sourceId, path, {
        documentRevision: revision,
        imageDeliveryUrls: hints,
      }),
  );
  registerNavigationPreparation(localData, authFetch, mobileStorageAsync);
  registerReadingPreparation(
    localData,
    mobileReadingRequest,
    cache,
    mobileChapterDelivery,
    images,
  );
  localData.assertFeatureComposition();
  bindClientCacheMutations(cache, { localRecords: true });
  bindPageProgressSync(cache, mobilePageProgressStore, authFetch);
  bindReadingBookmarkSync(cache, mobileStorageAsync);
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

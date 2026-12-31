import { comicOcrProvider } from "../utils/deviceComicOcr";
import {
  type ClientReadCache,
  createClientCacheRuntime,
  deferMediaStorage,
  deferClientCacheStorage,
  bindClientCacheMutations,
} from "@noquitlingo/shared/client-cache";
import { createClientReadQueryClient } from "@noquitlingo/shared/client-cache/react-query";
import { bindClientPolicyAdmission } from "@noquitlingo/shared/client-policy";
import {
  getDesktopClientCache,
  getDesktopMediaCache,
  isDesktopRuntime,
} from "../utils/desktopBridge";
import { includeDeviceLocalAudiobooks } from "../utils/desktopCapabilities";
import { createIndexedDbClientCache } from "./indexedDbClientCache";
import { buildContentAssetUrl, buildContentImageUrl } from "../utils/mediaUrl";
import { createWebPodcastClipAudioStorage } from "./webPodcastClipAudio";
import {
  productFeatureRegistry,
  registerPodcastClips,
  registerPdfAnnotations,
} from "@noquitlingo/shared/local-data";
import {
  bindLocalDataRuntime,
  LocalDataError,
  type LocalDataStorage,
  createIndexedDbLocalDataStorage,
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
import { createWebChapterDelivery } from "./webChapterDelivery";
import { createWebImageResource } from "./webImageResource";
import { resolveBackendOrigin } from "../utils/backendEndpoint";
import { bindReadingBookmarkSync } from "@noquitlingo/shared/reading-progress";
import { getWebReadingProgressStorage } from "../utils/webReadingProgressStorage";
import { createDesktopClientCacheStorage } from "./desktopClientCacheStorage";
import { bindPageProgressSync } from "@noquitlingo/shared/page-progress";
import { authFetch } from "../api/auth";
import { authService } from "@noquitlingo/api";
import { getWebPageProgressStore } from "./webPageProgress";
import { createWebMediaStorage } from "./webMediaStorage";
import { getNativePdfSession } from "./nativePdfSession";
import * as nativePdfCache from "./nativePdfClientCache";

let runtime: ReturnType<typeof createClientCacheRuntime> | undefined;
let liveQueries: ReturnType<typeof createClientReadQueryClient> | undefined;

export function getWebClientCache(): ClientReadCache {
  if (getNativePdfSession()) return nativePdfCache.getWebClientCache();
  if (runtime) return runtime.cache;
  runtime = createClientCacheRuntime(
    deferClientCacheStorage(async () => {
      const bridge = getDesktopClientCache();
      if (!bridge) {
        if (isDesktopRuntime()) throw new Error("Client cache unavailable");
        return createIndexedDbClientCache();
      }
      return createDesktopClientCacheStorage(bridge);
    }),
    deferMediaStorage(async () => {
      const bridge = getDesktopMediaCache();
      if (!bridge) {
        if (isDesktopRuntime()) throw new Error("Media cache unavailable");
        return createWebMediaStorage();
      }
      return {
        async read(scope, key) {
          const result = await bridge.read(scope, key);
          return {
            ...result,
            file: result.file ? { ...result.file, release() {} } : null,
          };
        },
        commit: (entry, bytes, generation) =>
          bridge.commit(entry, bytes, generation),
        revalidate: (entry, generation) => bridge.revalidate(entry, generation),
        invalidate: (scope, key, reason) =>
          bridge.invalidate(scope, key, reason),
        subscribe: (listener) => bridge.subscribe(listener),
        usage: (scope) => bridge.usage(scope),
        repair: () => bridge.repair(),
      };
    }),
  );
  const activeRuntime = runtime;
  const cache = runtime.cache;
  const unbindClientPolicy = bindClientPolicyAdmission(cache);
  // Follow verified/retained admission, not the account picker. A login may
  // resolve to a different scope; withdrawal must abort native work immediately.
  const transcriber =
    typeof window !== "undefined" &&
    window.noQuitLingoDesktop?.podcastTranscription;
  const comicOcr =
    typeof window !== "undefined" && window.noQuitLingoDesktop?.comicOcr;
  if (transcriber || comicOcr) {
    cache.subscribe(({ kind, scope }) => {
      if (kind !== "scope") return;
      if (transcriber) void transcriber.setOwner(scope).catch(() => {});
      if (comicOcr) void comicOcr.setOwner(scope).catch(() => {});
    });
  }
  authService.setAccountDeletionHandler(async (scope, result, storage) => {
    const { eraseWebAccount } = await import("./accountDeletion");
    await eraseWebAccount(scope, result, storage);
  });
  const localData = bindLocalDataRuntime(cache, async () => {
    if (isDesktopRuntime()) {
      const bridge = window.noQuitLingoDesktop?.localData;
      if (!bridge) throw new Error("Local data unavailable");
      return {
        ...bridge,
        async apply(...args) {
          const result = await bridge.apply(...args);
          // Only the feature owner can reacquire a superseded snapshot.
          if (result.status === "conflict")
            throw new LocalDataError("conflict");
          return result;
        },
      } satisfies LocalDataStorage;
    }
    return createIndexedDbLocalDataStorage();
  });
  localData.useFeatureRegistry(
    productFeatureRegistry,
    isDesktopRuntime() ? "desktop" : "browser",
  );
  const unbindLifecycle = bindLocalDataLifecycle(localData);
  const unbindActivity = registerActivityCommands(localData);
  registerReviewActivity(localData);
  const unbindPodcastActivity = registerPodcastActivity(localData);
  const unbindPodcastLists = registerPodcastLists(localData);
  const unregisterNotes = registerNotes(localData);
  const unregisterAnnotations = registerPdfAnnotations(localData);
  const unregisterVocabulary = registerVocabulary(localData);
  const unregisterAudio = registerAudioContent(localData, cache, authFetch);
  const unregisterClips = registerPodcastClips(
    localData,
    createWebPodcastClipAudioStorage(),
    authFetch,
  );
  const unregisterStatistics = registerStatisticsPreparation(localData);
  const unregisterPodcast = registerPodcastPreparation(localData, authFetch);
  const unregisterLibrary = registerLibraryPreparation(localData, authFetch);
  const images = localImageOwner({
    cache: () => activeRuntime.media,
    resource: (uri, _kind, version) =>
      createWebImageResource(uri, resolveBackendOrigin(), version),
  });
  const unregisterLearning = registerLearning(localData, {
    cache,
    request: authFetch,
    delivery: createWebChapterDelivery(() => !!localData.getAdmission()),
    images,
  });
  const unregisterThumbnails = registerThumbnailPreparation(localData, images);
  const unregisterVisual = registerVisualPreparation(
    localData,
    authFetch,
    cache,
    images,
    (sourceId, path, revision, hints) =>
      sourceId.startsWith("comic:")
        ? buildContentImageUrl(sourceId, path, {
            kind: "comic",
            documentRevision: revision,
            imageDeliveryUrls: hints,
          })
        : buildContentAssetUrl(sourceId, path, { documentRevision: revision }),
    () => comicOcrProvider(cache.getAdmission().scope) === "server",
  );
  const unregisterNavigation = registerNavigationPreparation(
    localData,
    authFetch,
    getWebReadingProgressStorage(),
    includeDeviceLocalAudiobooks(),
  );
  const unregisterReading = registerReadingPreparation(
    localData,
    authFetch,
    cache,
    createWebChapterDelivery(() => !!localData.getAdmission()),
    images,
    false,
  );
  localData.assertFeatureComposition();
  const unbindBookmarks = bindReadingBookmarkSync(
    cache,
    getWebReadingProgressStorage(),
  );
  const unsubscribeMutations = bindClientCacheMutations(cache, {
    localRecords: true,
  });
  const unsubscribePageProgress = bindPageProgressSync(
    cache,
    getWebPageProgressStore(),
    (path, init) => authFetch(path, init),
  );
  // Durable activity/catalog observers and the existing bookmark owner publish
  // progress changes; do not also run the superseded screen-cache invalidation.
  import.meta.hot?.dispose(() => {
    unbindClientPolicy();
    unsubscribeMutations();
    unsubscribePageProgress();
    liveQueries?.dispose();
    unregisterPodcast();
    unregisterLibrary();
    unregisterReading();
    unregisterThumbnails();
    unregisterNavigation();
    unbindBookmarks();
    unbindLifecycle();
    unbindActivity();
    unbindPodcastActivity();
    unregisterStatistics();
    unbindPodcastLists();
    unregisterNotes();
    unregisterAnnotations();
    unregisterVocabulary();
    unregisterLearning();
    unregisterVisual();
    unregisterAudio();
    unregisterClips();
    localData.dispose();
    activeRuntime.dispose();
  });
  return cache;
}

/** Query's focus/reconnect lifecycle is mounted only when a query-backed Web
 * consumer needs it; the existing plain view models and image owner are unchanged. */
export function getWebClientReadQueryClient() {
  if (getNativePdfSession())
    return nativePdfCache.getWebClientReadQueryClient();
  liveQueries ??= createClientReadQueryClient(getWebClientCache());
  return liveQueries.client;
}

export function getWebMediaCache() {
  getWebClientCache();
  if (!runtime) throw new Error("Native PDF media is owned by the host");
  return runtime!.media;
}

export function getWebClientCacheDiagnostics() {
  getWebClientCache();
  if (!runtime) throw new Error("Native PDF diagnostics are owned by the host");
  return runtime.diagnostics;
}

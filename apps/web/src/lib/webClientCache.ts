import {
  ClientReadCache,
  createClientCacheRuntime,
  createClientReadQueryClient,
  deferMediaStorage,
  deferClientCacheStorage,
  bindClientCacheMutations,
} from "@lumoralingo/shared/client-cache";
import {
  getDesktopClientCache,
  getDesktopMediaCache,
  isDesktopRuntime,
} from "../utils/desktopBridge";
import { createIndexedDbClientCache } from "./indexedDbClientCache";
import { bindLocalDataRuntime, createIndexedDbLocalDataStorage } from "@lumoralingo/shared/local-data";
import { createDesktopClientCacheStorage } from "./desktopClientCacheStorage";
import {
  subscribeContentProgressChanged,
  bindPageProgressSync,
} from "@lumoralingo/shared/page-progress";
import { authFetch } from "../api/auth";
import { getWebPageProgressStore } from "./webPageProgress";
import { createWebMediaStorage } from "./webMediaStorage";
import { getNativePdfSession } from "./nativePdfSession";
import { createNativePdfCacheStorage } from "./nativePdfCacheStorage";

let runtime: ReturnType<typeof createClientCacheRuntime> | undefined;
let liveQueries: ReturnType<typeof createClientReadQueryClient> | undefined;
let nativeCache: ClientReadCache | undefined;

export function getWebClientCache(): ClientReadCache {
  const nativeSession = getNativePdfSession();
  if (nativeSession) {
    if (!nativeCache) {
      const storage = createNativePdfCacheStorage(nativeSession);
      const cache = new ClientReadCache(storage);
      nativeCache = cache;
      import.meta.hot?.dispose(() => {
        cache.dispose();
        storage.dispose();
        liveQueries?.dispose();
      });
    }
    return nativeCache;
  }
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
  const localData = bindLocalDataRuntime(cache, async () => {
    if (isDesktopRuntime()) {
      const bridge = window.lumoraDesktop?.localData;
      if (!bridge) throw new Error("Local data unavailable");
      return bridge;
    }
    return createIndexedDbLocalDataStorage();
  });
  const unsubscribeMutations = bindClientCacheMutations(cache);
  const unsubscribePageProgress = bindPageProgressSync(
    cache,
    getWebPageProgressStore(),
    (path, init) => authFetch(path, init),
  );
  // Mutations may happen while Home/Statistics are unmounted. Invalidate their
  // read models at the runtime owner, not only from a page's event listener.
  const unsubscribe = subscribeContentProgressChanged(() => {
    void cache.refresh(["user-state-preview", "statistics"]);
  });
  import.meta.hot?.dispose(() => {
    unsubscribe();
    unsubscribeMutations();
    unsubscribePageProgress();
    liveQueries?.dispose();
    localData.dispose();
    activeRuntime.dispose();
  });
  return cache;
}

/** Query's focus/reconnect lifecycle is mounted only when a query-backed Web
 * consumer needs it; the existing plain view models and image owner are unchanged. */
export function getWebClientReadQueryClient() {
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

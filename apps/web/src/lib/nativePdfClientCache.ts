import { ClientReadCache } from "@lumoralingo/shared/client-cache";
import { createClientReadQueryClient } from "@lumoralingo/shared/client-cache/react-query";
import { getNativePdfSession } from "./nativePdfSession";
import { createNativePdfCacheStorage } from "./nativePdfCacheStorage";

// Both the hosted compatibility route and the standalone bundle use this
// adapter. A WebView has one immutable native lifetime, never a browser cache.
let storage: ReturnType<typeof createNativePdfCacheStorage> | undefined;
let cache: ClientReadCache | undefined;
let liveQueries: ReturnType<typeof createClientReadQueryClient> | undefined;

export function getWebClientCache(): ClientReadCache {
  const session = getNativePdfSession();
  if (!session) throw new Error("Missing native PDF session");
  if (!cache) {
    storage = createNativePdfCacheStorage(session);
    cache = new ClientReadCache(storage);
    import.meta.hot?.dispose(() => {
      cache?.dispose();
      storage?.dispose();
      liveQueries?.dispose();
    });
  }
  return cache;
}

export async function readNativePdfPage(
  revision: string,
  pageIndex: number,
  signal: AbortSignal,
) {
  return storage?.readPage(revision, pageIndex, signal) ?? null;
}

export function primeNativePdfManifest(key: string) {
  const session = getNativePdfSession();
  if (session && cache?.getScope() === session.scope) storage?.prime(key);
}

export function getWebClientReadQueryClient() {
  liveQueries ??= createClientReadQueryClient(getWebClientCache());
  return liveQueries.client;
}

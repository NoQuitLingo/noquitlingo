import { ClientReadCache } from "./clientReadCache";
import { MediaReadCache } from "./media/mediaReadCache";
import { PAGE_IMAGE_CACHE_LIMITS, type MediaStorage } from "./media/types";
import type {
  CacheDenialReason,
  CacheDomain,
  ClientCacheStorage,
} from "./types";
import { createClientCacheDiagnostics } from "./diagnostics";

const IMAGE_DOMAINS = new Set<CacheDomain>([
  "navigation",
  "podcast-catalog",
  "reading-core",
  "visual-content",
  "player-core",
]);
const affectsImages = (
  domains?: readonly CacheDomain[],
  reason?: CacheDenialReason,
) =>
  // A missing chapter/JSON projection says nothing about other image resources.
  // Media endpoint denials remain key-scoped; account-wide denials still clear.
  !(reason === "not-found" && domains?.length) &&
  (!domains || domains.some((domain) => IMAGE_DOMAINS.has(domain)));

/** Runtime ownership seam: account eligibility and cleanup cannot diverge between
 * JSON and images, even if no image component is mounted when an account leaves. */
export function createClientCacheRuntime(
  storage: ClientCacheStorage,
  mediaStorage: MediaStorage,
  pageImageStorage?: MediaStorage,
) {
  const media = new MediaReadCache(mediaStorage);
  const pageImages = pageImageStorage
    ? new MediaReadCache(pageImageStorage, Date.now, PAGE_IMAGE_CACHE_LIMITS)
    : undefined;
  const imageOwners = [media, ...(pageImages ? [pageImages] : [])];
  const diagnostics = createClientCacheDiagnostics();
  const cache = new ClientReadCache(
    {
      ...storage,
      async invalidate(scope, domains, reason, mode) {
        const maintenance =
          !reason && (mode === "repair" || (mode === "refresh" && domains));
        if (!maintenance && affectsImages(domains, reason)) {
          const cleared = await Promise.all(
            imageOwners.map((owner) => owner.invalidateScope(scope, reason)),
          );
          if (cleared.some((success) => !success))
            throw new Error("Media cache cleanup unavailable");
        }
        // Peer notification occurs after both stores' deletion is durable. Peers
        // only fence their live reads; they must not recursively delete again.
        if (maintenance) await storage.invalidate(scope, domains, reason, mode);
        else await storage.invalidate(scope, domains, reason);
      },
    },
    { diagnostics },
  );
  const unsubscribe = cache.subscribe((change) => {
    if (change.kind === "scope")
      imageOwners.forEach((owner) => owner.setScope(change.scope));
    else if (
      change.scope &&
      (change.mode !== "refresh" || change.reason || !change.domains) &&
      affectsImages(change.domains, change.reason)
    )
      imageOwners.forEach((owner) =>
        owner.acceptInvalidation(change.scope!, change.reason),
      );
  });
  return {
    cache,
    media,
    pageImages,
    diagnostics,
    dispose() {
      unsubscribe();
      cache.dispose();
      imageOwners.forEach((owner) => owner.dispose());
    },
  };
}

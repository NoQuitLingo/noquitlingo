import { ClientReadCache } from "./clientReadCache";
import { MediaReadCache } from "./media/mediaReadCache";
import type { MediaStorage } from "./media/types";
import type { CacheDomain, ClientCacheStorage } from "./types";

const IMAGE_DOMAINS = new Set<CacheDomain>([
  "navigation",
  "podcast-catalog",
  "reading-core",
  "visual-content",
  "player-core",
]);
const affectsImages = (domains?: readonly CacheDomain[]) =>
  !domains || domains.some((domain) => IMAGE_DOMAINS.has(domain));

/** Runtime ownership seam: account eligibility and cleanup cannot diverge between
 * JSON and images, even if no image component is mounted when an account leaves. */
export function createClientCacheRuntime(
  storage: ClientCacheStorage,
  mediaStorage: MediaStorage,
) {
  const media = new MediaReadCache(mediaStorage);
  const cache = new ClientReadCache({
    ...storage,
    async invalidate(scope, domains, reason) {
      if (
        affectsImages(domains) &&
        !(await media.invalidateScope(scope, reason))
      )
        throw new Error("Media cache cleanup unavailable");
      // Peer notification occurs after both stores' deletion is durable. Peers
      // only fence their live reads; they must not recursively delete again.
      await storage.invalidate(scope, domains, reason);
    },
  });
  const unsubscribe = cache.subscribe((change) => {
    if (change.kind === "scope") media.setScope(change.scope);
    else if (change.scope && affectsImages(change.domains))
      media.acceptInvalidation(change.scope, change.reason);
  });
  return {
    cache,
    media,
    dispose() {
      unsubscribe();
      cache.dispose();
      media.dispose();
    },
  };
}

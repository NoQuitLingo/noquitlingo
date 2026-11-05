import { authService } from "@lumoralingo/api";
import { createMediaDescriptor } from "@lumoralingo/shared/client-cache";
import { getMobileMediaCache } from "./mobileClientCache";
import { createMobileImageResource } from "./mobileImageResource";

/** Best-effort disk restoration into the existing finite warm tier. Unlike a
 * mounted image, an idle preview must not hold a view lease after tier eviction. */
export async function restoreMobileCoverLease(
  uri: string,
  signal: AbortSignal,
) {
  const cache = getMobileMediaCache();
  const admission = cache.getAdmission();
  const backend = authService.getBaseUrl();
  const descriptor = createMediaDescriptor(uri, backend);
  const current = () => !signal.aborted && cache.getAdmission() === admission;
  if (
    !admission.scope ||
    !descriptor ||
    !current() ||
    cache.warm.peek(descriptor)
  ) {
    return;
  }
  try {
    const resource = await createMobileImageResource(uri, backend);
    if (!resource || !current()) return;
    let result = await cache.read(resource, { signal, cacheOnly: true });
    try {
      if (current())
        result = cache.warm.remember(descriptor, resource.key, result);
    } finally {
      // remember transfers the incoming lease and returns a separate consumer
      // lease. Release that consumer immediately; only the bounded tier remains.
      result.file?.release();
    }
  } catch {
    // No network fallback or user-facing error for optional idle restoration.
  }
}

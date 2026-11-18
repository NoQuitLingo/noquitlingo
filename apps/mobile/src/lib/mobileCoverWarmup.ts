import { authService } from "@lumoralingo/api";
import { createMediaDescriptor } from "@lumoralingo/shared/client-cache";
import { getMobileMediaCache } from "./mobileClientCache";
import { createMobileImageResource } from "./mobileImageResource";

/** Best-effort disk restoration into the existing finite warm tier. Unlike a
 * mounted image, an idle preview must not hold a view lease after tier eviction.
 * Returns its expiry so a focused caller can restore it again after eviction. */
export async function restoreMobileCoverLease(
  uri: string,
  admissionSignal: AbortSignal,
): Promise<number | void> {
  const cache = getMobileMediaCache();
  const admission = cache.getAdmission();
  const backend = authService.getBaseUrl();
  const descriptor = createMediaDescriptor(uri, backend);
  if (!admission.scope || !descriptor || admissionSignal.aborted) {
    return;
  }
  const existing = cache.warm.peek(descriptor);
  if (existing) return existing.expiresAt;
  // The caller owns admission of the next item, not cancellation of a restoration
  // a foreground cover may now need. The scoped tier owns its finite lifetime.
  await cache.warm.prepare(descriptor, async (signal) => {
    const current = () => !signal.aborted && cache.getAdmission() === admission;
    if (!current()) return;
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
  });
  if (!admissionSignal.aborted && cache.getAdmission() === admission)
    return cache.warm.peek(descriptor)?.expiresAt;
}

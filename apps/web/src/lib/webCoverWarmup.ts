import { createMediaDescriptor } from "@lumoralingo/shared/client-cache";
import { resolveBackendOrigin } from "../utils/backendEndpoint";
import { getWebMediaCache } from "./webClientCache";
import { createWebImageResource } from "./webImageResource";

/** Restore only already-admitted disk files into the finite cover tier. */
export async function restoreWebCoverLease(uri: string): Promise<void> {
  const cache = getWebMediaCache();
  const admission = cache.getAdmission();
  const backend = resolveBackendOrigin();
  const descriptor = createMediaDescriptor(uri, backend);
  if (!admission.scope || !descriptor || cache.warm.peek(descriptor)) return;
  await cache.warm.prepare(descriptor, async (signal) => {
    const current = () => !signal.aborted && cache.getAdmission() === admission;
    if (!current()) return;
    const resource = await createWebImageResource(uri, backend);
    if (!resource || !current()) return;
    let result = await cache.read(resource, { signal, cacheOnly: true });
    try {
      if (current())
        result = cache.warm.remember(descriptor, resource.key, result);
    } finally {
      // The bounded tier owns its lease; warmup doesn't hold a view lease.
      result.file?.release();
    }
  });
}

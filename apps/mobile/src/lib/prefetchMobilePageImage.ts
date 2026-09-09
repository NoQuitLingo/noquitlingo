import { authService } from "@lumoralingo/api";
import { getMobilePageImageCache } from "./mobileClientCache";
import { createMobileImageResource } from "./mobileImageResource";

/** Adjacent pages share the visible reader's queue/storage; no Expo disk prefetch.
 * A prefetch owns no decoded-image readiness and always releases its file lease. */
export async function prefetchMobilePageImage(
  uri: string,
  signal: AbortSignal,
): Promise<boolean> {
  const cache = getMobilePageImageCache();
  const scope = cache.getScope();
  if (!scope || signal.aborted) return false;
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener("abort", stop, { once: true });
  const unsubscribe = cache.subscribe((change) => {
    if (change.kind === "scope") stop();
  });
  try {
    const resource = await createMobileImageResource(
      uri,
      authService.getBaseUrl(),
      "pages",
    );
    if (!resource || controller.signal.aborted || cache.getScope() !== scope)
      return false;
    const result = await cache.read(resource, { signal: controller.signal });
    try {
      return !controller.signal.aborted && !!result.file;
    } finally {
      result.file?.release();
    }
  } catch {
    return false;
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", stop);
    controller.abort();
  }
}

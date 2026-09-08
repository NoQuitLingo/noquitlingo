import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  readingReviewPreviewResource,
  podcastReviewPreviewResource,
} from "../clientCache/resources/reviewPreview";

export type ReviewPreviewLaunch =
  | { kind: "empty" }
  | { kind: "reading"; itemId: number | string; unitSourceId: string }
  | { kind: "podcast"; queue: "due" | "new" };

/** A saved preview never selects a review session. Read the current business
 * queue on this explicit action; no cached fallback is allowed. Session creation
 * and all scheduling still belong to the destination's existing business owner. */
export async function resolveReviewPreviewLaunch({
  cache,
  request,
  mode,
  locale,
  signal,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  mode: "reading" | "podcast";
  locale: string;
  signal?: AbortSignal;
}): Promise<ReviewPreviewLaunch> {
  const scope = cache.getScope();
  if (!scope) throw new CacheReadError("obsolete");
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort, { once: true });
  const off = cache.subscribe((change) => {
    if (
      change.kind === "scope" ||
      (change.scope === scope && change.kind === "denied")
    )
      abort();
  });
  try {
    if (controller.signal.aborted) throw new CacheReadError("obsolete");
    if (mode === "reading") {
      const result = await readingReviewPreviewResource(request, locale).fetch({
        signal: controller.signal,
        validators: {},
      });
      if (controller.signal.aborted || cache.getScope() !== scope)
        throw new CacheReadError("obsolete");
      if (result.status !== "modified")
        throw new CacheReadError("invalid-response");
      const item = result.data.items[0];
      return result.data.dueCount > 0 && item
        ? {
            kind: "reading",
            itemId: item.id,
            unitSourceId: item.unit_source_id,
          }
        : { kind: "empty" };
    }
    const result = await podcastReviewPreviewResource(request, locale).fetch({
      signal: controller.signal,
      validators: {},
    });
    if (controller.signal.aborted || cache.getScope() !== scope)
      throw new CacheReadError("obsolete");
    if (result.status !== "modified")
      throw new CacheReadError("invalid-response");
    return result.data.dueCount > 0
      ? { kind: "podcast", queue: "due" }
      : result.data.newCount > 0
        ? { kind: "podcast", queue: "new" }
        : { kind: "empty" };
  } catch (error) {
    if (
      error instanceof CacheReadError &&
      (error.code === "unauthorized" ||
        error.code === "forbidden" ||
        error.code === "not-found")
    )
      await cache.invalidateScope(scope, ["review-preview"], error.code);
    throw error;
  } finally {
    off();
    signal?.removeEventListener("abort", abort);
  }
}

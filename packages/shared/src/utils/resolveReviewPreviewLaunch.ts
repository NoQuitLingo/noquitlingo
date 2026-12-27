import {
  getLocalLearningAccess,
  getLocalPodcastClipAccess,
  type ReadingReviewQueueResponse,
} from "@noquitlingo/api";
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

/** A display preview never selects a review session. Use the normalized local
 * business owner when bound, otherwise fetch the real online queue. Session
 * validation/creation and scheduling remain with the destination's owner. */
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
  // Capture the admission object (including its epoch), not just the scope:
  // returning to account A after A-B-A does not revive this launch.
  const admission = cache.getAdmission();
  const scope = admission.scope;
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
  const assertCurrent = () => {
    if (controller.signal.aborted || cache.getAdmission() !== admission)
      throw new CacheReadError("obsolete");
  };
  try {
    assertCurrent();
    if (mode === "reading") {
      const local = getLocalLearningAccess();
      if (local) {
        const queue = await local.read<ReadingReviewQueueResponse>(
          { type: "reading.queue", limit: 20 },
          controller.signal,
        );
        assertCurrent();
        const item = queue.items[0];
        return queue.due_count > 0 && item
          ? {
              kind: "reading",
              itemId: item.id,
              unitSourceId: item.unit_source_id,
            }
          : { kind: "empty" };
      }
      const result = await readingReviewPreviewResource(request, locale).fetch({
        signal: controller.signal,
        validators: {},
      });
      assertCurrent();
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
    const local = getLocalPodcastClipAccess();
    if (local) {
      const inventory = await local.inventory();
      assertCurrent();
      return inventory.due_count > 0
        ? { kind: "podcast", queue: "due" }
        : inventory.new_count > 0
          ? { kind: "podcast", queue: "new" }
          : { kind: "empty" };
    }
    const result = await podcastReviewPreviewResource(request, locale).fetch({
      signal: controller.signal,
      validators: {},
    });
    assertCurrent();
    if (result.status !== "modified")
      throw new CacheReadError("invalid-response");
    return result.data.dueCount > 0
      ? { kind: "podcast", queue: "due" }
      : result.data.newCount > 0
        ? { kind: "podcast", queue: "new" }
        : { kind: "empty" };
  } catch (error) {
    assertCurrent();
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

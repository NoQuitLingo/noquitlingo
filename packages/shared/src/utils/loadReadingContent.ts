import {
  getLocalLearningAccess,
  runWithRequestDeadline,
} from "@lumoralingo/api";
import {
  prepareLearningContent,
  prepareReadingReviewContent,
  learningContentRevision,
} from "../localData/features/learning";
import { materialLanguage } from "@lumoralingo/language-core";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import type { ReadingNavigationIntent } from "../clientCache/readingNavigationIntent";
import type { ChapterDeliveryTransport } from "../clientCache/chapterDelivery";
import {
  readingCoreResource,
  type ReadingCore,
} from "../clientCache/resources/readingCore";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import type { CacheReadResult } from "../clientCache/types";
import type { ReadPendingReadingProgress } from "../hooks/useReadingContentReadModel";
import type { PrepareReadingProgress } from "./readingProgressPreparation";
import {
  withReadingBookmarkAnchor,
  type ReadingBookmarkController,
} from "./readingBookmarkController";
import { rememberActiveReading } from "../localData/features/reading";
import { isSentenceStudyCapableBundle } from "./sentenceStudyCapabilities";
import {
  combineReadingCoreState,
  readReadingState,
  readingStateMatchesCore,
} from "./readingState";

const denied = (error: unknown) =>
  error instanceof CacheReadError &&
  (error.code === "unauthorized" ||
    error.code === "forbidden" ||
    error.code === "not-found")
    ? error.code
    : null;

/** Imperative adapter for existing Web workspaces. Uses the same content/state
 * contracts as the Query read model, but never starts a tracker or review session.
 * The early callback is read-only; only the returned matched article is ready. */
export async function loadReadingContent({
  cache,
  request,
  sourceId,
  locale,
  signal,
  readPendingProgress,
  prepareProgress,
  createBookmark,
  reviewItemId,
  onCore,
  force = false,
  includeSentences = false,
  navigationIntent,
  delivery,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  sourceId: string;
  locale: string;
  signal: AbortSignal;
  readPendingProgress?: ReadPendingReadingProgress;
  prepareProgress?: PrepareReadingProgress;
  createBookmark?: (core: ReadingCore) => Promise<ReadingBookmarkController>;
  reviewItemId?: string | number;
  onCore?: (result: CacheReadResult<ReadingCore>) => void;
  force?: boolean;
  includeSentences?: boolean;
  navigationIntent?: ReadingNavigationIntent;
  delivery?: ChapterDeliveryTransport;
}) {
  const admission = cache.getAdmission();
  const { scope } = admission;
  if (!scope || signal.aborted) {
    navigationIntent?.retire();
    throw new CacheReadError("obsolete");
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel, { once: true });
  const unsubscribe = cache.subscribe((change) => {
    if (change.kind === "scope" || cache.getAdmission() !== admission) cancel();
  });
  const assertCurrent = () => {
    if (controller.signal.aborted || cache.getAdmission() !== admission)
      throw new CacheReadError("obsolete");
  };
  const publish = (result: CacheReadResult<ReadingCore>) => {
    assertCurrent();
    onCore?.(result);
  };
  let denial: ReturnType<typeof denied> = null;
  const checkFailure = (error: unknown): never => {
    if (cache.getAdmission() !== admission || signal.aborted)
      throw new CacheReadError("obsolete");
    const reason = denied(error);
    if (reason) {
      denial = reason;
      controller.abort();
      void cache.invalidateScope(scope, ["reading-core"], reason);
    }
    throw error;
  };
  try {
    const resource = readingCoreResource(request, {
      sourceId,
      locale,
      includeSentences,
      navigationIntent,
      delivery,
    });
    if (reviewItemId != null && getLocalLearningAccess()) {
      const result = await cache.read(resource, {
        signal: controller.signal,
        force,
        onCached: publish,
      });
      publish(result);
      await prepareReadingReviewContent(
        reviewItemId,
        result.data.id,
        String(
          result.data.metadata.artifact_key ??
            result.data.metadata.document_revision ??
            result.data.core_revision,
        ),
      );
      assertCurrent();
      return {
        article: result.data,
        core: result.data,
        updatedAt: result.updatedAt,
      };
    }
    if (createBookmark) {
      let result: CacheReadResult<ReadingCore>;
      try {
        result = await cache.read(resource, {
          cacheOnly: true,
          signal: controller.signal,
        });
      } catch (error) {
        assertCurrent();
        result = await cache.read(resource, {
          signal: controller.signal,
          force,
          onCached: publish,
        });
      }
      publish(result);
      const bookmark = await createBookmark(result.data);
      try {
        await bookmark.open();
        assertCurrent();
        const state = bookmark.getSnapshot();
        if (state.restriction) throw state.restriction;
        if (!state.ready || state.localFailure)
          throw new CacheReadError("unavailable");
        void rememberActiveReading(result.data, scope).catch(() => undefined);
        if (isSentenceStudyCapableBundle(result.data))
          void prepareLearningContent(
            result.data.id,
            learningContentRevision(result.data),
            undefined,
            materialLanguage(result.data.metadata),
          ).catch(() => undefined);
        // Only a stale disk restore (or explicit refresh of a disk hit) still
        // needs validation. Cold acquisition already validated this identity;
        // rereading it can race its fresh disk snapshot and fetch it twice.
        // Replacement commits cannot move this entry's frozen viewport.
        if (result.source === "disk" && (result.stale || force))
          void cache.read(resource, { signal, force }).catch(() => undefined);
        return {
          article: withReadingBookmarkAnchor(result.data, state.initialAnchor),
          core: result.data,
          updatedAt: result.updatedAt,
          bookmark,
        };
      } catch (error) {
        bookmark.dispose();
        throw error;
      }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      assertCurrent();
      // Settle both branches: a fast transient state failure must not cancel a
      // slower eligible disk preview. Denial cancels and retires it immediately.
      const results = await Promise.allSettled([
        (async () => {
          const result = await cache
            .read(resource, {
              force: force || attempt > 0,
              signal: controller.signal,
              onCached: publish,
            })
            .finally(() => navigationIntent?.retire());
          // A cache hit or joined flight must not leave intent for a repair.
          publish(result);
          const replayed = prepareProgress
            ? await prepareProgress(
                {
                  source_id: result.data.id,
                  source_type: result.data.source_type,
                },
                controller.signal,
              )
            : false;
          assertCurrent();
          const pending = readPendingProgress
            ? await runWithRequestDeadline(
                (pendingSignal) =>
                  readPendingProgress(
                    {
                      source_id: result.data.id,
                      source_type: result.data.source_type,
                    },
                    pendingSignal,
                  ),
                2_000,
                controller.signal,
              )
            : null;
          assertCurrent();
          return { result, pending, replayed };
        })().catch(checkFailure),
        readReadingState(request, { sourceId }, controller.signal).catch(
          checkFailure,
        ),
      ]);
      if (denial) throw new CacheReadError(denial);
      assertCurrent();
      const [content, live] = results;
      if (content.status === "rejected") throw content.reason;
      // The speculative live request may predate the conditional replay. Its
      // cursor cannot initialize a writer after the replay has been acknowledged.
      const state = content.value.replayed
        ? await readReadingState(
            request,
            { sourceId },
            controller.signal,
          ).catch(checkFailure)
        : live.status === "fulfilled"
          ? live.value
          : null;
      if (!state) {
        if (live.status === "rejected") throw live.reason;
        throw new CacheReadError("unavailable");
      }
      assertCurrent();
      if (!readingStateMatchesCore(content.value.result.data, state)) continue;
      return {
        article: combineReadingCoreState(
          content.value.result.data,
          state,
          content.value.pending,
        ),
        core: content.value.result.data,
        updatedAt: content.value.result.updatedAt,
        bookmark: undefined,
      };
    }
    throw new CacheReadError("unavailable");
  } catch (error) {
    if (denial) throw new CacheReadError(denial);
    if (signal.aborted || cache.getAdmission() !== admission)
      throw new CacheReadError("obsolete");
    throw error instanceof CacheReadError
      ? error
      : new CacheReadError("unavailable");
  } finally {
    navigationIntent?.retire();
    signal.removeEventListener("abort", cancel);
    unsubscribe();
  }
}

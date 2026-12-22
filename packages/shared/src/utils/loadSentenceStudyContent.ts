import {
  authService,
  getLocalLearningAccess,
  runWithRequestDeadline,
  type components,
} from "@noquitlingo/api";
import { getPlatformAdapter } from "../platform/adapter";
import { materialLanguage } from "../language/learningLanguage";
import {
  DEFAULT_LEARNING_LANGUAGE,
  isLearningLanguage,
  type LearningLanguage,
} from "@noquitlingo/language-core";
import {
  createReadingBookmarkController,
  readingBookmarkIdentity,
  type ReadingBookmarkController,
} from "./readingBookmarkController";
import { createReadingProgressBinding } from "./readingProgressBinding";
import { prepareLearningContent } from "../localData/features/learning";
import { CacheReadError, cacheReadErrorForStatus } from "../clientCache/errors";
import { loadReadingContent } from "./loadReadingContent";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import type { ReadingCore } from "../clientCache/resources/readingCore";
import type { CacheDenialReason } from "../clientCache/types";

export type SentenceStudyProgress =
  components["schemas"]["StudyProgressResponse"];

/** Prepared answers advance one past the highest saved sentence. A Reading
 * bookmark can point anywhere, including an unanswered final sentence. */
export function isPreparedSentenceStudyComplete(
  progress: SentenceStudyProgress,
  sourceId: string,
  totalSentences: number,
): boolean {
  return (
    totalSentences > 0 &&
    progress.source_id === sourceId &&
    progress.studied_count > 0 &&
    progress.current_index === totalSentences
  );
}

export async function readSentenceStudyProgress(
  request: NavigationRequest,
  sourceId: string,
  signal: AbortSignal,
  contentRevision?: string,
  forcePreparation = false,
  learningLanguage: LearningLanguage | null = DEFAULT_LEARNING_LANGUAGE,
): Promise<SentenceStudyProgress> {
  if (!isLearningLanguage(learningLanguage))
    throw new CacheReadError("unavailable");
  try {
    const local = getLocalLearningAccess();
    if (local) {
      if (contentRevision)
        await prepareLearningContent(sourceId, contentRevision, undefined, {
          force: forcePreparation,
          learningLanguage,
          signal,
        });
      return await local.read(
        { type: "study.progress", sourceId, learningLanguage },
        signal,
      );
    }
    return await runWithRequestDeadline(
      async (activeSignal) => {
        const init = {
          signal: activeSignal,
          cache: "no-store" as const,
          headers: {},
        };
        const response = await request(
          `/api/sentence-study/${encodeURIComponent(sourceId)}/progress?learning_language=${learningLanguage}`,
          init,
        );
        if (!response.ok) throw cacheReadErrorForStatus(response.status);
        const value: unknown = await response.json();
        if (activeSignal.aborted) throw new CacheReadError("obsolete");
        if (!value || typeof value !== "object")
          throw new CacheReadError("invalid-response");
        const raw = value as Record<string, unknown>;
        if (
          raw.learning_language !== learningLanguage ||
          raw.source_id !== sourceId ||
          ![
            "studied_count",
            "clear_count",
            "unclear_count",
            "current_index",
          ].every((key) => Number.isSafeInteger(raw[key])) ||
          (raw.current_index as number) < 0 ||
          (raw.studied_count as number) < 0
        )
          throw new CacheReadError("invalid-response");
        return {
          source_id: sourceId,
          learning_language: learningLanguage,
          studied_count: raw.studied_count as number,
          clear_count: raw.clear_count as number,
          unclear_count: raw.unclear_count as number,
          current_index: raw.current_index as number,
        };
      },
      15_000,
      signal,
    );
  } catch (error) {
    if (signal.aborted) throw new CacheReadError("obsolete");
    if (error instanceof CacheReadError) throw error;
    const status = (error as { status?: unknown } | null)?.status;
    throw typeof status === "number"
      ? cacheReadErrorForStatus(status)
      : new CacheReadError("unavailable");
  }
}

/** Content, revision-bound learning evidence and the existing cursor owner must
 * all be ready. Missing saved history is never interpreted as an empty history. */
export async function loadSentenceStudyContent(
  options: Parameters<typeof loadReadingContent>[0] & {
    /** Direct user retry only; never inferred from ordinary foreground entry. */
    forcePreparation?: boolean;
    /** A supplied factory can transfer its actual scoped owner to the workspace. */
    retainBookmark?: boolean;
  },
) {
  const { cache, signal, request } = options;
  const admission = cache.getAdmission();
  const { scope } = admission;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (!scope || signal.aborted) throw new CacheReadError("obsolete");
  signal.addEventListener("abort", cancel, { once: true });
  let denial: CacheDenialReason | undefined;
  const unsubscribe = cache.subscribe((change) => {
    if (change.kind === "scope" || cache.getAdmission() !== admission) cancel();
    if (
      change.kind === "denied" &&
      change.scope === scope &&
      (!change.domains || change.domains.includes("reading-core"))
    ) {
      denial = change.reason;
      cancel();
    }
  });
  const runtimeCurrent = authService.captureLocalAdmissionGuard();
  const assertCurrent = () => {
    if (denial) throw new CacheReadError(denial);
    if (
      !runtimeCurrent() ||
      controller.signal.aborted ||
      cache.getAdmission() !== admission
    )
      throw new CacheReadError("obsolete");
  };
  let bookmark: ReadingBookmarkController | undefined;
  let transferred = false;
  try {
    const content = await loadReadingContent({
      ...options,
      ...(getLocalLearningAccess()
        ? {
            createBookmark: async (core: ReadingCore) => {
              assertCurrent();
              // Web supplies its existing scoped storage/lock owner. Mobile can use
              // its installed platform adapter; never replace a supplied owner.
              if (options.createBookmark)
                bookmark = await options.createBookmark(core);
              else {
                const storage = getPlatformAdapter()?.storage;
                if (!storage) throw new CacheReadError("unavailable");
                bookmark = createReadingBookmarkController({
                  storage,
                  binding: createReadingProgressBinding(
                    scope,
                    () =>
                      runtimeCurrent() &&
                      !controller.signal.aborted &&
                      cache.getAdmission() === admission,
                  ),
                  identity: readingBookmarkIdentity(core),
                  signal: controller.signal,
                });
              }
              // A factory can await a previous accepted local save. Its late result
              // must be disposed, not opened, after account/cache ABA or cancellation.
              assertCurrent();
              return bookmark;
            },
          }
        : {}),
      includeSentences: true,
      signal: controller.signal,
    });
    assertCurrent();
    const progress = await readSentenceStudyProgress(
      request,
      content.core.id,
      controller.signal,
      String(
        content.core.metadata?.artifact_key ??
          content.core.metadata?.document_revision ??
          content.core.core_revision,
      ),
      options.forcePreparation,
      materialLanguage(content.core.metadata).learningLanguage,
    );
    assertCurrent();
    // Native/shared callers keep the disposed entry bridge by default. Web can
    // accept the very controller it supplied, including its captured CAS head.
    transferred = Boolean(options.retainBookmark && options.createBookmark);
    return { ...content, progress };
  } catch (error) {
    if (cache.getAdmission() !== admission || signal.aborted)
      throw new CacheReadError("obsolete");
    if (denial) throw new CacheReadError(denial);
    const status = (error as { status?: unknown } | null)?.status;
    const failure =
      error instanceof CacheReadError
        ? error
        : typeof status === "number"
          ? cacheReadErrorForStatus(status)
          : new CacheReadError("unavailable");
    if (["unauthorized", "forbidden", "not-found"].includes(failure.code)) {
      void cache.invalidateScope(
        scope,
        ["reading-core"],
        failure.code as "unauthorized" | "forbidden" | "not-found",
      );
      throw failure;
    }
    assertCurrent();
    throw failure;
  } finally {
    if (!transferred) bookmark?.dispose();
    unsubscribe();
    signal.removeEventListener("abort", cancel);
  }
}

export type SentenceStudyContent = Awaited<
  ReturnType<typeof loadSentenceStudyContent>
>;
export type SentenceStudyReadyContent = Pick<
  SentenceStudyContent,
  "core" | "article" | "progress"
>;

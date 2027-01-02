import { useCallback, useEffect, useMemo, useRef } from "react";
import { useCacheAdmission } from "./useCacheAdmission";
import { authService } from "@noquitlingo/api";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { ChapterDeliveryTransport } from "../clientCache/chapterDelivery";
import { CacheReadError } from "../clientCache/errors";
import type { ReadingNavigationIntent } from "../clientCache/readingNavigationIntent";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { getPlatformAdapter } from "../platform/adapter";
import {
  createReadingProgressBinding,
  type ReadingProgressBinding,
} from "../utils/readingProgressBinding";
import { readReadingProgressOutbox } from "../utils/readingProgressOutbox";
import { createReadingProgressPreparer } from "../utils/readingProgressPreparation";
import { parseResumeAnchor } from "../utils/contentReaderMode";
import {
  createReadingBookmarkController,
  readingBookmarkIdentity,
} from "../utils/readingBookmarkController";
import {
  getArticleReaderErrorCode,
  getArticleReaderErrorDescriptor,
  normalizeArticleDetail,
  type ArticleReaderOptions,
} from "../utils/articleReaderModel";
import {
  useReadingContentReadModel,
  type ReadPendingReadingProgress,
  type ReadingBookmarkFactory,
} from "./useReadingContentReadModel";
import { useReadingTracker } from "./useReadingTracker";

/** Content is disposable; the account-bound pending cursor is not. A screen may
 * render article immediately, but must mount its interactive reader only after
 * stateReady. That keeps preview layout events from consuming initial restore. */
export function useCachedArticleReader(
  articleId: string,
  options: ArticleReaderOptions & {
    cache: ClientReadCache;
    request: NavigationRequest;
    delivery?: ChapterDeliveryTransport;
    locale: string;
    queryClient?: QueryClient;
    navigationIntent?: ReadingNavigationIntent;
    reviewItemId?: string | number;
    prepareOnOpen?: boolean;
  },
) {
  const { cache, request, delivery, locale, queryClient, navigationIntent } =
    options;
  const admission = useCacheAdmission(cache);
  const { scope } = admission;
  const owner = useRef<{
    scope: string | null;
    binding?: ReadingProgressBinding;
    epoch: number;
  }>({ scope: null, epoch: 0 });
  if (
    scope !== owner.current.scope ||
    (scope &&
      authService.getSessionScope() === scope &&
      !owner.current.binding?.isCurrent())
  ) {
    const guard = authService.captureLocalAdmissionGuard();
    owner.current = {
      scope,
      epoch: owner.current.epoch + 1,
      binding:
        scope && authService.getSessionScope() === scope
          ? createReadingProgressBinding(
              scope,
              () =>
                guard() &&
                cache.getAdmission() === admission &&
                authService.getSessionScope() === scope,
            )
          : undefined,
    };
  }
  const { binding, epoch } = owner.current;
  const trackingOwner = options.trackingOwner ?? "reading";
  useEffect(() => {
    if (trackingOwner !== "reading") navigationIntent?.retire();
  }, [navigationIntent, trackingOwner]);
  const boundRequest = useCallback<NavigationRequest>(
    async (path, init) => {
      if (!binding?.isCurrent() || init.signal.aborted)
        throw new CacheReadError("obsolete");
      try {
        const response = await request(path, init);
        if (!binding.isCurrent() || init.signal.aborted) {
          await response.body?.cancel().catch(() => undefined);
          throw new CacheReadError("obsolete");
        }
        return response;
      } catch (error) {
        if (!binding.isCurrent() || init.signal.aborted)
          throw new CacheReadError("obsolete");
        throw error;
      }
    },
    [binding, request],
  );
  const boundDelivery = useMemo<ChapterDeliveryTransport | undefined>(
    () =>
      delivery
        ? {
            allowEmptyInitialChunk: delivery.allowEmptyInitialChunk,
            sha256: delivery.sha256
              ? async (bytes) => {
                  if (!binding?.isCurrent())
                    throw new CacheReadError("obsolete");
                  try {
                    const digest = await delivery.sha256!(bytes);
                    if (!binding.isCurrent())
                      throw new CacheReadError("obsolete");
                    return digest;
                  } catch (error) {
                    if (!binding.isCurrent())
                      throw new CacheReadError("obsolete");
                    throw error;
                  }
                }
              : undefined,
            async edgeRequest(url, init) {
              if (!binding?.isCurrent() || init.signal?.aborted)
                throw new CacheReadError("obsolete");
              try {
                const response = await delivery.edgeRequest(url, init);
                if (!binding.isCurrent() || init.signal?.aborted) {
                  await response.body?.cancel().catch(() => undefined);
                  throw new CacheReadError("obsolete");
                }
                return response;
              } catch (error) {
                if (!binding.isCurrent() || init.signal?.aborted)
                  throw new CacheReadError("obsolete");
                throw error;
              }
            },
          }
        : undefined,
    [binding, delivery],
  );
  const readPending = useCallback<ReadPendingReadingProgress>(
    async (source, signal) => {
      if (!binding?.isCurrent() || signal.aborted)
        throw new CacheReadError("obsolete");
      if (trackingOwner !== "reading") return null;
      const storage = getPlatformAdapter()?.storage;
      if (!storage) throw new CacheReadError("unavailable");
      const pending = await readReadingProgressOutbox(
        storage,
        binding,
        source.source_type,
        source.source_id,
      );
      if (!binding.isCurrent() || signal.aborted)
        throw new CacheReadError("obsolete");
      return pending?.request ?? null;
    },
    [binding, trackingOwner],
  );
  const prepareProgress = useMemo(() => {
    const storage = getPlatformAdapter()?.storage;
    return binding && storage && trackingOwner === "reading"
      ? createReadingProgressPreparer({ storage, binding })
      : undefined;
  }, [binding, trackingOwner]);
  const createBookmark = useCallback<ReadingBookmarkFactory>(
    (core) => {
      const storage = getPlatformAdapter()?.storage;
      if (!binding || !storage) throw new CacheReadError("unavailable");
      return createReadingBookmarkController({
        storage,
        binding,
        identity: readingBookmarkIdentity(core),
        signal: new AbortController().signal,
      });
    },
    [binding],
  );
  const { data, actions } = useReadingContentReadModel({
    cache,
    request: boundRequest,
    delivery: boundDelivery,
    sourceId: articleId,
    locale,
    queryClient,
    includeSentences: options.includeSentences,
    includeCollocationBootstrap: options.includeCollocationBootstrap,
    readPendingProgress: readPending,
    prepareProgress,
    createBookmark: trackingOwner === "reading" ? createBookmark : undefined,
    reviewItemId: trackingOwner === "review" ? options.reviewItemId : undefined,
    prepareOnOpen: options.prepareOnOpen,
    enabled: Boolean(binding?.isCurrent()),
    ownerEpoch: epoch,
    navigationIntent:
      trackingOwner === "reading" ? navigationIntent : undefined,
  });
  const article = useMemo(
    () => (data.article ? normalizeArticleDetail(data.article) : undefined),
    [data.article],
  );
  const anchor = parseResumeAnchor({
    metadata: { resume_anchor: article?.metadata.resume_anchor },
  });
  const trackerArticleId = article?.source_id || articleId;
  const trackerOwnerKey = JSON.stringify([
    trackerArticleId,
    data.core?.core_revision,
  ]);
  const writerOwner = useMemo(
    () => ({ key: trackerOwnerKey, binding, ready: data.stateReady }),
    [binding, trackerOwnerKey, data.stateReady],
  );
  const writeAuthority = useRef({ owner: writerOwner, ready: false });
  writeAuthority.current = { owner: writerOwner, ready: data.stateReady };
  const writerBinding = useMemo(
    () =>
      binding
        ? {
            ...binding,
            isCurrent: () =>
              binding.isCurrent() &&
              writeAuthority.current.ready &&
              writeAuthority.current.owner === writerOwner,
          }
        : undefined,
    [binding, writerOwner],
  );
  const saveChapterEnd = useCallback(async () => {
    if (!writerBinding?.isCurrent() || !data.bookmark) return false;
    const saved = await data.bookmark.saveChapterEnd();
    return saved && writerBinding.isCurrent();
  }, [data.bookmark, writerBinding]);
  const restoration = useMemo(
    () => ({ seeded: false, suppressed: false }),
    [writerOwner],
  );
  if (data.stateReady && !restoration.seeded) {
    restoration.seeded = true;
    restoration.suppressed = Boolean(anchor && anchor.index > 0);
  }
  const onPermissionDenied = useCallback(
    (status: 401 | 403) => {
      if (scope)
        void cache.invalidateScope(
          scope,
          ["reading-core"],
          status === 401 ? "unauthorized" : "forbidden",
        );
    },
    [cache, scope],
  );
  const tracker = useReadingTracker({
    articleId: trackerArticleId,
    ownerKey: trackerOwnerKey,
    articleTitle: article?.title ?? "",
    sentences: [],
    sourceType:
      article?.source_type ??
      (articleId.startsWith("plain_text:") ? "plain_text" : "epub"),
    initialProgressSuppressed: restoration.suppressed,
    enabled: data.stateReady && trackingOwner === "reading" && Boolean(binding),
    binding: writerBinding,
    progress: data.bookmark,
    onPermissionDenied,
  });
  return {
    article,
    scope,
    stateReady: data.stateReady,
    canBrowseRetainedReview:
      trackingOwner === "review" &&
      Boolean(binding?.isCurrent()) &&
      data.retainedTextOnly,
    isLoading: data.isLoading || !binding,
    isFetching: data.isRefreshing,
    errorDescriptor: data.error
      ? getArticleReaderErrorDescriptor(data.error)
      : null,
    errorCode: data.error ? getArticleReaderErrorCode(data.error) : null,
    saveChapterEnd,
    progressLocalFailure: data.bookmarkState.localFailure,
    retryProgress: data.bookmark?.retryLocal ?? actions.retry,
    learningStateReady: data.learningStateReady,
    refetch: actions.retry,
    tracker,
  };
}

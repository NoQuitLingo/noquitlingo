import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useCacheAdmission } from "./useCacheAdmission";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  runWithRequestDeadline,
  getLocalLearningAccess,
  subscribeApiMutations,
  type ContentProgressRequest,
} from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import type { ReadingNavigationIntent } from "../clientCache/readingNavigationIntent";
import type { ChapterDeliveryTransport } from "../clientCache/chapterDelivery";
import {
  readingCoreResource,
  type ReadingCore,
} from "../clientCache/resources/readingCore";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  combineReadingCoreState,
  readReadingState,
  readingStateMatchesCore,
} from "../utils/readingState";
import { useClientReadQuery } from "./useClientReadQuery";
import { clientReadQueryMeta } from "./clientReadQueryLifecycle";
import type { PrepareReadingProgress } from "../utils/readingProgressPreparation";
import type {
  ReadingBookmarkController,
  ReadingBookmarkState,
} from "../utils/readingBookmarkController";
import { withReadingBookmarkAnchor } from "../utils/readingBookmarkController";
import { rememberActiveReading } from "../localData/features/reading";
import {
  prepareReadingLookups,
  prepareReadingReviewContent,
} from "../localData/features/learning";

export type ReadingBookmarkFactory = (
  core: ReadingCore,
) => ReadingBookmarkController;
const EMPTY_BOOKMARK: ReadingBookmarkState = {
  ready: false,
  initialAnchor: null,
  localFailure: false,
  restriction: null,
};

type Source = { source_id: string; source_type: "epub" | "plain_text" };
export type ReadPendingReadingProgress = (
  source: Source,
  signal: AbortSignal,
) => Promise<ContentProgressRequest | null>;
const deniedCode = (error: unknown) =>
  error instanceof CacheReadError &&
  (error.code === "unauthorized" ||
    error.code === "forbidden" ||
    error.code === "not-found")
    ? error.code
    : null;

/** One content owner for Reading and Sentence Study. Cached text may be shown
 * before state is ready; consumers must not infer a zero resume cursor from it. */
export function useReadingContentReadModel({
  cache,
  request,
  sourceId,
  locale,
  includeSentences = true,
  includeCollocationBootstrap = false,
  readPendingProgress,
  prepareProgress,
  createBookmark,
  reviewItemId,
  prepareOnOpen = true,
  enabled = true,
  ownerEpoch = 0,
  queryClient,
  navigationIntent,
  delivery,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  sourceId: string;
  locale: string;
  includeSentences?: boolean;
  includeCollocationBootstrap?: boolean;
  readPendingProgress?: ReadPendingReadingProgress;
  prepareProgress?: PrepareReadingProgress;
  createBookmark?: ReadingBookmarkFactory;
  reviewItemId?: string | number;
  /** Provisional loads can read material without registering it for offline preparation. */
  prepareOnOpen?: boolean;
  enabled?: boolean;
  ownerEpoch?: number;
  queryClient?: QueryClient;
  navigationIntent?: ReadingNavigationIntent;
  delivery?: ChapterDeliveryTransport;
}) {
  const client = useQueryClient(queryClient);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const admission = useCacheAdmission(cache);
  const { scope, epoch: admissionEpoch } = admission;
  const ownerId = useId();
  const activation = useRef({ enabled, sequence: 0 });
  if (activation.current.enabled !== enabled)
    activation.current = { enabled, sequence: activation.current.sequence + 1 };
  const owner = `${ownerId}:${admissionEpoch}:${ownerEpoch}:${activation.current.sequence}`;
  const identity = JSON.stringify([
    scope,
    admissionEpoch,
    ownerEpoch,
    activation.current.sequence,
    sourceId,
    locale,
    includeSentences,
    includeCollocationBootstrap,
  ]);
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const valid = /^(?:epub|plain_text):.+:\d+$/.test(sourceId);
  const [deniedIdentity, setDeniedIdentity] = useState<string | null>(null);
  const active =
    enabled && valid && Boolean(scope) && deniedIdentity !== identity;
  const core = useClientReadQuery({
    cache,
    queryClient,
    enabled: active,
    resource: readingCoreResource(request, {
      sourceId: valid ? sourceId : "epub:pending:0",
      locale,
      includeSentences,
      navigationIntent,
      delivery,
    }),
    queryKey: ["reading-core"],
    onReadSettled: navigationIntent?.retire,
  });
  useEffect(() => {
    // Fresh Query snapshots do not run queryFn. Inactive owners also cannot
    // retain an unused hint for a later refresh or reactivation.
    if (!active || !core.isFetching) navigationIntent?.retire();
  }, [active, core.isFetching, navigationIntent]);
  useEffect(
    () => () => navigationIntent?.retire(),
    [cache, identity, navigationIntent],
  );
  useEffect(() => {
    if (active && prepareOnOpen && scope && core.data) {
      void rememberActiveReading(core.data, scope).catch(() => undefined);
      if (reviewItemId == null)
        void prepareReadingLookups(core.data, cache).catch(() => undefined);
    }
  }, [
    active,
    cache,
    prepareOnOpen,
    reviewItemId,
    scope,
    core.data?.id,
    core.data?.core_revision,
    core.data?.metadata.content_language,
  ]);
  const pendingSource: Source = {
    source_id: core.data?.id ?? sourceId,
    source_type: sourceId.startsWith("plain_text:") ? "plain_text" : "epub",
  };
  const pendingReader = useRef(readPendingProgress);
  pendingReader.current = readPendingProgress;
  const [pendingEpoch, setPendingEpoch] = useState(0);
  const localFirst = Boolean(createBookmark);
  const localReview = reviewItemId != null && !!getLocalLearningAccess();
  const reviewPreparation = useQuery(
    {
      queryKey: [
        "prepared-reading-review",
        scope,
        admissionEpoch,
        reviewItemId,
        core.data?.id,
        core.data?.core_revision,
      ],
      enabled: active && localReview && !!core.data,
      networkMode: "always",
      retry: false,
      queryFn: async () =>
        prepareReadingReviewContent(
          reviewItemId!,
          core.data!.id,
          String(
            core.data!.metadata.artifact_key ??
              core.data!.metadata.document_revision ??
              core.data!.core_revision,
          ),
        ),
    },
    queryClient,
  );
  const bookmark = useMemo(
    () =>
      active && core.data && createBookmark
        ? createBookmark(core.data)
        : undefined,
    [
      active,
      createBookmark,
      core.data?.id,
      core.data?.core_revision,
      core.data?.metadata.document_revision,
      pendingEpoch,
    ],
  );
  const currentBookmark = useRef(bookmark);
  currentBookmark.current = bookmark;
  useEffect(
    () => () => {
      // StrictMode's probe cleanup must not retire the same mounted owner.
      queueMicrotask(() => {
        if (!alive.current || currentBookmark.current !== bookmark)
          bookmark?.dispose();
      });
    },
    [bookmark],
  );
  const bookmarkState = useSyncExternalStore(
    useCallback(
      (listener) => bookmark?.subscribe(listener) ?? (() => {}),
      [bookmark],
    ),
    useCallback(() => bookmark?.getSnapshot() ?? EMPTY_BOOKMARK, [bookmark]),
    () => EMPTY_BOOKMARK,
  );
  const hadAuthority = useRef(false);
  const prepareReader = useRef(prepareProgress);
  const preparationSequence = useRef(0);
  prepareReader.current = prepareProgress;
  const preparation = useQuery(
    {
      queryKey: [
        "reading-progress-preparation",
        scope,
        pendingSource.source_id,
        core.data?.core_revision,
        pendingEpoch,
        owner,
      ],
      meta: clientReadQueryMeta(scope, "user-state-preview"),
      // Retiring an interactive owner can stage its final dirty cursor. Wait
      // for that cleanup/epoch before a new preparation starts any HTTP.
      enabled:
        active &&
        Boolean(core.data) &&
        Boolean(prepareProgress) &&
        !localFirst &&
        !hadAuthority.current,
      networkMode: "always",
      gcTime: 0,
      staleTime: 0,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      queryFn: async ({ signal }) => {
        const result = await prepareReader.current?.(pendingSource, signal);
        if (signal.aborted || cache.getAdmission() !== admission)
          throw new CacheReadError("obsolete");
        return {
          replayed: result ?? false,
          sequence: ++preparationSequence.current,
        };
      },
    },
    queryClient,
  );
  const prepared =
    localFirst ||
    !prepareProgress ||
    (preparation.isSuccess && !preparation.isFetching);
  const pending = useQuery(
    {
      // A new view must observe its local outbox again, not an old Query snapshot.
      queryKey: [
        "reading-local-progress",
        scope,
        pendingSource.source_id,
        pendingEpoch,
        prepareProgress || localFirst ? core.data?.core_revision : null,
        prepareProgress ? (preparation.data?.sequence ?? 0) : null,
        owner,
      ],
      meta: clientReadQueryMeta(scope, "user-state-preview"),
      enabled: active && prepared && (!localFirst || Boolean(bookmark)),
      refetchOnWindowFocus: !localFirst,
      refetchOnReconnect: !localFirst,
      networkMode: "always",
      gcTime: 0,
      staleTime: 0,
      retry: false,
      queryFn: async ({ signal }) => {
        try {
          if (bookmark) {
            await bookmark.open();
            if (signal.aborted || cache.getAdmission() !== admission)
              throw new CacheReadError("obsolete");
            const anchor = bookmark.getSnapshot().initialAnchor;
            return anchor ? { ...pendingSource, anchor } : null;
          }
          const value = pendingReader.current
            ? await runWithRequestDeadline(
                (activeSignal) =>
                  pendingReader.current!(pendingSource, activeSignal),
                2_000,
                signal,
              )
            : null;
          if (signal.aborted || cache.getAdmission() !== admission)
            throw new CacheReadError("obsolete");
          if (
            value &&
            (value.source_id !== pendingSource.source_id ||
              value.source_type !== pendingSource.source_type ||
              !Number.isSafeInteger(value.anchor.index) ||
              value.anchor.index < 0 ||
              (value.anchor.kind !== "sentence" &&
                value.anchor.kind !== "page"))
          )
            throw new CacheReadError("invalid-response");
          return value;
        } catch (error) {
          throw error instanceof CacheReadError
            ? error
            : new CacheReadError("unavailable");
        }
      },
    },
    queryClient,
  );
  const anchorHint =
    pending.data?.anchor.kind === "sentence"
      ? pending.data.anchor.index
      : undefined;
  const live = useQuery(
    {
      // Live learning state is view-owned. It is never restored from another
      // mounted observer or a detached Query as permission to initialize tracking.
      queryKey: [
        "reading-live-state",
        scope,
        sourceId,
        includeCollocationBootstrap,
        includeCollocationBootstrap ? anchorHint : null,
        prepareProgress && !localFirst
          ? (preparation.data?.sequence ?? 0)
          : null,
        prepareProgress && !localFirst ? core.data?.core_revision : null,
        prepareProgress && !localFirst ? pendingEpoch : null,
        owner,
      ],
      meta: clientReadQueryMeta(scope, "user-state-preview"),
      enabled:
        active &&
        prepared &&
        (!includeCollocationBootstrap || pending.isSuccess),
      networkMode: "always",
      gcTime: 0,
      staleTime: 0,
      retry: false,
      queryFn: ({ signal }) =>
        readReadingState(
          request,
          {
            sourceId,
            includeCollocationBootstrap,
            collocationAnchorIndex: anchorHint,
          },
          signal,
        ),
    },
    queryClient,
  );
  const latest = useRef({ core, live, pending, preparation });
  latest.current = { core, live, pending, preparation };
  const canRetry = useRef(false);
  canRetry.current = enabled && valid && Boolean(scope);
  const repairs = useRef({ identity, pairs: new Set<string>() });
  if (repairs.current.identity !== identity)
    repairs.current = { identity, pairs: new Set() };
  const denial =
    deniedCode(core.error) ??
    deniedCode(live.error) ??
    deniedCode(preparation.error) ??
    deniedCode(bookmarkState.restriction);
  useEffect(() => {
    if (!active || !scope || !denial) return;
    setDeniedIdentity(identity);
    void client.cancelQueries(
      {
        predicate: (query) =>
          query.queryKey.at(-1) === owner &&
          (query.queryKey[0] === "reading-live-state" ||
            query.queryKey[0] === "reading-local-progress" ||
            query.queryKey[0] === "reading-progress-preparation"),
      },
      { revert: false },
    );
    void cache.invalidateScope(scope, ["reading-core"], denial);
  }, [active, cache, client, denial, identity, owner, scope]);
  useEffect(
    () =>
      cache.subscribe((change) => {
        if (
          !scope ||
          change.scope !== scope ||
          change.kind === "scope" ||
          (change.domains && !change.domains.includes("reading-core"))
        )
          return;
        if (change.kind === "denied") setDeniedIdentity(identity);
        else if (active && !denial)
          void latest.current.live.refetch({ cancelRefetch: false });
      }),
    [active, cache, denial, identity, scope],
  );
  useEffect(() => {
    if (!active) return;
    return subscribeApiMutations((event) => {
      if (event.scope !== scope || cache.getAdmission() !== admission) return;
      // Progress/audio heartbeats do not trigger another live read on every
      // scroll tick. Learning edits, foreground and reconnect do revalidate.
      if (
        /^\/api\/(?:vocabulary\/(?:log|mastery)|sentence-study\/(?:record|review-evidence)|review\/(?:complete|correct))$/.test(
          event.path,
        )
      )
        void latest.current.live.refetch({ cancelRefetch: false });
    });
  }, [active, admission, cache, scope]);

  const matching = Boolean(
    core.data && live.data && readingStateMatchesCore(core.data, live.data),
  );
  useEffect(() => {
    if (
      !active ||
      denial ||
      matching ||
      !core.data ||
      !live.data ||
      core.isFetching ||
      live.isFetching
    )
      return;
    const pair = JSON.stringify([
      identity,
      core.data.core_revision,
      core.data.id,
      live.data.core_revision,
      live.data.id,
    ]);
    if (repairs.current.pairs.has(pair) || repairs.current.pairs.size >= 3)
      return;
    repairs.current.pairs.add(pair);
    // One coordinated repair per observed pair. A failure keeps eligible text
    // visible and requires retry; it must not create an automatic request loop.
    void (async () => {
      await latest.current.core.refetch({ cancelRefetch: false });
      if (
        alive.current &&
        currentIdentity.current === identity &&
        cache.getAdmission() === admission
      )
        await latest.current.live.refetch({ cancelRefetch: false });
    })();
  }, [
    active,
    admission,
    cache,
    core.data,
    core.isFetching,
    denial,
    identity,
    live.data,
    live.isFetching,
    matching,
    scope,
  ]);

  const value = active && !denial ? core.data : undefined;
  const stateReady = Boolean(
    value &&
    (localFirst ||
      (localReview ? reviewPreparation.data === true : matching)) &&
    prepared &&
    pending.isSuccess &&
    (!localFirst || (bookmarkState.ready && !bookmarkState.restriction)),
  );
  useEffect(() => {
    // Interactive cleanup can just have persisted a newer dirty cursor. After
    // authority is lost, do not initialize its replacement from the old local
    // Query snapshot. Passive cleanups run before this new pending read starts.
    if (hadAuthority.current && !stateReady)
      setPendingEpoch((previous) => previous + 1);
    hadAuthority.current = stateReady;
  }, [stateReady]);
  const article = useMemo(() => {
    if (localReview && stateReady && value) return value;
    if (localFirst && stateReady && value)
      return withReadingBookmarkAnchor(
        matching && live.data
          ? combineReadingCoreState(value, live.data, null)
          : value,
        pending.data?.anchor ?? null,
      );
    return stateReady && value && live.data
      ? combineReadingCoreState(value, live.data, pending.data ?? null)
      : value;
  }, [
    localFirst,
    localReview,
    matching,
    stateReady,
    value,
    live.data,
    pending.data,
  ]);
  const unresolved =
    core.data &&
    live.data &&
    !matching &&
    !core.isFetching &&
    !live.isFetching &&
    (repairs.current.pairs.size >= 3 ||
      repairs.current.pairs.has(
        JSON.stringify([
          identity,
          core.data.core_revision,
          core.data.id,
          live.data.core_revision,
          live.data.id,
        ]),
      ));
  const error = !valid
    ? new CacheReadError("invalid-response")
    : localReview
      ? (reviewPreparation.error ?? (!value ? core.error : null))
      : localFirst
        ? (bookmarkState.restriction ??
          (denial ? new CacheReadError(denial) : null) ??
          pending.error ??
          (!value ? core.error : null))
        : (preparation.error ??
          live.error ??
          pending.error ??
          core.error ??
          (unresolved ? new CacheReadError("unavailable") : null));
  const retry = useCallback(async () => {
    if (!alive.current || !canRetry.current) return;
    const retryIdentity = currentIdentity.current;
    if (localReview) await reviewPreparation.refetch();
    repairs.current.pairs.clear();
    if (currentBookmark.current) {
      setPendingEpoch((previous) => previous + 1);
      await Promise.all([
        latest.current.core.refetch({ cancelRefetch: false }),
        latest.current.live.refetch({ cancelRefetch: false }),
      ]);
      if (alive.current && currentIdentity.current === retryIdentity)
        setDeniedIdentity(null);
      return;
    }
    if (
      prepareReader.current &&
      latest.current.core.data &&
      !hadAuthority.current
    ) {
      const result = await latest.current.preparation.refetch({
        cancelRefetch: false,
      });
      if (
        result.isError ||
        !alive.current ||
        currentIdentity.current !== retryIdentity
      )
        return;
      // Its monotonically numbered completion enables new pending/live Query
      // keys. Refetching their previous observers here would issue stale reads
      // as well, before React has attached the new prepared observers.
      await latest.current.core.refetch({ cancelRefetch: false });
      if (alive.current && currentIdentity.current === retryIdentity)
        setDeniedIdentity(null);
      return;
    }
    await Promise.all([
      latest.current.core.refetch({ cancelRefetch: false }),
      latest.current.pending.refetch({ cancelRefetch: false }),
      latest.current.live.refetch({ cancelRefetch: false }),
    ]);
    // A denied Query retains its previous error while refetching. Keep the
    // denial fence until all explicit reads settle, or that old 403 immediately
    // re-latches the fence and cancels the user's retry before it can succeed.
    if (alive.current && currentIdentity.current === retryIdentity)
      setDeniedIdentity(null);
  }, [localReview, reviewPreparation.refetch]);
  return {
    data: {
      article,
      core: value as ReadingCore | undefined,
      stateReady,
      learningStateReady: Boolean(value && matching),
      // Display evidence only. A retained chapter cannot supply a live cursor,
      // establish eligibility, or authorize a learning operation.
      retainedTextOnly: Boolean(
        value &&
        core.cacheResult?.retained &&
        (!core.error ||
          (core.error instanceof CacheReadError &&
            core.error.code === "unavailable")) &&
        !live.data &&
        live.error instanceof CacheReadError &&
        live.error.code === "unavailable" &&
        pending.isSuccess &&
        prepared &&
        !localFirst &&
        !localReview,
      ),
      bookmark,
      bookmarkState,
      scope,
      isLoading: enabled && !article && !error,
      isRefreshing:
        core.isFetching ||
        live.isFetching ||
        pending.isFetching ||
        preparation.isFetching,
      error: enabled ? error : null,
    },
    actions: { retry },
  };
}

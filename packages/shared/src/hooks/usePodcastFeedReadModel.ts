import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  useRef,
  useLayoutEffect,
} from "react";
import { focusManager, type QueryClient } from "@tanstack/react-query";
import type { PodcastEpisodeProgressFilter } from "@noquitlingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import type { LocalResource } from "../localData/contracts";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { getLocalDataRuntime } from "../localData/runtime";
import {
  podcastFeedLocalResource,
  synchronizePodcastFeed,
  type LocalPodcastFeed,
} from "../localData/features/podcast";
import { useLocalDataResource } from "./useLocalDataResource";

/** Metadata browsing reads durable entities. Remote acquisition has its own
 * cursor and failure state; it never gates the next locally stored page. */
export function usePodcastFeedReadModel({
  cache,
  request,
  feedId,
  query = "",
  progressFilter = "all",
  pageSize = 50,
  enabled = true,
  pollEpisodeImport = true,
  scopeKey,
  queryClient,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  feedId: number;
  locale: string;
  query?: string;
  progressFilter?: PodcastEpisodeProgressFilter;
  pageSize?: number;
  enabled?: boolean;
  pollEpisodeImport?: boolean;
  scopeKey?: string | null;
  queryClient?: QueryClient;
}) {
  const runtime = getLocalDataRuntime(cache);
  if (!runtime) throw new Error("Local data unavailable");
  const valid = Number.isSafeInteger(feedId) && feedId > 0;
  const text = query.trim();
  const identity = `${feedId}:${text}:${progressFilter}:${pageSize}`;
  const [window, setWindow] = useState({ identity, limit: pageSize });
  const limit = window.identity === identity ? window.limit : pageSize;
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadFailure, setLoadFailure] = useState<Error | null>(null);
  const admission = useSyncExternalStore(
    useCallback((listener) => runtime.subscribe(listener), [runtime]),
    useCallback(() => runtime.getAdmission()?.epoch ?? 0, [runtime]),
    () => 0,
  );
  useEffect(() => {
    setWindow({ identity, limit: pageSize });
    setLoadFailure(null);
    setLoadingMore(false);
  }, [identity, pageSize, admission]);
  const activeRequest = useRef({ admission, identity, request });
  useLayoutEffect(() => {
    activeRequest.current = { admission, identity, request };
  }, [admission, identity, request]);
  const currentRequest = useCallback(
    () =>
      activeRequest.current.admission === admission &&
      activeRequest.current.identity === identity &&
      activeRequest.current.request === request &&
      runtime.getAdmission()?.epoch === admission,
    [admission, identity, request, runtime],
  );
  const [syncFailure, setSyncFailure] = useState<{
    admission: number;
    identity: string;
    error: Error;
  } | null>(null);
  const failureForWindow =
    syncFailure?.admission === admission && syncFailure.identity === identity
      ? syncFailure.error
      : null;
  // A transient failure must not recreate the resource and retry on render.
  const denial =
    failureForWindow instanceof CacheReadError &&
    ["forbidden", "not-found"].includes(failureForWindow.code)
      ? failureForWindow
      : null;
  const resource = useMemo(() => {
    const owner = podcastFeedLocalResource(request, {
      feedId: valid ? feedId : 1,
      query: text,
      filter: progressFilter,
      limit,
    });
    return {
      ...owner,
      synchronize: async (context) => {
        if (denial && !context.refreshRequested) throw denial;
        try {
          await owner.synchronize(context);
          if (!context.signal.aborted && currentRequest()) setSyncFailure(null);
        } catch (error) {
          if (!context.signal.aborted && currentRequest())
            setSyncFailure({
              admission,
              identity,
              error:
                error instanceof CacheReadError
                  ? error
                  : new CacheReadError("unavailable"),
            });
          throw error;
        }
      },
    } satisfies LocalResource<LocalPodcastFeed>;
  }, [
    request,
    valid,
    feedId,
    text,
    progressFilter,
    limit,
    admission,
    identity,
    denial,
    currentRequest,
  ]);
  const local = useLocalDataResource({
    runtime,
    resource,
    queryClient,
    enabled: enabled && valid,
    continuityKey: identity,
  });
  const value = denial ? undefined : local.data;
  // Search/filter changes replace the episode window, not the feed header.
  // Keep only metadata admitted for this feed and account, never prior rows.
  const headerIdentity = JSON.stringify([admission, scopeKey, feedId]);
  const previousHeader = useRef<{
    runtime: typeof runtime;
    request: NavigationRequest;
    identity: string;
    feed: NonNullable<LocalPodcastFeed["feed"]>;
    isSubscribed?: boolean;
  } | null>(null);
  const canShowHeader =
    enabled && valid && !denial && local.availability !== "restricted";
  const retainedHeader =
    canShowHeader &&
    previousHeader.current?.runtime === runtime &&
    previousHeader.current.request === request &&
    previousHeader.current.identity === headerIdentity
      ? previousHeader.current
      : null;
  const feed = canShowHeader
    ? (value?.feed ??
      (local.isLoading || local.persistence === "failed"
        ? retainedHeader?.feed
        : undefined))
    : undefined;
  const isSubscribed = feed
    ? (value?.isSubscribed ?? retainedHeader?.isSubscribed)
    : undefined;
  useLayoutEffect(() => {
    previousHeader.current = feed
      ? { runtime, request, identity: headerIdentity, feed, isSubscribed }
      : null;
  }, [feed, headerIdentity, isSubscribed, request, runtime]);
  const refresh = useCallback(() => local.refresh(), [local.refresh]);
  const focused = useSyncExternalStore(
    focusManager.subscribe,
    () => focusManager.isFocused(),
    () => false,
  );
  const importPending = feed?.episode_import_status === "pending";
  useEffect(() => {
    if (!enabled || !valid || !focused || !pollEpisodeImport || !importPending)
      return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (runtime.canSynchronize() && currentRequest())
        await refresh().catch(() => undefined);
      if (active) timer = setTimeout(poll, 3_000);
    };
    timer = setTimeout(poll, 3_000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [
    enabled,
    valid,
    focused,
    pollEpisodeImport,
    importPending,
    runtime,
    currentRequest,
    refresh,
  ]);

  const loadMore = useCallback(async () => {
    if (!enabled || !valid || loadingMore || local.isPlaceholderData) return;
    setLoadFailure(null);
    if (value?.hasMoreLocal) {
      setWindow({ identity, limit: limit + pageSize });
      return;
    }
    if (value && !value.hasMoreRemote) return;
    setLoadingMore(true);
    const epoch = runtime.getAdmission()?.epoch;
    try {
      // Share the collection's sync slot with preparation/head refresh.
      await runtime.synchronize(
        {
          ...resource,
          synchronize: async (context) => {
            await synchronizePodcastFeed(context, request, feedId, {
              query: text,
              filter: progressFilter,
            });
          },
        },
        true,
      );
      if (epoch === runtime.getAdmission()?.epoch && currentRequest()) {
        setWindow({ identity, limit: limit + pageSize });
        await local.reread();
      }
    } catch {
      if (epoch === runtime.getAdmission()?.epoch && currentRequest())
        setLoadFailure(new CacheReadError("unavailable"));
    } finally {
      if (epoch === runtime.getAdmission()?.epoch && currentRequest())
        setLoadingMore(false);
    }
  }, [
    enabled,
    valid,
    loadingMore,
    local.isPlaceholderData,
    value,
    runtime,
    resource,
    request,
    feedId,
    text,
    progressFilter,
    identity,
    limit,
    pageSize,
    local.reread,
    currentRequest,
  ]);
  // A saved header alone is not a usable episode window. Deferred and
  // cooldown-skipped reads do not enter this observer's synchronize callback.
  const windowUnavailable =
    value?.episodes.length === 0 &&
    local.coverage !== "complete" &&
    (local.refreshStatus === "deferred" || local.refreshStatus === "failed");
  const readFailure = useMemo(() => {
    if (local.failure instanceof CacheReadError) return local.failure;
    return local.failure || windowUnavailable
      ? new CacheReadError("unavailable")
      : null;
  }, [local.failure, windowUnavailable]);
  const failure = (local.isLoading ? denial : failureForWindow) ?? readFailure;
  return {
    data: {
      feed,
      episodes: value?.episodes ?? [],
      hasProvisionalEpisodes: value?.hasProvisionalEpisodes ?? false,
      isSubscribed,
      totalEpisodes: value?.totalEpisodes ?? 0,
      isLoading: enabled && valid && !denial && local.isLoading,
      isLoadingMore: loadingMore || local.isPlaceholderData,
      isLoadMoreError: !!loadFailure,
      isRefreshing: enabled && valid && local.refreshStatus === "running",
      hasNextPage:
        enabled && valid && !!(value?.hasMoreLocal || value?.hasMoreRemote),
      failure: failure ?? loadFailure,
      stateFailure: null,
      availability: local.availability,
      coverage: local.coverage,
    },
    actions: { refresh, loadMore, retry: loadFailure ? loadMore : refresh },
  };
}

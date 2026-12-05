import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  useRef,
  useLayoutEffect,
} from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { LocalSourceLibrarySource } from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { sourceLibraryStateResource } from "../clientCache/resources/sourceLibrary";
import { CacheReadError } from "../clientCache/errors";
import { getLocalDataRuntime } from "../localData/runtime";
import {
  libraryDirectoryLocalResource,
  libraryPageLocalResource,
  LIBRARY_SYNC_PAGE_SIZE,
  refreshLibraryCoverMetadata,
  synchronizeLibraryPage,
} from "../localData/features/library";
import { useLocalDataResource } from "./useLocalDataResource";
import type { LocalResource } from "../localData/contracts";
import { useClientReadQuery } from "./useClientReadQuery";

const coverIdentity = (item: LocalSourceLibrarySource["items"][number]) =>
  JSON.stringify([item.item_db_id, item.cover ?? null, item.cover_url ?? null]);

export function useSourceLibraryReadModel({
  cache,
  request,
  locale,
  sourceId,
  collectionKey,
  pageSize = 36,
  enabled = true,
  queryClient,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  locale: string;
  sourceId: string | null;
  collectionKey?: string | null;
  pageSize?: number;
  enabled?: boolean;
  queryClient?: QueryClient;
}) {
  const runtime = getLocalDataRuntime(cache);
  if (!runtime) throw new Error("Local data unavailable");
  const epoch = useSyncExternalStore(
    useCallback((listener) => runtime.subscribe(listener), [runtime]),
    useCallback(() => runtime.getAdmission()?.epoch ?? 0, [runtime]),
    () => 0,
  );
  const requestIdentity = JSON.stringify([
    epoch,
    sourceId,
    collectionKey,
    pageSize,
    locale,
  ]);
  const activeRequest = useRef({ requestIdentity, request });
  useLayoutEffect(() => {
    activeRequest.current = { requestIdentity, request };
  }, [requestIdentity, request]);
  const currentRequest = useCallback(
    () =>
      activeRequest.current.requestIdentity === requestIdentity &&
      activeRequest.current.request === request &&
      runtime.getAdmission()?.epoch === epoch,
    [requestIdentity, request, runtime, epoch],
  );
  const [syncFailures, setSyncFailures] = useState<{
    identity: string;
    directory?: Error;
    page?: Error;
  }>({ identity: requestIdentity });
  const failures =
    syncFailures.identity === requestIdentity
      ? syncFailures
      : { identity: requestIdentity };
  const restricts = (error: unknown) =>
    error instanceof CacheReadError &&
    ["forbidden", "not-found"].includes(error.code);
  const syncDenied = restricts(failures.directory) || restricts(failures.page);
  const observeSync = useCallback(
    <T>(
      owner: LocalResource<T>,
      kind: "directory" | "page",
    ): LocalResource<T> => ({
      ...owner,
      async synchronize(context) {
        if (syncDenied && !context.refreshRequested)
          throw new CacheReadError("forbidden");
        try {
          await owner.synchronize(context);
          if (!context.signal.aborted && currentRequest())
            setSyncFailures((previous) => ({
              ...(previous.identity === requestIdentity
                ? previous
                : { identity: requestIdentity }),
              [kind]: undefined,
            }));
        } catch (error) {
          if (!context.signal.aborted && currentRequest())
            setSyncFailures((previous) => ({
              ...(previous.identity === requestIdentity
                ? previous
                : { identity: requestIdentity }),
              [kind]:
                error instanceof CacheReadError
                  ? error
                  : new CacheReadError("unavailable"),
            }));
          throw error;
        }
      },
    }),
    [requestIdentity, currentRequest, syncDenied],
  );
  const directoryResource = useMemo(
    () =>
      observeSync(libraryDirectoryLocalResource(request, locale), "directory"),
    [request, locale, observeSync],
  );
  const directory = useLocalDataResource({
    runtime,
    resource: directoryResource,
    enabled,
    queryClient,
  });
  const state = useClientReadQuery({
    cache,
    queryClient,
    enabled,
    resource: sourceLibraryStateResource(request),
    queryKey: ["source-library", "state"],
  });
  const selectedId = sourceId ?? directory.data?.sources[0]?.source_id ?? null;
  const denied = syncDenied || restricts(state.error);
  const identity = JSON.stringify([
    epoch,
    selectedId,
    collectionKey,
    pageSize,
    locale,
  ]);
  const [window, setWindow] = useState({ identity, limit: pageSize });
  const limit = window.identity === identity ? window.limit : pageSize;
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState<Error | null>(null);
  useEffect(() => {
    setWindow({ identity, limit: pageSize });
    setPageError(null);
    setLoadingMore(false);
  }, [identity, pageSize]);
  const resource = useMemo(
    () =>
      observeSync(
        libraryPageLocalResource(request, {
          sourceId: selectedId ?? "pending",
          collectionKey,
          locale,
          limit,
        }),
        "page",
      ),
    [request, selectedId, collectionKey, locale, limit, observeSync],
  );
  const page = useLocalDataResource({
    runtime,
    resource,
    enabled: enabled && !!selectedId,
    queryClient,
    continuityKey: identity,
  });
  const sources = useMemo<LocalSourceLibrarySource[]>(() => {
    if (denied) return [];
    const selected = page.data?.source;
    return (directory.data?.sources ?? (selected ? [selected] : [])).map(
      (source) => ({
        ...(source.source_id === selectedId && selected
          ? { ...source, ...selected }
          : source),
        classification_status:
          state.data?.sources.find((row) => row.source_id === source.source_id)
            ?.classification_status ?? null,
      }),
    );
  }, [directory.data, page.data, selectedId, state.data, denied]);
  const directorySource = directory.data?.sources.find(
    (source) => source.source_id === selectedId,
  );
  // A complete directory can attest that this account has no selected source.
  // Its usable empty state must survive upload-triggered page acquisition;
  // unknown directory admission still permits the independent page fallback.
  const hasCompleteDirectory =
    directory.coverage === "complete" && directory.data !== undefined;
  const selectedSourceAbsent = hasCompleteDirectory && !directorySource;
  const refresh = useCallback(
    () =>
      Promise.all([
        directory.refresh(),
        state.refetch(),
        ...(selectedId ? [page.refresh()] : []),
      ]),
    [directory.refresh, state.refetch, selectedId, page.refresh],
  );
  const coverRecoveries = useMemo(
    () => new Map<number, { attempted: Set<string>; flight?: Promise<void> }>(),
    [identity],
  );
  const recoverCover = useCallback(
    (itemDbId: number): Promise<void> => {
      if (!enabled || denied || !selectedId || !currentRequest())
        return Promise.resolve();
      const items = page.data?.source?.items ?? [];
      const index = items.findIndex((item) => item.item_db_id === itemDbId);
      if (index < 0) return Promise.resolve();
      const offset =
        Math.floor(index / LIBRARY_SYNC_PAGE_SIZE) * LIBRARY_SYNC_PAGE_SIZE;
      let recovery = coverRecoveries.get(offset);
      if (!recovery) {
        recovery = { attempted: new Set() };
        coverRecoveries.set(offset, recovery);
      }
      if (recovery.attempted.has(coverIdentity(items[index])))
        return recovery.flight ?? Promise.resolve();
      // All failures from this metadata snapshot share its one page repair,
      // including old image responses arriving after the repair has settled.
      items
        .slice(offset, offset + LIBRARY_SYNC_PAGE_SIZE)
        .forEach((item) => recovery.attempted.add(coverIdentity(item)));
      if (recovery.flight) return recovery.flight;
      const attempt = recovery;
      attempt.flight = (async () => {
        await runtime.synchronize(
          {
            ...resource,
            id: `${resource.id}:cover-metadata:${offset}`,
            synchronize: async (context) => {
              const updated = await refreshLibraryCoverMetadata(
                context,
                request,
                {
                  sourceId: selectedId,
                  collectionKey,
                  locale,
                  offset,
                },
              );
              // A replacement URL gets one image read, not another automatic
              // metadata repair if that read also reports a conflict.
              updated.forEach((item) =>
                attempt.attempted.add(coverIdentity(item)),
              );
            },
          },
          true,
        );
        if (currentRequest()) await page.reread();
      })()
        .catch(() => undefined)
        .finally(() => {
          attempt.flight = undefined;
        });
      return attempt.flight;
    },
    [
      enabled,
      denied,
      selectedId,
      currentRequest,
      page.data,
      page.reread,
      coverRecoveries,
      runtime,
      resource,
      request,
      collectionKey,
      locale,
    ],
  );
  const loadMore = useCallback(async () => {
    if (!enabled || !selectedId || loadingMore || page.isPlaceholderData)
      return;
    setPageError(null);
    if (page.data?.hasMoreLocal) {
      setWindow({ identity, limit: limit + pageSize });
      return;
    }
    if (page.data && !page.data.hasMoreRemote) return;
    setLoadingMore(true);
    const epoch = runtime.getAdmission()?.epoch;
    try {
      await runtime.synchronize(
        {
          ...resource,
          synchronize: async (context) => {
            await synchronizeLibraryPage(context, request, {
              sourceId: selectedId,
              collectionKey,
              locale,
            });
          },
        },
        true,
      );
      if (epoch === runtime.getAdmission()?.epoch && currentRequest()) {
        setWindow({ identity, limit: limit + pageSize });
        await page.reread();
      }
    } catch {
      if (epoch === runtime.getAdmission()?.epoch && currentRequest())
        setPageError(new CacheReadError("unavailable"));
    } finally {
      if (epoch === runtime.getAdmission()?.epoch && currentRequest())
        setLoadingMore(false);
    }
  }, [
    enabled,
    selectedId,
    loadingMore,
    page.isPlaceholderData,
    page.data,
    runtime,
    resource,
    request,
    collectionKey,
    locale,
    identity,
    limit,
    pageSize,
    page.reread,
    currentRequest,
  ]);
  const retryPages = pageError ? loadMore : page.refresh;
  // A failed revalidation cannot attest that saved content is unavailable
  // while either initial read is still pending. A settled local miss also
  // synthesizes a failure; it is not a storage error and must wait for its
  // sibling read. Denials and genuine local read errors remain immediate.
  const restoring =
    directory.isLoading || (!selectedSourceAbsent && page.isLoading);
  const localFailure =
    (!restoring || directory.persistence === "failed"
      ? directory.failure
      : null) ??
    (!selectedSourceAbsent && (!restoring || page.persistence === "failed")
      ? page.failure
      : null);
  const failure =
    (denied
      ? restricts(state.error)
        ? state.error
        : (failures.directory ?? failures.page)
      : null) ??
    (restoring ? null : (failures.directory ?? failures.page)) ??
    (localFailure
      ? localFailure instanceof CacheReadError
        ? localFailure
        : new CacheReadError("unavailable")
      : null) ??
    pageError;
  const retry = useCallback(
    () =>
      denied
        ? refresh()
        : Promise.all([
            ...(failures.directory || directory.failure
              ? [directory.refresh()]
              : []),
            ...(state.error ? [state.refetch()] : []),
            ...(failures.page ||
            pageError ||
            (!selectedSourceAbsent && page.failure)
              ? [page.refresh()]
              : []),
          ]),
    [
      denied,
      refresh,
      failures.directory,
      failures.page,
      directory.refresh,
      directory.failure,
      selectedSourceAbsent,
      page.failure,
      state.error,
      state.refetch,
      pageError,
      page.refresh,
    ],
  );
  return {
    data: {
      sources,
      sourceId: selectedId,
      // The selected page may report a collection total, not the whole source.
      directoryItemCount: denied ? undefined : directorySource?.item_count,
      directoryConfirmsEmpty:
        !denied &&
        hasCompleteDirectory &&
        (!directorySource ||
          (directorySource.item_count === 0 &&
            !directorySource.has_more_items)),
      hasDirectory: !!directory.data,
      hasPage: !!page.data || !selectedId,
      isLoadMoreError: !!pageError,
      isLoading:
        (!sources.length && directory.isLoading) ||
        (!selectedSourceAbsent && page.isLoading),
      isLoadingMore:
        !selectedSourceAbsent &&
        (loadingMore ||
          page.isPlaceholderData ||
          // An admitted empty page remains usable during revalidation.
          (page.refreshStatus === "running" &&
            page.coverage !== "complete" &&
            !page.data?.source?.items.length)),
      isRefreshing:
        directory.refreshStatus === "running" ||
        page.refreshStatus === "running" ||
        state.isFetching,
      hasNextPage: !!(page.data?.hasMoreLocal || page.data?.hasMoreRemote),
      failure,
      stateFailure: state.error,
      availability: page.availability,
      coverage: page.coverage,
    },
    actions: {
      refresh,
      refreshShelf: page.refresh,
      recoverCover,
      loadMore,
      retry,
      retryPages,
      refreshState: state.refetch,
    },
  };
}

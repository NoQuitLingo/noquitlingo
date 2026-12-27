import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { CacheReadError } from "../clientCache/errors";
import { CacheStorageNotStartedError } from "../clientCache/storageDeadline";
import {
  LocalDataError,
  type LocalChange,
  type LocalReadState,
  type LocalResource,
} from "../localData/contracts";
import type { LocalDataRuntime } from "../localData/runtime";
import { localChangeAffectsResource } from "../localData/changes";

type LocalReadFlight = {
  work: Promise<unknown>;
  dirty: boolean;
  change?: LocalChange;
};
const localReads = new WeakMap<object, LocalReadFlight>();

/** All observers of one Query share its native read. Commits arriving during a
 * read queue a fresh pass; cancelling a JS promise cannot cancel native SQL. */
function rereadCommitted<T>(
  owner: object,
  read: () => Promise<T>,
  isCurrent: () => boolean,
  joinedRead: boolean,
  change?: LocalChange,
): Promise<T> {
  const shared = localReads.get(owner);
  if (shared) {
    if (!change || shared.change !== change) shared.dirty = true;
    shared.change = change;
    return shared.work as Promise<T>;
  }
  const flight: LocalReadFlight = {
    work: Promise.resolve(),
    dirty: false,
    change,
  };
  localReads.set(owner, flight);
  const work = (async () => {
    let result: T;
    do {
      if (!isCurrent()) throw new LocalDataError("retired");
      flight.dirty = false;
      result = await read();
      // A read started before this notification may have captured older rows.
      // Joining it alone cannot attest that this commit has been observed.
      if (joinedRead) flight.dirty = true;
      joinedRead = false;
    } while (flight.dirty);
    if (!isCurrent()) throw new LocalDataError("retired");
    return result;
  })().finally(() => {
    if (localReads.get(owner) === flight) localReads.delete(owner);
  });
  flight.work = work;
  return work;
}

/** Query observes local committed data. Remote synchronization never pauses a
 * database query, replaces a usable result with an error, or owns pagination. */
export function useLocalDataResource<T>({
  runtime,
  resource,
  queryClient,
  enabled = true,
  synchronize = true,
  viewOwner,
  continuityKey,
}: {
  runtime: LocalDataRuntime;
  resource: LocalResource<T>;
  queryClient?: QueryClient;
  enabled?: boolean;
  /** false is local-only. "if-missing" waits for a successful local read and
   * starts the existing sync owner only when there is no usable saved value. */
  synchronize?: boolean | "if-missing";
  /** Isolate a view that can read a private, non-persistable response. */
  viewOwner?: string;
  /** Retain an admitted display while only its local window grows. Semantic
   * selection/filter changes must use a different key; scope/epoch are fenced. */
  continuityKey?: string;
}) {
  // Background preparation publishes status for many unrelated resources.
  // Only this resource's status or admission can change its visible state;
  // committed data is observed separately through the Query reread below.
  const runtimeSnapshot = useSyncExternalStore(
    useCallback((listener) => runtime.subscribe(listener), [runtime]),
    useCallback(() => {
      const current = runtime.getAdmission();
      if (!current) return "unbound";
      const refresh = runtime.refreshState(resource.id);
      return JSON.stringify([
        current.scope,
        current.epoch,
        refresh,
        refresh === "deferred" && runtime.canSynchronize(),
      ]);
    }, [runtime, resource.id]),
    () => "unbound",
  );
  const admission = runtime.getAdmission();
  const scope = admission?.scope ?? null,
    epoch = admission?.epoch ?? 0;
  const client = useQueryClient(queryClient);
  const [synchronizing, setSynchronizing] = useState(false);
  const savedKey = useMemo(
    () => [
      "local-data",
      scope,
      epoch,
      resource.feature,
      resource.queryKey ?? resource.id,
    ],
    [scope, epoch, resource.feature, resource.queryKey, resource.id],
  );
  const isCurrent = useCallback(() => {
    const current = runtime.getAdmission();
    return current?.scope === scope && current.epoch === epoch;
  }, [runtime, scope, epoch]);
  // A saved-only warmup can seed the first paint, but it must never own a
  // reread of the transient window held by the foreground resource (or vice versa).
  const queryKey = useMemo(
    () => (viewOwner ? [...savedKey, viewOwner] : savedKey),
    [savedKey, viewOwner],
  );
  const query = useQuery(
    {
      queryKey,
      ...(viewOwner
        ? {
            gcTime: 0,
            initialData: () => {
              const saved = client.getQueryState<{
                data?: T;
                complete: boolean;
              }>(savedKey);
              return saved?.status === "success" ? saved.data : undefined;
            },
          }
        : {}),
      queryFn: async () => {
        if (!isCurrent()) throw new LocalDataError("retired");
        const context = await runtime.context();
        if (context.scope !== scope || !isCurrent())
          throw new LocalDataError("retired");
        return resource.read(context);
      },
      enabled: enabled && Boolean(scope),
      networkMode: "always",
      // A busy native queue can reject a read before any SQL starts. Keep the
      // initial result pending through bounded retries, rather than briefly
      // declaring saved data unavailable. Never retry real read/access errors
      // or allow an old account's retry to acquire the next account's context.
      retry: (failures, error) =>
        failures < 2 &&
        isCurrent() &&
        error instanceof CacheStorageNotStartedError,
      retryDelay: (attempt) => 250 * (attempt + 1),
      staleTime: 0,
      meta: { localDataContinuityKey: continuityKey },
      placeholderData: (previous, previousQuery) => {
        const previousKey = previousQuery?.queryKey;
        const error = previousQuery?.state.error;
        if (
          continuityKey === undefined ||
          !enabled ||
          !scope ||
          previous?.data === undefined ||
          previousKey?.[0] !== "local-data" ||
          previousKey[1] !== scope ||
          previousKey[2] !== epoch ||
          previousKey[3] !== resource.feature ||
          previousQuery?.meta?.localDataContinuityKey !== continuityKey ||
          (error instanceof LocalDataError && error.code === "restricted")
        )
          return undefined;
        return previous;
      },
    },
    queryClient,
  );
  const shouldSynchronize =
    synchronize === "if-missing"
      ? query.isFetchedAfterMount &&
        query.isSuccess &&
        query.data.data === undefined
      : synchronize;
  const resumeDeferred =
    shouldSynchronize &&
    runtime.canSynchronize() &&
    runtime.refreshState(resource.id) === "deferred";
  const refetch = query.refetch;
  const reread = useCallback(
    (change?: LocalChange) => {
      const owner = client.getQueryCache().find({ queryKey, exact: true });
      if (!isCurrent()) return Promise.reject(new LocalDataError("retired"));
      return rereadCommitted(
        owner ?? queryKey,
        () => refetch({ cancelRefetch: false }),
        isCurrent,
        owner?.state.fetchStatus === "fetching",
        change,
      );
    },
    [client, queryKey, refetch, isCurrent],
  );
  useEffect(
    () =>
      runtime.subscribe((change) => {
        if (change?.kind === "commit") {
          if (
            !enabled ||
            change.scope !== scope ||
            !localChangeAffectsResource(resource, change) ||
            resource.shouldReread?.(change) === false
          )
            return;
          void reread(change).catch(() => undefined);
        }
      }),
    [runtime, resource, reread, enabled, scope],
  );
  useEffect(() => {
    if (!enabled || !scope || !shouldSynchronize) {
      setSynchronizing(false);
      return;
    }
    let current = true;
    const admittedWork = runtime.canSynchronize();
    setSynchronizing(admittedWork);
    void runtime
      .synchronize(resource)
      .catch(() => undefined)
      .finally(() => {
        if (current && admittedWork) setSynchronizing(false);
      });
    return () => {
      current = false;
    };
  }, [runtime, resource, enabled, scope, epoch, shouldSynchronize]);
  useEffect(() => {
    // A mounted read deferred at login or offline should resume as soon as its
    // source is reachable, without waiting for focus or background preparation.
    if (enabled && resumeDeferred && isCurrent())
      void runtime.synchronize(resource).catch(() => undefined);
  }, [runtime, resource, enabled, resumeDeferred, isCurrent]);
  const refresh = useCallback(async () => {
    // A retained callback must not acquire the next account's data before its
    // post-sync reread discovers that the original admission has retired.
    if (!isCurrent()) throw new LocalDataError("retired");
    // Keep committed data visible and report an explicit refresh failure in
    // the returned outcome. A successful local reread is not remote success.
    let failure: Error | undefined;
    await runtime.synchronize(resource, true).catch((error: unknown) => {
      failure =
        error instanceof CacheReadError || error instanceof LocalDataError
          ? error
          : new CacheReadError("unavailable");
    });
    const result = await reread();
    const refreshFailure =
      failure ??
      (result.isSuccess && result.data.data === undefined
        ? new CacheReadError("unavailable")
        : undefined);
    return refreshFailure
      ? {
          ...result,
          error: refreshFailure,
          isError: true,
          isSuccess: false,
          status: "error" as const,
        }
      : result;
  }, [runtime, resource, reread, isCurrent]);
  const revalidate = useCallback(async () => {
    if (!isCurrent()) throw new LocalDataError("retired");
    await runtime.synchronize(resource).catch(() => undefined);
    return reread();
  }, [runtime, resource, reread, isCurrent]);
  const restricted =
    query.error instanceof LocalDataError && query.error.code === "restricted";
  const state: LocalReadState<T> = useMemo(
    () => ({
      data: enabled && scope && !restricted ? query.data?.data : undefined,
      availability:
        !scope || restricted
          ? "restricted"
          : query.data?.data === undefined
            ? "missing"
            : query.data.complete
              ? "ready"
              : "partial",
      refresh: runtime.refreshState(resource.id),
      persistence: query.error
        ? "failed"
        : query.data
          ? "committed"
          : "pending",
      coverage: query.data?.complete ? "complete" : "partial",
    }),
    [
      enabled,
      scope,
      restricted,
      query.data,
      query.error,
      runtime,
      resource.id,
      runtimeSnapshot,
    ],
  );
  // Keep missing data pending until acquisition and the resulting local reread
  // settle. A queue admission error can recover through that same reread.
  const pending =
    query.isPending ||
    query.isFetching ||
    synchronizing ||
    state.refresh === "running" ||
    resumeDeferred;
  const readError =
    enabled &&
    state.data === undefined &&
    pending &&
    query.error instanceof CacheStorageNotStartedError
      ? null
      : query.error;
  const isLoading =
    enabled && (!scope || (state.data === undefined && !readError && pending));
  const failure = useMemo(
    () =>
      readError ??
      (enabled && scope && state.data === undefined && !isLoading
        ? new CacheReadError("unavailable")
        : null),
    [readError, enabled, scope, state.data, isLoading],
  );
  return {
    ...state,
    refreshStatus: state.refresh,
    isLoading,
    // A retained page can render during this work, but absence in it is not final.
    isSettling: enabled && (!scope || pending),
    isPlaceholderData: query.isPlaceholderData,
    failure,
    refresh,
    revalidate,
    reread,
  };
}

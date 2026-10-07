import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useSyncExternalStore,
} from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { CacheReadError } from "../clientCache/errors";
import {
  LocalDataError,
  type LocalReadState,
  type LocalResource,
} from "../localData/contracts";
import type { LocalDataRuntime } from "../localData/runtime";

/** Query observes local committed data. Remote synchronization never pauses a
 * database query, replaces a usable result with an error, or owns pagination. */
export function useLocalDataResource<T>({
  runtime,
  resource,
  queryClient,
  enabled = true,
}: {
  runtime: LocalDataRuntime;
  resource: LocalResource<T>;
  queryClient?: QueryClient;
  enabled?: boolean;
}) {
  const [revision, changed] = useReducer((value: number) => value + 1, 0);
  useSyncExternalStore(
    useCallback((listener) => runtime.subscribe(listener), [runtime]),
    useCallback(() => {
      const current = runtime.getAdmission();
      return current ? `${current.scope}:${current.epoch}` : "unbound";
    }, [runtime]),
    () => "unbound",
  );
  const admission = runtime.getAdmission();
  const scope = admission?.scope ?? null,
    epoch = admission?.epoch ?? 0;
  const query = useQuery(
    {
      queryKey: [
        "local-data",
        scope,
        epoch,
        resource.feature,
        resource.queryKey ?? resource.id,
      ],
      queryFn: async () => resource.read(await runtime.context()),
      enabled: enabled && Boolean(scope),
      networkMode: "always",
      retry: false,
      staleTime: 0,
    },
    queryClient,
  );
  const refetch = query.refetch;
  useEffect(
    () =>
      runtime.subscribe((change) => {
        if (
          !change ||
          change.kind !== "commit" ||
          !change.collections.length ||
          change.collections.some((collection) =>
            resource.collections.includes(collection),
          )
        ) {
          changed();
          if (change?.kind === "commit") void refetch();
        }
      }),
    [runtime, resource.id, resource.queryKey, resource.collections, refetch],
  );
  useEffect(() => {
    if (!enabled || !scope) return;
    void runtime.synchronize(resource).catch(() => undefined);
  }, [runtime, resource, enabled, scope, epoch]);
  const refresh = useCallback(async () => {
    // Keep committed data visible and report an explicit refresh failure in
    // the returned outcome. A successful local reread is not remote success.
    let failure: Error | undefined;
    await runtime.synchronize(resource, true).catch((error: unknown) => {
      failure =
        error instanceof CacheReadError || error instanceof LocalDataError
          ? error
          : new CacheReadError("unavailable");
    });
    const result = await refetch();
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
  }, [runtime, resource, refetch]);
  const revalidate = useCallback(async () => {
    await runtime.synchronize(resource).catch(() => undefined);
    return refetch();
  }, [runtime, resource, refetch]);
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
      revision,
    ],
  );
  // Query can successfully read an envelope without a business value. A commit
  // starts another local read, but remote synchronization may finish before that
  // read publishes. Keep unknown data pending through that publication gap;
  // usable partial/empty/retained values never wait for background work.
  const isLoading =
    enabled &&
    (!scope ||
      (state.data === undefined &&
        !query.error &&
        (query.isPending || query.isFetching || state.refresh === "running")));
  const failure = useMemo(
    () =>
      query.error ??
      (enabled && scope && state.data === undefined && !isLoading
        ? new CacheReadError("unavailable")
        : null),
    [query.error, enabled, scope, state.data, isLoading],
  );
  return {
    ...state,
    refreshStatus: state.refresh,
    isLoading,
    failure,
    refresh,
    revalidate,
    reread: refetch,
  };
}

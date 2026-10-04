import { useCallback, useEffect, useMemo, useReducer, useSyncExternalStore } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { LocalReadState, LocalResource } from "../localData/contracts";
import type { LocalDataRuntime } from "../localData/runtime";

/** Query observes local committed data. Remote synchronization never pauses a
 * database query, replaces a usable result with an error, or owns pagination. */
export function useLocalDataResource<T>({ runtime, resource, queryClient, enabled = true }: {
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
  const scope = admission?.scope ?? null, epoch = admission?.epoch ?? 0;
  const query = useQuery({
    queryKey: ["local-data", scope, epoch, resource.feature, resource.queryKey ?? resource.id],
    queryFn: async () => resource.read(await runtime.context()),
    enabled: enabled && Boolean(scope),
    networkMode: "always", retry: false, staleTime: 0,
  }, queryClient);
  const refetch = query.refetch;
  useEffect(() => runtime.subscribe((change) => {
    if (!change || change.kind !== "commit" || !change.collections.length || change.collections.some((collection) => resource.collections.includes(collection))) {
      changed();
      if (change?.kind === "commit") void refetch();
    }
  }), [runtime, resource.id, resource.queryKey, resource.collections, refetch]);
  useEffect(() => {
    if (!enabled || !scope) return;
    void runtime.synchronize(resource).catch(() => undefined);
  }, [runtime, resource, enabled, scope, epoch]);
  const refresh = useCallback(async () => {
    await runtime.synchronize(resource, true);
    return refetch();
  }, [runtime, resource, refetch]);
  const state: LocalReadState<T> = useMemo(() => ({
    data: enabled && scope ? query.data?.data : undefined,
    availability: !scope ? "restricted" : query.data?.data === undefined ? "missing" : query.data.complete ? "ready" : "partial",
    refresh: runtime.refreshState(resource.id),
    persistence: query.error ? "failed" : query.data ? "committed" : "pending",
    coverage: query.data?.complete ? "complete" : "partial",
  }), [enabled, scope, query.data, query.error, runtime, resource.id, revision]);
  return { ...state, refreshStatus: state.refresh, isLoading: enabled && (!scope || query.isLoading), failure: query.error, refresh, reread: refetch };
}

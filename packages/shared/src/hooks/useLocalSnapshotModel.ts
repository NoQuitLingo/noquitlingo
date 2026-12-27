import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { CacheResource } from "../clientCache/types";
import { createCacheKey } from "../clientCache/identity";
import { CacheReadError } from "../clientCache/errors";
import { snapshotLocalResource } from "../localData/snapshot";
import { getLocalDataRuntime } from "../localData/runtime";
import { useLocalDataResource } from "./useLocalDataResource";
import type { LocalResource } from "../localData/contracts";

export function useLocalSnapshotModel<T>(
  feature: string,
  cache: ClientReadCache,
  source: CacheResource<T>,
  enabled = true,
  queryClient?: QueryClient,
) {
  const runtime = getLocalDataRuntime(cache);
  if (!runtime) throw new Error("Local data unavailable");
  const key = createCacheKey(source);
  const resource = useMemo(
    () => snapshotLocalResource(feature, source),
    [feature, key],
  );
  return useLocalResourceModel(cache, resource, enabled, queryClient);
}
export function useLocalSnapshotQuery<T>({
  feature,
  cache,
  resource,
  enabled = true,
  queryClient,
}: {
  feature: string;
  cache: ClientReadCache;
  resource: CacheResource<T>;
  enabled?: boolean;
  queryClient?: QueryClient;
}) {
  const model = useLocalSnapshotModel(
    feature,
    cache,
    resource,
    enabled,
    queryClient,
  );
  const refresh = model.actions.refresh;
  const refreshRef = useRef(refresh);
  useLayoutEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);
  const refetch = useCallback(async () => {
    const result = await refreshRef.current();
    return {
      data: result.data?.data,
      ...(result.isError ? { isError: true, error: result.error } : {}),
    };
  }, []);
  return {
    data: model.data.value,
    error: model.data.error,
    isError: !!model.data.error,
    isLoading: model.data.isLoading,
    isFetching: model.data.isRefreshing,
    isPaused: false,
    refetch,
    revalidate: model.actions.revalidate,
  };
}
export function useLocalResourceModel<T>(
  cache: ClientReadCache,
  resource: LocalResource<T>,
  enabled = true,
  queryClient?: QueryClient,
  {
    synchronize = true,
    viewOwner,
    continuityKey,
  }: { synchronize?: boolean; viewOwner?: string; continuityKey?: string } = {},
) {
  const runtime = getLocalDataRuntime(cache);
  if (!runtime) throw new Error("Local data unavailable");
  const local = useLocalDataResource({
    runtime,
    resource,
    enabled,
    queryClient,
    synchronize,
    viewOwner,
    continuityKey,
  });
  // A failed refresh can coexist with usable saved data. Keep its error stable
  // across unrelated redraws so consumers report one failure, not every render.
  const error = useMemo(
    () =>
      local.failure ??
      (enabled && !local.isLoading && local.refreshStatus === "failed"
        ? new CacheReadError("unavailable")
        : null),
    [local.failure, enabled, local.isLoading, local.refreshStatus],
  );
  return {
    data: {
      value: local.data,
      error,
      isLoading: local.isLoading,
      isSettling: local.isSettling,
      isRefreshing: enabled && local.refreshStatus === "running",
      isDeferred: enabled && local.refreshStatus === "deferred",
      availability: local.availability,
      coverage: local.coverage,
    },
    actions: { refresh: local.refresh, revalidate: local.revalidate },
  };
}

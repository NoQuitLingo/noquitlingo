import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { CacheReadError } from "../clientCache/errors";
import { getLocalDataRuntime } from "../localData/runtime";
import {
  getPodcastSubscriptionDenial,
  podcastSubscriptionsLocalResource,
} from "../localData/features/podcast";
import { useLocalDataResource } from "./useLocalDataResource";

export function usePodcastSubscriptionsReadModel({
  cache,
  request,
  enabled = true,
  synchronize,
  queryClient,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  enabled?: boolean;
  synchronize?: boolean;
  queryClient?: QueryClient;
}) {
  const runtime = getLocalDataRuntime(cache);
  if (!runtime) throw new Error("Local data unavailable");
  const resource = useMemo(
    () => podcastSubscriptionsLocalResource(request, runtime),
    [request, runtime],
  );
  const local = useLocalDataResource({
    runtime,
    resource,
    enabled,
    synchronize,
    queryClient,
  });
  const denial = useSyncExternalStore(
    useCallback((listener) => runtime.subscribe(listener), [runtime]),
    useCallback(
      () => (enabled ? getPodcastSubscriptionDenial(runtime) : null),
      [enabled, runtime],
    ),
    () => null,
  );
  // Retained data can coexist with a failed refresh. Preserve that failure's
  // identity so effect-based feedback is not replayed by unrelated renders.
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
      value: denial ? undefined : local.data,
      error: denial ?? error,
      isLoading: !denial && local.isLoading,
      isRefreshing: enabled && local.refreshStatus === "running",
      availability: denial ? ("restricted" as const) : local.availability,
      coverage: denial ? ("partial" as const) : local.coverage,
    },
    actions: { refresh: local.refresh, revalidate: local.refresh },
  };
}

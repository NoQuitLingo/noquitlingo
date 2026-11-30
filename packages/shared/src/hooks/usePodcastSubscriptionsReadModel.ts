import { useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { CacheReadError } from "../clientCache/errors";
import { getLocalDataRuntime } from "../localData/runtime";
import { podcastSubscriptionsLocalResource } from "../localData/features/podcast";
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
    () => podcastSubscriptionsLocalResource(request),
    [request],
  );
  const local = useLocalDataResource({
    runtime,
    resource,
    enabled,
    synchronize,
    queryClient,
  });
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
      value: local.data,
      error,
      isLoading: local.isLoading,
      isRefreshing: enabled && local.refreshStatus === "running",
      availability: local.availability,
      coverage: local.coverage,
    },
    actions: { refresh: local.refresh, revalidate: local.refresh },
  };
}

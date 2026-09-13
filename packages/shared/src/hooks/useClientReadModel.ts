import { useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import type { CacheResource } from "../clientCache/types";
import { useClientReadQuery } from "./useClientReadQuery";

/** View-model shape adapter only. Query owns admission, refresh, withdrawal and
 * active snapshots; there is no second read lifecycle or response store here. */
export function useClientReadModel<T>(
  cache: ClientReadCache,
  resource: CacheResource<T>,
  enabled = true,
  queryClient?: QueryClient,
) {
  const query = useClientReadQuery({
    cache,
    resource,
    enabled,
    queryClient,
    queryKey: ["client-read-model"],
  });
  const error = useMemo(
    () =>
      !query.error
        ? null
        : query.error instanceof CacheReadError
          ? query.error
          : new CacheReadError("unavailable"),
    [query.error],
  );
  return {
    data: {
      value: query.data,
      cacheResult: query.cacheResult,
      error,
      isLoading: query.isLoading,
      isRefreshing: query.isFetching,
    },
    actions: { refresh: query.refetch, revalidate: query.revalidate },
  };
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCacheAdmission } from "./useCacheAdmission";
import {
  useQuery,
  useQueryClient,
  type QueryKey,
  type QueryClient,
} from "@tanstack/react-query";
import { clientReadQueryMeta } from "./clientReadQueryLifecycle";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createCacheKey } from "../clientCache/identity";
import { CacheReadError } from "../clientCache/errors";
import {
  CLIENT_CACHE_LIMITS,
  getCacheDisplayMs,
} from "../clientCache/policies";
import type { CacheReadResult, CacheResource } from "../clientCache/types";

type Snapshot<T> = {
  result: CacheReadResult<T> | null;
  error?: CacheReadError;
};

/** React Query owns live observations; the domain cache owns durable data/age. */
export function useClientReadQuery<T>({
  cache,
  resource,
  queryKey,
  enabled = true,
  queryClient,
  onReadSettled,
}: {
  cache: ClientReadCache;
  resource: CacheResource<T>;
  queryKey: QueryKey;
  enabled?: boolean;
  queryClient?: QueryClient;
  /** Settles this consumer only; never cancels a shared cache flight. */
  onReadSettled?: () => void;
}) {
  const client = useQueryClient(queryClient);
  const admission = useCacheAdmission(cache);
  const { scope, epoch } = admission;
  const identity = JSON.stringify([
    ...queryKey,
    scope,
    epoch,
    createCacheKey(resource),
  ]);
  const key = useMemo<QueryKey>(
    () => JSON.parse(identity) as QueryKey,
    [identity],
  );
  const denialRef = useRef<string | null>(null);
  const [deniedIdentity, setDeniedIdentity] = useState<string | null>(null);
  const forceRef = useRef(false);
  useEffect(() => {
    denialRef.current = null;
    setDeniedIdentity(null);
  }, [identity]);
  const query = useQuery<Snapshot<T>, Error>(
    {
      queryKey: key,
      meta: clientReadQueryMeta(scope, resource.domain, "single"),
      enabled: enabled && Boolean(scope) && deniedIdentity !== identity,
      // Disk restoration must run even when native connectivity says offline.
      // Only these explicitly cache-backed reads opt out of network pausing.
      networkMode: "always",
      retry: false,
      // Publishing/restoring a Query snapshot is not backend validation. Its
      // freshness deadline belongs to the admitted entity, including after an
      // observer unmount cancels validation and a later observer reuses it.
      staleTime: (query) => {
        const result = query.state.data?.result;
        if (result?.stale) return 0;
        const freshMs = CLIENT_CACHE_LIMITS.domains[resource.domain].freshMs;
        return result
          ? Math.max(0, result.updatedAt + freshMs - query.state.dataUpdatedAt)
          : freshMs;
      },
      queryFn: async ({ signal }) => {
        const force = forceRef.current;
        forceRef.current = false;
        // Capture this invocation's callback/resource, not a later render's.
        const readSettled = onReadSettled;
        try {
          const result = await cache.read(resource, {
            signal,
            force,
            onCached: (cached) => {
              if (!signal.aborted && cache.getAdmission() === admission) {
                client.setQueryData<Snapshot<T>>(key, (latest) =>
                  latest?.result && latest.result.updatedAt > cached.updatedAt
                    ? latest
                    : { result: cached },
                );
              }
            },
          });
          return { result };
        } finally {
          readSettled?.();
        }
      },
    },
    client,
  );

  useEffect(
    () =>
      cache.subscribe((change) => {
        if (change.scope !== scope || !scope || change.kind === "scope") return;
        if (change.domains && !change.domains.includes(resource.domain)) return;
        if (change.kind === "denied") {
          denialRef.current = identity;
          setDeniedIdentity(identity);
          // Cancel without reverting, then remove already published protected data.
          void client.cancelQueries(
            { queryKey: key, exact: true },
            { revert: false },
          );
          client.setQueryData<Snapshot<T>>(key, {
            result: null,
            error: new CacheReadError(change.reason ?? "unavailable"),
          });
        } else if (denialRef.current !== identity) {
          // A follow-on invalidation from a denial must not create a retry loop.
          // Retain only for explicit non-destructive refreshes, never cache clears.
          const filters = { queryKey: key, exact: true };
          if (change.mode === "refresh") {
            // Also cancel a cold in-flight read: invalidateQueries alone joins
            // pending queries whose data is still undefined, even after the cache
            // owner has fenced their flight.
            void client.cancelQueries(filters, { revert: false });
            void client.invalidateQueries(filters);
          } else {
            void client.resetQueries(filters);
          }
        }
      }),
    [cache, client, identity, key, scope, resource.domain],
  );

  const result = query.data?.result;
  // Cache age gates a new observer, not an already admitted active view. Keep
  // Query as the only snapshot owner; this ref records admission, not data.
  const admittedIdentity = useRef<string | null>(null);
  if (!result || admittedIdentity.current !== identity)
    admittedIdentity.current = null;
  if (
    result &&
    (result.retained ||
      result.updatedAt + getCacheDisplayMs(resource) > Date.now())
  )
    admittedIdentity.current = identity;
  const usable = Boolean(result && admittedIdentity.current === identity);

  const revalidate = useCallback(async () => {
    if (!enabled || !scope || denialRef.current === identity) return;
    await query.refetch();
  }, [enabled, scope, identity, query.refetch]);

  const refetch = useCallback(
    (options?: Parameters<typeof query.refetch>[0]) => {
      denialRef.current = null;
      setDeniedIdentity(null);
      forceRef.current = true;
      return query.refetch(options);
    },
    [query.refetch],
  );
  const refreshError = useMemo(
    () => (result?.refreshFailed ? new CacheReadError("unavailable") : null),
    [result?.refreshFailed],
  );
  const error = query.data?.error ?? query.error ?? refreshError;
  return {
    ...query,
    data: usable ? result?.data : undefined,
    error,
    isError: Boolean(error),
    isLoading:
      enabled &&
      !usable &&
      !error &&
      (!scope || query.isPending || query.isFetching),
    cacheResult: usable ? result : undefined,
    refetch,
    revalidate,
  };
}

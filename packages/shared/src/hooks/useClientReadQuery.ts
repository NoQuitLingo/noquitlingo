import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
import { CLIENT_CACHE_LIMITS } from "../clientCache/policies";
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
  retainDataOnInvalidate = false,
  queryClient,
}: {
  cache: ClientReadCache;
  resource: CacheResource<T>;
  queryKey: QueryKey;
  enabled?: boolean;
  /** Keep usable data for this exact identity visible during mutation refresh. */
  retainDataOnInvalidate?: boolean;
  queryClient?: QueryClient;
}) {
  const client = useQueryClient(queryClient);
  const subscribeScope = useCallback(
    (listener: () => void) => cache.subscribe(listener),
    [cache],
  );
  const scope = useSyncExternalStore(
    subscribeScope,
    () => cache.getScope(),
    () => null,
  );
  const identity = JSON.stringify([scope, createCacheKey(resource), queryKey]);
  // Keep resource closures current without subscribing again on every render.
  const resourceRef = useRef(resource);
  resourceRef.current = resource;
  const keyRef = useRef<{ identity: string; key: QueryKey }>({
    identity,
    key: [...queryKey, scope, createCacheKey(resource)],
  });
  if (keyRef.current.identity !== identity) {
    keyRef.current = {
      identity,
      key: [...queryKey, scope, createCacheKey(resource)],
    };
  }
  const key = keyRef.current.key;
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
      staleTime: CLIENT_CACHE_LIMITS.domains[resource.domain].freshMs,
      queryFn: async ({ signal }) => {
        const force = forceRef.current;
        forceRef.current = false;
        const result = await cache.read(resourceRef.current, {
          signal,
          force,
          onCached: (cached) => {
            if (!signal.aborted && cache.getScope() === scope) {
              client.setQueryData<Snapshot<T>>(key, { result: cached });
            }
          },
        });
        return { result };
      },
    },
    client,
  );

  useEffect(
    () =>
      cache.subscribe((change) => {
        if (change.scope !== scope || !scope || change.kind === "scope") return;
        if (
          change.domains &&
          !change.domains.includes(resourceRef.current.domain)
        )
          return;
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
          // Most read models withdraw stale projections after a mutation. Screens
          // that explicitly retain same-identity data can refresh in place instead;
          // identity changes and denials still remove their visible data.
          if (retainDataOnInvalidate) {
            void client.invalidateQueries({ queryKey: key, exact: true });
          } else {
            void client.resetQueries({ queryKey: key, exact: true });
          }
        }
      }),
    [cache, client, identity, key, retainDataOnInvalidate, scope],
  );

  const result = query.data?.result;
  const displayUntil = result
    ? result.updatedAt + CLIENT_CACHE_LIMITS.domains[resource.domain].displayMs
    : null;
  useEffect(() => {
    if (!displayUntil) return;
    const timer = setTimeout(
      () => {
        client.setQueryData<Snapshot<T>>(key, (latest) => {
          if (latest?.result?.updatedAt !== result?.updatedAt) return latest;
          return { result: null, error: new CacheReadError("unavailable") };
        });
      },
      Math.max(0, displayUntil - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [client, displayUntil, key, result?.updatedAt]);

  const refetch = useCallback(
    (options?: Parameters<typeof query.refetch>[0]) => {
      denialRef.current = null;
      setDeniedIdentity(null);
      forceRef.current = true;
      return query.refetch(options);
    },
    [query.refetch],
  );
  const usable = Boolean(displayUntil && displayUntil > Date.now());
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
    isLoading: enabled && !error && (!scope || query.isPending),
    cacheResult: usable ? result : undefined,
    refetch,
  };
}

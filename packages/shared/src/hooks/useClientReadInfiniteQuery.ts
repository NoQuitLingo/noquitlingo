import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
  type QueryKey,
  type QueryClient,
} from "@tanstack/react-query";
import { clientReadQueryMeta } from "./clientReadQueryLifecycle";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { createCacheKey } from "../clientCache/identity";
import { CacheReadError } from "../clientCache/errors";
import { CLIENT_CACHE_LIMITS } from "../clientCache/policies";
import type { CacheReadResult, CacheResource } from "../clientCache/types";

interface Page<T> {
  result: CacheReadResult<T>;
  /** Live-only fence, including when persistence is unavailable/no-store. */
  lineage: number;
}
interface PageParam<P> {
  value: P;
  index: number;
  revision?: number;
  lineage?: number;
}
let nextLineage = 0;
const samePayload = <T>(left: T, right: T) =>
  JSON.stringify(left) === JSON.stringify(right);

/** Query owns sequential refresh, cancellation and live pages. The domain cache
 * owns only the finite persisted prefix. Publish each eligible page immediately;
 * never wait for all loaded pages to refresh before showing a changed head. */
export function useClientReadInfiniteQuery<T, P>({
  cache,
  resource,
  queryKey,
  initialPageParam,
  getNextPageParam,
  getPageIdentity,
  enabled = true,
  queryClient,
}: {
  cache: ClientReadCache;
  resource: (page: {
    pageParam: P;
    index: number;
    revision?: number;
  }) => CacheResource<T>;
  queryKey: QueryKey;
  initialPageParam: P;
  getNextPageParam: (last: T, pages: T[]) => P | undefined;
  /** Ordered membership/offset identity when non-membership fields change often. */
  getPageIdentity?: (page: T) => unknown;
  enabled?: boolean;
  queryClient?: QueryClient;
}) {
  type Pages = InfiniteData<Page<T>, PageParam<P>>;
  const client = useQueryClient(queryClient);
  const subscribe = useCallback(
    (listener: () => void) => cache.subscribe(listener),
    [cache],
  );
  const scope = useSyncExternalStore(
    subscribe,
    () => cache.getScope(),
    () => null,
  );
  const headResource = resource({ pageParam: initialPageParam, index: 0 });
  const domain = headResource.domain;
  const identity = JSON.stringify([
    ...queryKey,
    scope,
    createCacheKey(headResource),
  ]);
  const key: QueryKey = useMemo(
    () => JSON.parse(identity) as QueryKey,
    [identity],
  );
  const current = useRef({ resource, getNextPageParam, getPageIdentity });
  useEffect(() => {
    current.current = { resource, getNextPageParam, getPageIdentity };
  });
  const lifecycle = useRef(0);
  const refreshingSnapshot = useRef(false);
  const denied = useRef<string | null>(null);
  const [failure, setFailure] = useState<{
    identity: string;
    error: CacheReadError;
  } | null>(null);
  const force = useRef<{ identity: string } | null>(null);
  useEffect(() => {
    denied.current = null;
    refreshingSnapshot.current = false;
    setFailure(null);
  }, [identity]);
  const displayMs = CLIENT_CACHE_LIMITS.domains[domain].displayMs;
  const query = useInfiniteQuery<Page<T>, Error, Pages, QueryKey, PageParam<P>>(
    {
      queryKey: key,
      meta: clientReadQueryMeta(scope, domain, "infinite"),
      enabled:
        enabled &&
        Boolean(scope) &&
        !(
          failure?.identity === identity &&
          ["unauthorized", "forbidden", "not-found"].includes(
            failure.error.code,
          )
        ),
      networkMode: "always",
      retry: false,
      staleTime: CLIENT_CACHE_LIMITS.domains[domain].freshMs,
      initialPageParam: { value: initialPageParam, index: 0 },
      getNextPageParam: (last, pages) => {
        if (
          pages.some((page) => page.result.updatedAt + displayMs <= Date.now())
        )
          return undefined;
        const value = current.current.getNextPageParam(
          last.result.data,
          pages.map((page) => page.result.data),
        );
        return value === undefined
          ? undefined
          : {
              value,
              index: pages.length,
              // During a refresh, the visible tail can still be an old snapshot.
              // Never lend it the new head's durable revision for a later write.
              revision:
                last.result.pageRevision === pages[0].result.pageRevision
                  ? last.result.pageRevision
                  : undefined,
              lineage: pages[0].lineage,
            };
      },
      queryFn: async ({ pageParam: param, signal }) => {
        const epoch = lifecycle.current;
        const retainSnapshot = refreshingSnapshot.current;
        const samePage = (left: T, right: T) => {
          const identify = current.current.getPageIdentity;
          return samePayload(
            identify ? identify(left) : left,
            identify ? identify(right) : right,
          );
        };
        const canPublish = () =>
          !signal.aborted &&
          epoch === lifecycle.current &&
          cache.getScope() === scope;
        const publish = (result: CacheReadResult<T>): Page<T> => {
          if (!canPublish())
            throw new CacheReadError("obsolete", "page-publish");
          const previous = client.getQueryData<Pages>(key)?.pages[0];
          const lineage =
            param.index === 0
              ? previous &&
                (previous.result.pageRevision === result.pageRevision ||
                  retainSnapshot ||
                  current.current.getPageIdentity) &&
                samePage(previous.result.data, result.data)
                ? previous.lineage
                : ++nextLineage
              : param.lineage!;
          const page = { result, lineage };
          client.setQueryData<Pages>(key, (latest) => {
            if (param.index === 0) {
              return latest?.pages[0]?.lineage === lineage
                ? {
                    pages: [page, ...latest.pages.slice(1)],
                    pageParams: [param, ...latest.pageParams.slice(1)],
                  }
                : { pages: [page], pageParams: [param] };
            }
            // No holes, and no old tail can be attached to a new first page.
            if (
              !latest ||
              latest.pages.length < param.index ||
              latest.pages[0].lineage !== lineage
            )
              return latest;
            const old = latest.pages[param.index];
            const keepTail = old && samePage(old.result.data, result.data);
            return {
              pages: [
                ...latest.pages.slice(0, param.index),
                page,
                ...(keepTail ? latest.pages.slice(param.index + 1) : []),
              ],
              pageParams: [
                ...latest.pageParams.slice(0, param.index),
                param,
                ...(keepTail ? latest.pageParams.slice(param.index + 1) : []),
              ],
            };
          });
          if (!result.refreshFailed) setFailure(null);
          return page;
        };
        const result = await cache.read(
          current.current.resource({
            pageParam: param.value,
            index: param.index,
            revision: param.revision,
          }),
          {
            signal,
            force: force.current?.identity === identity,
            onCached: publish,
          },
        );
        const published = publish(result);
        if (param.index === 0) refreshingSnapshot.current = false;
        return published;
      },
    },
    client,
  );

  useEffect(
    () =>
      cache.subscribe((change) => {
        if (
          !scope ||
          change.scope !== scope ||
          change.kind === "scope" ||
          (change.domains && !change.domains.includes(domain))
        )
          return;
        lifecycle.current++;
        refreshingSnapshot.current = change.mode === "refresh";
        if (change.kind === "denied") {
          denied.current = identity;
          setFailure({
            identity,
            error: new CacheReadError(change.reason ?? "unavailable"),
          });
          void client.cancelQueries(
            { queryKey: key, exact: true },
            { revert: false },
          );
          client.setQueryData<Pages>(key, { pages: [], pageParams: [] });
        } else if (denied.current !== identity) {
          setFailure(null);
          const filters = { queryKey: key, exact: true };
          if (change.mode === "refresh") {
            // Cancel old-generation work, but leave the snapshot/page count in
            // Query so its sequential refresh visits every already loaded page.
            void client.cancelQueries(filters, { revert: false });
            void client.invalidateQueries(filters);
          } else void client.resetQueries(filters);
        }
      }),
    [cache, client, domain, identity, key, scope],
  );

  // Expiry truncates a contiguous prefix, not an arbitrary page in its middle.
  // Keep an outstanding refresh alive so it may still publish a new head.
  const pages = query.data?.pages;
  useEffect(() => {
    if (!pages?.length) return;
    const displayUntil = Math.min(
      ...pages.map((page) => page.result.updatedAt + displayMs),
    );
    const timer = setTimeout(
      () => {
        let expired = false;
        client.setQueryData<Pages>(key, (latest) => {
          if (!latest) return latest;
          const firstExpired = latest.pages.findIndex(
            (page) => page.result.updatedAt + displayMs <= Date.now(),
          );
          if (firstExpired < 0) return latest;
          expired = true;
          return {
            pages: latest.pages.slice(0, firstExpired),
            pageParams: latest.pageParams.slice(0, firstExpired),
          };
        });
        if (expired)
          setFailure({ identity, error: new CacheReadError("unavailable") });
      },
      Math.max(0, displayUntil - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [client, displayMs, identity, key, pages]);

  const refetch = useCallback(
    async (options?: Parameters<typeof query.refetch>[0]) => {
      denied.current = null;
      setFailure(null);
      const request = { identity };
      force.current = request;
      try {
        return await query.refetch(options);
      } finally {
        if (force.current === request) force.current = null;
      }
    },
    [identity, query.refetch],
  );
  const fetchNextPage = useCallback(
    (options?: Parameters<typeof query.fetchNextPage>[0]) => {
      setFailure(null);
      // Repeated list-end events must join, not cancel a slow validated refresh.
      return query.fetchNextPage({ ...options, cancelRefetch: false });
    },
    [query.fetchNextPage],
  );

  const firstExpired =
    pages?.findIndex(
      (page) => page.result.updatedAt + displayMs <= Date.now(),
    ) ?? -1;
  const visiblePages = useMemo(
    () =>
      scope
        ? pages?.slice(0, firstExpired < 0 ? undefined : firstExpired)
        : undefined,
    [firstExpired, pages, scope],
  );
  const data = useMemo(
    () =>
      visiblePages?.length
        ? {
            pages: visiblePages.map((page) => page.result.data),
            pageParams: query
              .data!.pageParams.slice(0, visiblePages.length)
              .map((param) => param.value),
          }
        : undefined,
    [query.data, visiblePages],
  );
  const staleFailure = visiblePages?.some((page) => page.result.refreshFailed);
  const refreshError = useMemo(
    () => (staleFailure ? new CacheReadError("unavailable") : null),
    [staleFailure],
  );
  const error =
    (failure?.identity === identity ? failure.error : null) ??
    query.error ??
    refreshError;
  return {
    ...query,
    data,
    error,
    isError: Boolean(error),
    isLoading: enabled && !data && !error && (!scope || query.isPending),
    hasNextPage: Boolean(
      data &&
      getNextPageParam(data.pages[data.pages.length - 1], data.pages) !==
        undefined,
    ),
    refetch,
    fetchNextPage,
  };
}

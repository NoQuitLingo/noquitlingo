import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import { createCacheKey } from "../clientCache/identity";
import { CLIENT_CACHE_LIMITS } from "../clientCache/policies";
import type { CacheReadResult, CacheResource } from "../clientCache/types";

interface ReadState<T> {
  identity: string;
  result?: CacheReadResult<T>;
  error: CacheReadError | null;
  refreshing: boolean;
}

/** Pure view-model for consumers without a React Query provider. Same cache
 * owner and resources, not another persistent or in-memory response cache.
 */
export function useClientReadModel<T>(
  cache: ClientReadCache,
  resource: CacheResource<T>,
  enabled = true,
) {
  const subscribe = useCallback(
    (listener: () => void) => cache.subscribe(listener),
    [cache],
  );
  const scope = useSyncExternalStore(
    subscribe,
    () => cache.getScope(),
    () => null,
  );
  const identity = JSON.stringify([scope, createCacheKey(resource)]);
  const resourceRef = useRef(resource);
  resourceRef.current = resource;
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const flight = useRef<{ number: number; controller?: AbortController }>({
    number: 0,
  });
  const denied = useRef<string | null>(null);
  const [state, setState] = useState<ReadState<T>>({
    identity,
    error: null,
    refreshing: true,
  });

  const read = useCallback(
    async (force: boolean) => {
      if (!scope || !enabled || (!force && denied.current === identity)) return;
      if (force) denied.current = null;
      flight.current.controller?.abort();
      const controller = new AbortController();
      const number = ++flight.current.number;
      flight.current.controller = controller;
      const current = () =>
        !controller.signal.aborted &&
        number === flight.current.number &&
        identityRef.current === identity &&
        cache.getScope() === scope;
      setState((previous) => ({
        identity,
        result: previous.identity === identity ? previous.result : undefined,
        error: null,
        refreshing: true,
      }));
      try {
        const result = await cache.read(resourceRef.current, {
          signal: controller.signal,
          force,
          onCached: (result) => {
            if (current())
              setState({ identity, result, error: null, refreshing: true });
          },
        });
        if (current())
          setState({ identity, result, error: null, refreshing: false });
      } catch (error) {
        if (!current()) return;
        const failure =
          error instanceof CacheReadError
            ? error
            : new CacheReadError("unavailable");
        setState((previous) => ({
          identity,
          result:
            failure.code === "obsolete"
              ? undefined
              : previous.identity === identity
                ? previous.result
                : undefined,
          error: failure,
          refreshing: false,
        }));
      }
    },
    [cache, enabled, identity, scope],
  );

  useEffect(() => {
    const remove = cache.subscribe((change) => {
      if (
        change.kind === "scope" ||
        change.scope !== scope ||
        !scope ||
        (change.domains && !change.domains.includes(resourceRef.current.domain))
      )
        return;
      if (change.kind === "denied") {
        denied.current = identity;
        flight.current.controller?.abort();
        setState({
          identity,
          error: new CacheReadError(change.reason ?? "unavailable"),
          refreshing: false,
        });
      } else if (denied.current !== identity) {
        if (change.mode !== "refresh")
          setState({ identity, error: null, refreshing: true });
        void read(false);
      }
    });
    void read(false);
    return () => {
      remove();
      flight.current.controller?.abort();
    };
  }, [cache, identity, read, scope]);

  const result =
    state.identity === identity && enabled && scope ? state.result : undefined;
  const until = result
    ? result.updatedAt + CLIENT_CACHE_LIMITS.domains[resource.domain].displayMs
    : 0;
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(
      () => {
        setState((previous) =>
          previous.identity === identity &&
          previous.result?.updatedAt === result.updatedAt
            ? {
                ...previous,
                result: undefined,
                error: new CacheReadError("unavailable"),
              }
            : previous,
        );
      },
      Math.max(0, until - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [identity, result, until]);
  const error = state.identity === identity ? state.error : null;
  const usable = result && until > Date.now();
  const refresh = useCallback(() => read(true), [read]);
  const revalidate = useCallback(() => read(false), [read]);
  return {
    data: {
      value: usable ? result.data : undefined,
      cacheResult: usable ? result : undefined,
      error,
      isLoading:
        enabled &&
        !error &&
        !usable &&
        (!scope || state.identity !== identity || state.refreshing),
      isRefreshing: state.identity === identity && state.refreshing,
    },
    actions: { refresh, revalidate },
  };
}

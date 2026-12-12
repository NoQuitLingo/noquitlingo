import { useCallback, useEffect, useMemo, useState } from "react";
import {
  authService,
  liveAssistantApi,
  type LiveAssistantProviderId,
  type LiveAssistantProviders,
} from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { useCacheAdmission } from "../hooks/useCacheAdmission";

interface Options {
  cache: ClientReadCache;
  enabled: boolean;
  savedProvider: LiveAssistantProviderId | null;
}

/** Configuration belongs to this connection, not the account journal. A sole
 * provider can be offered for Connect but never replaces an explicit choice. */
export function useLiveAssistantProviders({
  cache,
  enabled,
  savedProvider,
}: Options) {
  const admission = useCacheAdmission(cache);
  const [revision, setRevision] = useState(0);
  const retry = useCallback(() => setRevision((value) => value + 1), []);
  const owner = useMemo(
    () => ({ cache, admission, enabled, revision }),
    [cache, admission, enabled, revision],
  );
  const [state, setState] = useState<{
    owner: typeof owner;
    current: () => boolean;
    data: LiveAssistantProviders | null;
  } | null>(null);

  useEffect(() => {
    if (!enabled || !admission.scope) return;
    const controller = new AbortController();
    const runtimeCurrent = authService.captureRuntimeGuard();
    const current = () =>
      !controller.signal.aborted &&
      runtimeCurrent() &&
      cache.getAdmission() === admission;
    const unsubscribe = cache.subscribe(() => {
      if (cache.getAdmission() !== admission) controller.abort();
    });
    const unsubscribeRuntime = authService.subscribeRuntimeRetirement(() => {
      controller.abort();
      setState({ owner, current, data: null });
    });
    // The account can be selected before its credentials become available.
    const unsubscribeToken = authService.subscribeAccessToken((token) => {
      if (token) retry();
    });
    void liveAssistantApi.listProviders({ signal: controller.signal }).then(
      (data) => {
        if (current()) setState({ owner, current, data });
      },
      () => {
        if (current()) setState({ owner, current, data: null });
      },
    );
    return () => {
      controller.abort();
      unsubscribe();
      unsubscribeRuntime();
      unsubscribeToken();
    };
  }, [admission, cache, enabled, owner, retry]);

  const settled = state?.owner === owner;
  const data = settled && state.current() ? state.data : null;
  const providers = data?.providers ?? [];
  const requested =
    savedProvider === null && providers.length === 1
      ? providers[0]
      : savedProvider;
  const selectedProvider =
    requested && providers.includes(requested) ? requested : null;
  const status = !enabled
    ? "idle"
    : !admission.scope
      ? "error"
      : !settled
        ? "loading"
        : data
          ? "ready"
          : "error";

  return {
    status,
    providers,
    selectedProvider,
    unavailableSelection: Boolean(data && savedProvider && !selectedProvider),
    isSelectable: (value: unknown): value is LiveAssistantProviderId =>
      settled &&
      state.current() &&
      providers.some((provider) => provider === value),
    retry,
  } as const;
}

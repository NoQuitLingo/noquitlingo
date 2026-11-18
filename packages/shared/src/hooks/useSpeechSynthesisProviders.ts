import { useCallback, useEffect, useMemo, useState } from "react";
import {
  authService,
  speechSynthesisApi,
  type SpeechSynthesisProviderId,
  type SpeechSynthesisProviders,
} from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { LookupPronunciationServerProvider } from "../preferences/syncedPreferences";
import { useCacheAdmission } from "./useCacheAdmission";

interface Options {
  cache: ClientReadCache;
  enabled: boolean;
  savedProvider: LookupPronunciationServerProvider;
}

/** Connection-local metadata, never a synced preference or durable read cache.
 * The legacy "default" preference displays the actual default without writing
 * that server-specific fact back to the account journal. */
export function useSpeechSynthesisProviders({
  cache,
  enabled,
  savedProvider,
}: Options) {
  const admission = useCacheAdmission(cache);
  const [revision, setRevision] = useState(0);
  const retry = useCallback(() => setRevision((value) => value + 1), []);
  const owner = useMemo(
    () => ({ admission, enabled, revision }),
    [admission, enabled, revision],
  );
  const [state, setState] = useState<{
    owner: typeof owner;
    current: () => boolean;
    data: SpeechSynthesisProviders | null;
  } | null>(null);

  // Account activation can publish its scope before credentials become ready.
  useEffect(() => {
    if (!enabled) return;
    return authService.subscribeAccessToken(retry);
  }, [enabled, retry]);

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
    void speechSynthesisApi.listProviders({ signal: controller.signal }).then(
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
    };
  }, [admission, cache, enabled, owner]);

  const settled = state?.owner === owner && state.current();
  const data = settled ? state.data : null;
  const providers = data?.providers ?? [];
  const requested =
    savedProvider === "default" ? data?.default_provider : savedProvider;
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
  const isSelectable = (value: unknown): value is SpeechSynthesisProviderId =>
    Boolean(
      settled &&
      state.current() &&
      providers.some((provider) => provider === value),
    );

  return {
    status,
    providers,
    selectedProvider,
    unavailableSelection: Boolean(
      data && providers.length && !selectedProvider,
    ),
    isSelectable,
    retry,
  };
}

import {
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";

export const PODCAST_SUBTITLE_OFFSET_STEP_SECONDS = 0.1;
export const PODCAST_SUBTITLE_OFFSET_MAX_SECONDS = 5;

const MAX_RETAINED_OFFSETS = 32;
const NOOP_UNSUBSCRIBE = () => undefined;

export type PodcastSubtitleOffsetScope = {
  accountScopeKey: string;
  episodeId: number;
};

type OffsetEntry = {
  scope: PodcastSubtitleOffsetScope;
  seconds: number;
};

const offsets = new Map<string, OffsetEntry>();
const listeners = new Map<string, Set<() => void>>();

const normalizeScope = (
  scope: PodcastSubtitleOffsetScope | null | undefined,
): PodcastSubtitleOffsetScope | null => {
  const accountScopeKey = scope?.accountScopeKey.trim();
  const episodeId = Number(scope?.episodeId);
  if (!accountScopeKey || !Number.isInteger(episodeId) || episodeId <= 0) {
    return null;
  }
  return { accountScopeKey, episodeId };
};

const getScopeKey = (scope: PodcastSubtitleOffsetScope) =>
  JSON.stringify([scope.accountScopeKey, scope.episodeId]);

const normalizeOffset = (seconds: number) => {
  if (!Number.isFinite(seconds)) {
    return 0;
  }
  const clamped = Math.max(
    -PODCAST_SUBTITLE_OFFSET_MAX_SECONDS,
    Math.min(PODCAST_SUBTITLE_OFFSET_MAX_SECONDS, seconds),
  );
  const stepped =
    Math.round(clamped / PODCAST_SUBTITLE_OFFSET_STEP_SECONDS) *
    PODCAST_SUBTITLE_OFFSET_STEP_SECONDS;
  const normalized = Number(stepped.toFixed(1));
  return Object.is(normalized, -0) ? 0 : normalized;
};

const notify = (key: string) => {
  listeners.get(key)?.forEach((listener) => listener());
};

const evictLeastRecentlyUsedOffset = (protectedKey: string) => {
  let fallbackKey: string | null = null;
  for (const key of offsets.keys()) {
    if (key === protectedKey) continue;
    fallbackKey ??= key;
    if ((listeners.get(key)?.size ?? 0) === 0) {
      offsets.delete(key);
      notify(key);
      return;
    }
  }
  if (fallbackKey) {
    offsets.delete(fallbackKey);
    notify(fallbackKey);
  }
};

const readOffset = (scope: PodcastSubtitleOffsetScope, touch: boolean) => {
  const key = getScopeKey(scope);
  const entry = offsets.get(key);
  if (!entry) {
    return 0;
  }
  if (touch) {
    offsets.delete(key);
    offsets.set(key, entry);
  }
  return entry.seconds;
};

export function getPodcastSubtitleOffset(
  rawScope: PodcastSubtitleOffsetScope | null | undefined,
) {
  const scope = normalizeScope(rawScope);
  return scope ? readOffset(scope, true) : 0;
}

export function setPodcastSubtitleOffset(
  rawScope: PodcastSubtitleOffsetScope | null | undefined,
  seconds: number,
) {
  const scope = normalizeScope(rawScope);
  if (!scope) return;

  const key = getScopeKey(scope);
  const nextSeconds = normalizeOffset(seconds);
  const previousSeconds = offsets.get(key)?.seconds ?? 0;

  offsets.delete(key);
  if (nextSeconds !== 0) {
    offsets.set(key, { scope, seconds: nextSeconds });
  }

  while (offsets.size > MAX_RETAINED_OFFSETS) {
    evictLeastRecentlyUsedOffset(key);
  }

  if (previousSeconds !== nextSeconds) {
    notify(key);
  }
}

export function subscribePodcastSubtitleOffset(
  rawScope: PodcastSubtitleOffsetScope | null | undefined,
  listener: () => void,
) {
  const scope = normalizeScope(rawScope);
  if (!scope) return NOOP_UNSUBSCRIBE;

  const key = getScopeKey(scope);
  const scopeListeners = listeners.get(key) ?? new Set<() => void>();
  scopeListeners.add(listener);
  listeners.set(key, scopeListeners);

  return () => {
    scopeListeners.delete(listener);
    if (scopeListeners.size === 0) {
      listeners.delete(key);
    }
  };
}

export function clearPodcastSubtitleOffsetsForAccount(accountScopeKey: string) {
  const normalizedAccountScopeKey = accountScopeKey.trim();
  if (!normalizedAccountScopeKey) return;

  for (const [key, entry] of offsets) {
    if (entry.scope.accountScopeKey === normalizedAccountScopeKey) {
      offsets.delete(key);
      notify(key);
    }
  }
}

export function resetPodcastSubtitleOffsetSessionStoreForTests() {
  const keys = new Set([...offsets.keys(), ...listeners.keys()]);
  offsets.clear();
  keys.forEach(notify);
}

export function usePodcastSubtitleOffsetSession(
  rawScope: PodcastSubtitleOffsetScope | null | undefined,
) {
  const scope = useMemo(
    () => normalizeScope(rawScope),
    [rawScope?.accountScopeKey, rawScope?.episodeId],
  );
  const subscribe = useCallback(
    (listener: () => void) =>
      subscribePodcastSubtitleOffset(scope, listener),
    [scope],
  );
  const getSnapshot = useCallback(
    () => (scope ? readOffset(scope, false) : 0),
    [scope],
  );
  const offsetSeconds = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getSnapshot,
  );
  useEffect(() => {
    if (scope) {
      readOffset(scope, true);
    }
  }, [scope]);
  const setOffsetSeconds = useCallback(
    (seconds: number) => setPodcastSubtitleOffset(scope, seconds),
    [scope],
  );

  return { offsetSeconds, setOffsetSeconds };
}

import { useEffect, useMemo, useState } from "react";
import {
  getHighlightState,
  type HighlightStateResponse,
} from "@lumoralingo/api";
import {
  buildEffectiveHighlightSets,
  type EffectiveHighlightSets,
} from "@lumoralingo/shared";

import { getActiveAccountProfile } from "../auth/accountProfiles";
import { useGlobalState } from "../context/GlobalContext";
import { reportWebActionFailure } from "../utils/actionFailureReporting";

interface CachedHighlightState {
  etag: string | null;
  snapshot: HighlightStateResponse;
}

const memoryCache = new Map<string, CachedHighlightState>();
const inFlight = new Map<string, Promise<CachedHighlightState | null>>();

const cacheKeyForAccount = () => {
  const account = getActiveAccountProfile();
  if (!account) return null;
  return `highlight-state-v2:${encodeURIComponent(account.backendBaseUrl)}:${encodeURIComponent(account.id)}`;
};

const legacyCacheKeyForAccount = () => {
  const account = getActiveAccountProfile();
  if (!account) return null;
  return `highlight-state-v1:${encodeURIComponent(account.backendBaseUrl)}:${encodeURIComponent(account.id)}`;
};

const readCache = (key: string | null): CachedHighlightState | null => {
  if (!key) return null;
  const memory = memoryCache.get(key);
  if (memory) return memory;
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "null");
    if (
      parsed?.snapshot?.schema_version !== 2 ||
      typeof parsed?.snapshot?.revision !== "string" ||
      !parsed.snapshot.revision.startsWith("v2:sha256:") ||
      !parsed?.snapshot?.wordbook ||
      !parsed?.snapshot?.unfamiliar ||
      !parsed?.snapshot?.mastered
    ) {
      return null;
    }
    const cached = parsed as CachedHighlightState;
    memoryCache.set(key, cached);
    return cached;
  } catch {
    return null;
  }
};

const refreshCache = (
  key: string,
  cached: CachedHighlightState | null,
): Promise<CachedHighlightState | null> => {
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = getHighlightState(cached?.etag)
    .then((result) => {
      if (result.notModified || !result.snapshot) return cached;
      const next = { etag: result.etag, snapshot: result.snapshot };
      memoryCache.set(key, next);
      localStorage.setItem(key, JSON.stringify(next));
      return next;
    })
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, request);
  return request;
};

export function useHighlightState(): EffectiveHighlightSets {
  const {
    state: { settings },
  } = useGlobalState();
  const cacheKey = cacheKeyForAccount();
  const [cached, setCached] = useState<CachedHighlightState | null>(() =>
    readCache(cacheKey),
  );

  useEffect(() => {
    let cancelled = false;
    const legacyKey = legacyCacheKeyForAccount();
    if (legacyKey) {
      localStorage.removeItem(legacyKey);
      memoryCache.delete(legacyKey);
    }
    const current = readCache(cacheKey);
    setCached(current);
    if (!cacheKey) return;

    void refreshCache(cacheKey, current)
      .then((next) => {
        if (!cancelled && next) setCached(next);
      })
      .catch((error) => {
        if (!cancelled) {
          reportWebActionFailure(error, {
            operation: "reading.highlight_state.refresh",
            severity: "warning",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey]);

  return useMemo(() => {
    const snapshot =
      cached?.snapshot ??
      ({
        schema_version: 2,
        revision: "v2:local-wordbook-fallback",
        generated_at: new Date(0).toISOString(),
        wordbook: {
          words: settings.activeWordbookWords || [],
          phrases: settings.activeWordbookPhrases || [],
        },
        unfamiliar: { words: [], phrases: [] },
        mastered: { words: [], phrases: [] },
      } satisfies HighlightStateResponse);
    return buildEffectiveHighlightSets(snapshot);
  }, [cached, settings.activeWordbookPhrases, settings.activeWordbookWords]);
}

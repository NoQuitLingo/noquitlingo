import { useEffect, useMemo, useState } from "react";
import {
  getHighlightState,
  type HighlightStateResponse,
} from "@lumoralingo/api";
import { buildEffectiveHighlightSets } from "@lumoralingo/shared";

import { getActiveAccountProfile } from "../../auth/accountProfiles";
import { useGlobalState } from "../../context/GlobalContext";

interface CachedHighlightState {
  etag: string | null;
  snapshot: HighlightStateResponse;
}

const memoryCache = new Map<string, CachedHighlightState>();
const inFlight = new Map<string, Promise<CachedHighlightState | null>>();

const cacheKeyForAccount = () => {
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
      if (result.notModified) return cached;
      if (!result.snapshot) return cached;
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

export function useStudyHighlightSets(
  _sourceType: string | undefined,
  _contentId: string | undefined,
) {
  const {
    state: { settings },
  } = useGlobalState();
  const cacheKey = cacheKeyForAccount();
  const [cached, setCached] = useState<CachedHighlightState | null>(() =>
    readCache(cacheKey),
  );
  const [sessionStudyWords, setSessionStudyWords] = useState<Set<string>>(
    new Set(),
  );
  const [sessionStudyPhrases, setSessionStudyPhrases] = useState<Set<string>>(
    new Set(),
  );

  useEffect(() => {
    let cancelled = false;
    const current = readCache(cacheKey);
    setCached(current);
    if (!cacheKey) return;

    void refreshCache(cacheKey, current)
      .then((next) => {
        if (!cancelled && next) setCached(next);
      })
      .catch((error) => {
        if (!cancelled) {
          console.warn("[UnifiedPlayer] Failed to refresh highlight state:", error);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey]);

  const effective = useMemo(() => {
    const snapshot =
      cached?.snapshot ??
      ({
        schema_version: 1,
        revision: "local-wordbook-fallback",
        generated_at: new Date(0).toISOString(),
        wordbook: {
          words: settings.activeWordbookWords || [],
          phrases: settings.activeWordbookPhrases || [],
        },
        unfamiliar: { words: [], phrases: [] },
        mastered: { words: [], phrases: [] },
      } satisfies HighlightStateResponse);
    return buildEffectiveHighlightSets(snapshot);
  }, [
    cached,
    settings.activeWordbookPhrases,
    settings.activeWordbookWords,
  ]);

  const globalStudyWordSet = useMemo(
    () => new Set([...effective.studyWordSet, ...sessionStudyWords]),
    [effective.studyWordSet, sessionStudyWords],
  );
  const globalStudyPhraseSet = useMemo(
    () => new Set([...effective.studyPhraseSet, ...sessionStudyPhrases]),
    [effective.studyPhraseSet, sessionStudyPhrases],
  );

  return {
    globalStudyWordSet,
    globalStudyPhraseSet,
    globalWordbookWordSet: effective.wordbookWordSet,
    globalWordbookPhraseSet: effective.wordbookPhraseSet,
    setGlobalStudyWordSet: setSessionStudyWords,
    setGlobalStudyPhraseSet: setSessionStudyPhrases,
  };
}

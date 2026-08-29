import {
  highlightStateApi,
  type HighlightStateResponse,
} from "@lumoralingo/api";
import { buildEffectiveHighlightSets } from "@lumoralingo/shared";
import { useSettingsStore } from "@lumoralingo/store";
import { useMemo, useSyncExternalStore } from "react";

import { mobileStorageAsync } from "./mmkvStorage";
import { getActiveMobilePersistenceScope } from "./persistenceScope";

interface CachedSnapshot {
  etag: string | null;
  snapshot: HighlightStateResponse;
}

const BASE_KEY = "highlight-state-v2";
const LEGACY_BASE_KEY = "highlight-state-v1";
const EMPTY_SNAPSHOT: HighlightStateResponse = {
  schema_version: 2,
  revision: "v2:empty",
  generated_at: new Date(0).toISOString(),
  wordbook: { words: [], phrases: [] },
  unfamiliar: { words: [], phrases: [] },
  mastered: { words: [], phrases: [] },
};
let generation = 0;
let currentSnapshot = EMPTY_SNAPSHOT;
const listeners = new Set<() => void>();
const refreshPromises = new Map<string, Promise<boolean>>();

const readSnapshot = async (key: string): Promise<CachedSnapshot | null> => {
  try {
    const parsed = JSON.parse(
      (await mobileStorageAsync.getItem(key)) || "null",
    );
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
    return {
      etag: typeof parsed.etag === "string" ? parsed.etag : null,
      snapshot: parsed.snapshot,
    };
  } catch {
    return null;
  }
};

const publish = (snapshot: HighlightStateResponse) => {
  currentSnapshot = snapshot;
  useSettingsStore
    .getState()
    .setActiveWordbookWords(snapshot.wordbook.words || []);
  useSettingsStore
    .getState()
    .setActiveWordbookPhrases(snapshot.wordbook.phrases || []);
  listeners.forEach((listener) => listener());
};

export const getHighlightStateSnapshot = () => currentSnapshot;

export const getEffectiveHighlightSetsSnapshot = () =>
  buildEffectiveHighlightSets(currentSnapshot);

export const subscribeHighlightState = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useEffectiveHighlightSets = () => {
  const snapshot = useSyncExternalStore(
    subscribeHighlightState,
    getHighlightStateSnapshot,
    getHighlightStateSnapshot,
  );
  return useMemo(() => buildEffectiveHighlightSets(snapshot), [snapshot]);
};

export const detachActiveWordbookSnapshot = () => {
  generation += 1;
  publish(EMPTY_SNAPSHOT);
};

export const refreshActiveWordbookSnapshot = async (): Promise<boolean> => {
  const selectedScope = await getActiveMobilePersistenceScope();
  const existing = refreshPromises.get(selectedScope.scopeId);
  if (existing) {
    const refreshed = await existing;
    if (refreshed) return true;
    const currentScope = await getActiveMobilePersistenceScope();
    return currentScope.scopeId === selectedScope.scopeId
      ? refreshActiveWordbookSnapshot()
      : false;
  }

  const refreshPromise = (async () => {
    const selectedGeneration = ++generation;
    const key = `${BASE_KEY}:${selectedScope.scopeId}`;
    const legacyKey = `${LEGACY_BASE_KEY}:${selectedScope.scopeId}`;
    await mobileStorageAsync.removeItem(legacyKey);
    const cached = await readSnapshot(key);
    const scopeAfterCache = await getActiveMobilePersistenceScope();
    if (
      selectedGeneration !== generation ||
      scopeAfterCache.scopeId !== selectedScope.scopeId
    ) {
      return false;
    }
    if (cached) publish(cached.snapshot);

    const result = await highlightStateApi.get(cached?.etag);
    const currentScope = await getActiveMobilePersistenceScope();
    if (
      selectedGeneration !== generation ||
      currentScope.scopeId !== selectedScope.scopeId
    ) {
      return false;
    }
    if (result.notModified || !result.snapshot) return true;
    const next: CachedSnapshot = {
      etag: result.etag,
      snapshot: result.snapshot,
    };
    await mobileStorageAsync.setItem(key, JSON.stringify(next));
    if (selectedGeneration === generation) {
      publish(next.snapshot);
    }
    return true;
  })().finally(() => {
    if (refreshPromises.get(selectedScope.scopeId) === refreshPromise) {
      refreshPromises.delete(selectedScope.scopeId);
    }
  });

  refreshPromises.set(selectedScope.scopeId, refreshPromise);
  return refreshPromise;
};

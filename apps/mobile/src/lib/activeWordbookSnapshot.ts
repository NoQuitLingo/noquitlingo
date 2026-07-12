import { userSettingsApi } from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";

import { mobileStorageAsync } from "./mmkvStorage";
import {
  getActiveMobilePersistenceScope,
  resolveScopedPersistenceKey,
} from "./persistenceScope";

interface CachedSnapshot {
  etag: string | null;
  words: string[];
  phrases: string[];
}

const BASE_KEY = "shared-wordbooks-active-v2";
let generation = 0;

const readSnapshot = async (key: string): Promise<CachedSnapshot | null> => {
  try {
    const parsed = JSON.parse((await mobileStorageAsync.getItem(key)) || "null");
    if (!parsed || !Array.isArray(parsed.words) || !Array.isArray(parsed.phrases)) {
      return null;
    }
    return {
      etag: typeof parsed.etag === "string" ? parsed.etag : null,
      words: parsed.words,
      phrases: parsed.phrases,
    };
  } catch {
    return null;
  }
};

const publish = (snapshot: CachedSnapshot) => {
  useSettingsStore.getState().setActiveWordbookWords(snapshot.words);
  useSettingsStore.getState().setActiveWordbookPhrases(snapshot.phrases);
};

export const detachActiveWordbookSnapshot = () => {
  generation += 1;
  publish({ etag: null, words: [], phrases: [] });
};

export const refreshActiveWordbookSnapshot = async () => {
  const selectedGeneration = ++generation;
  const selectedScope = await getActiveMobilePersistenceScope();
  const key = await resolveScopedPersistenceKey(BASE_KEY);
  const cached = await readSnapshot(key);
  if (selectedGeneration !== generation) return;
  if (cached) publish(cached);

  const result = await userSettingsApi.getActiveWordbookEntries(cached?.etag);
  const currentScope = await getActiveMobilePersistenceScope();
  if (
    selectedGeneration !== generation ||
    currentScope.scopeId !== selectedScope.scopeId
  ) {
    return;
  }
  if (result.notModified || !result.snapshot) return;
  const snapshot: CachedSnapshot = {
    etag: result.etag,
    words: result.snapshot.words || [],
    phrases: result.snapshot.phrases || [],
  };
  await mobileStorageAsync.setItem(key, JSON.stringify(snapshot));
  if (selectedGeneration === generation) publish(snapshot);
};

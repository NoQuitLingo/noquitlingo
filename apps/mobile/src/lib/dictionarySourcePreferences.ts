import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useSyncExternalStore } from "react";

const STORAGE_KEY = "lumoralingo-mobile-dictionary-source-preferences";
type PersistedDictionarySourcePreferences = {
  enabledDictionarySourceIds?: unknown;
};

const listeners = new Set<() => void>();

let currentSourceIds: string[] = [];
let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let syncedDictionaryPreferenceWriter:
  | ((sourceIds: string[]) => Promise<void>)
  | null = null;

const normalizeSourceIds = (sourceIds: readonly string[] | unknown) => {
  if (!Array.isArray(sourceIds)) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  sourceIds.forEach((sourceId) => {
    if (typeof sourceId !== "string") return;
    const trimmed = sourceId.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    normalized.push(trimmed);
  });
  return normalized;
};

const notifyDictionarySourcePreferenceListeners = () => {
  listeners.forEach((listener) => listener());
};

const getDictionarySourcePreferenceSnapshot = () => currentSourceIds;

const subscribeDictionarySourcePreferences = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const hydrateDictionarySourcePreferences = async () => {
  if (hydrated) return;
  if (hydratePromise) {
    await hydratePromise;
    return;
  }

  hydratePromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as PersistedDictionarySourcePreferences;
        currentSourceIds = normalizeSourceIds(
          parsed.enabledDictionarySourceIds,
        );
      }
    } catch (error) {
      console.warn("Failed to hydrate dictionary source preferences", error);
    } finally {
      hydrated = true;
      hydratePromise = null;
      notifyDictionarySourcePreferenceListeners();
    }
  })();

  await hydratePromise;
};

export const flushDictionarySourcePreferences = async () => {
  try {
    await AsyncStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ enabledDictionarySourceIds: currentSourceIds }),
    );
  } catch (error) {
    console.warn("Failed to persist dictionary source preferences", error);
  }
};

export function setSyncedDictionaryPreferenceWriter(
  writer: ((sourceIds: string[]) => Promise<void>) | null,
) {
  syncedDictionaryPreferenceWriter = writer;
}

export const setDictionarySourcePreferenceIds = async (
  sourceIds: readonly string[],
): Promise<void> => {
  currentSourceIds = normalizeSourceIds(sourceIds);
  hydrated = true;
  notifyDictionarySourcePreferenceListeners();
  await flushDictionarySourcePreferences();
  try {
    await syncedDictionaryPreferenceWriter?.(currentSourceIds);
  } catch (error) {
    console.warn("Failed to sync dictionary source preferences", error);
  }
};

export function useDictionarySourcePreferenceIds(
  fallbackSourceIds: readonly string[] = [],
) {
  const sourceIds = useSyncExternalStore(
    subscribeDictionarySourcePreferences,
    getDictionarySourcePreferenceSnapshot,
    getDictionarySourcePreferenceSnapshot,
  );

  useEffect(() => {
    void hydrateDictionarySourcePreferences();
  }, []);

  return sourceIds.length > 0 ? sourceIds : normalizeSourceIds(fallbackSourceIds);
}

import {
  DEFAULT_UI_LOCALE_PREFERENCE,
  normalizeUiLocalePreference,
  type UiLocalePreference,
} from "./locale";

export const UI_LOCALE_BOOTSTRAP_STORAGE_KEY = "noquitlingo.uiLocalePreference";

export interface UiLocalePreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export function readStoredUiLocalePreference(
  storage: Pick<UiLocalePreferenceStorage, "getItem"> | null | undefined,
  fallback: UiLocalePreference = DEFAULT_UI_LOCALE_PREFERENCE,
): UiLocalePreference {
  if (!storage) return fallback;

  try {
    return normalizeUiLocalePreference(
      storage.getItem(UI_LOCALE_BOOTSTRAP_STORAGE_KEY),
      fallback,
    );
  } catch {
    return fallback;
  }
}

export function writeStoredUiLocalePreference(
  storage: Pick<UiLocalePreferenceStorage, "setItem"> | null | undefined,
  preference: unknown,
): UiLocalePreference {
  const normalized = normalizeUiLocalePreference(preference);
  storage?.setItem(UI_LOCALE_BOOTSTRAP_STORAGE_KEY, normalized);
  return normalized;
}

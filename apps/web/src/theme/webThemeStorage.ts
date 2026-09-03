import {
  DEFAULT_THEME_PREFERENCE,
  normalizeThemePreference,
  resolveThemePreference,
  type ResolvedTheme,
  type ThemeColorScheme,
  type ThemePreference,
} from "@lumoralingo/shared/theme";

import { applyWebTheme } from "./webTheme";
import { readWebSystemColorScheme } from "./webSystemTheme";

export const WEB_SETTINGS_STORAGE_KEY = "user_settings";

type ThemeStorage = Pick<Storage, "getItem">;

function resolveStorage(storage?: ThemeStorage): ThemeStorage | null {
  if (storage) {
    return storage;
  }
  if (typeof window === "undefined") {
    return null;
  }
  return window.localStorage;
}

export function readStoredWebTheme(storage?: ThemeStorage): ThemePreference {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) {
    return DEFAULT_THEME_PREFERENCE;
  }

  try {
    const raw = resolvedStorage.getItem(WEB_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_THEME_PREFERENCE;
    }
    const parsed = JSON.parse(raw) as { theme?: unknown };
    return normalizeThemePreference(parsed.theme);
  } catch {
    return DEFAULT_THEME_PREFERENCE;
  }
}

export function initializeWebThemeFromStorage(
  element: HTMLElement | null = typeof document === "undefined"
    ? null
    : document.documentElement,
  storage?: ThemeStorage,
  systemColorScheme: ThemeColorScheme = readWebSystemColorScheme(),
): ResolvedTheme {
  const preference = readStoredWebTheme(storage);
  const resolvedTheme = resolveThemePreference(preference, systemColorScheme);
  if (element) {
    applyWebTheme(element, resolvedTheme);
  }
  return resolvedTheme;
}

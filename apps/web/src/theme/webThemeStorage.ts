import {
  DEFAULT_THEME_ID,
  resolveThemeId,
  type ThemeId,
} from "@lumoralingo/shared/theme";

import { applyWebTheme } from "./webTheme";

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

export function readStoredWebTheme(storage?: ThemeStorage): ThemeId {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) {
    return DEFAULT_THEME_ID;
  }

  try {
    const raw = resolvedStorage.getItem(WEB_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_THEME_ID;
    }
    const parsed = JSON.parse(raw) as { theme?: unknown };
    return resolveThemeId(parsed.theme);
  } catch {
    return DEFAULT_THEME_ID;
  }
}

export function initializeWebThemeFromStorage(
  element: HTMLElement | null = typeof document === "undefined"
    ? null
    : document.documentElement,
  storage?: ThemeStorage,
): ThemeId {
  const theme = readStoredWebTheme(storage);
  if (element) {
    applyWebTheme(element, theme);
  }
  return theme;
}

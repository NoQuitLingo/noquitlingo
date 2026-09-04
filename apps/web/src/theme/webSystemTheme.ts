import { useSyncExternalStore } from "react";
import {
  DEFAULT_THEME_ID,
  type ThemeColorScheme,
} from "@lumoralingo/shared/theme";

export const WEB_DARK_COLOR_SCHEME_QUERY = "(prefers-color-scheme: dark)";

type MatchMedia = (query: string) => Pick<MediaQueryList, "matches">;

function getBrowserMatchMedia(): MatchMedia | null {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return null;
  }
  return window.matchMedia.bind(window);
}

export function readWebSystemColorScheme(
  matchMedia: MatchMedia | null = getBrowserMatchMedia(),
): ThemeColorScheme {
  if (!matchMedia) {
    return DEFAULT_THEME_ID;
  }
  return matchMedia(WEB_DARK_COLOR_SCHEME_QUERY).matches ? "dark" : "light";
}

function subscribeToWebSystemColorScheme(
  onStoreChange: () => void,
): () => void {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return () => undefined;
  }

  const query = window.matchMedia(WEB_DARK_COLOR_SCHEME_QUERY);
  const handleChange = () => onStoreChange();

  if (typeof query.addEventListener === "function") {
    query.addEventListener("change", handleChange);
    return () => query.removeEventListener("change", handleChange);
  }

  query.addListener(handleChange);
  return () => query.removeListener(handleChange);
}

export function useWebSystemColorScheme(): ThemeColorScheme {
  return useSyncExternalStore(
    subscribeToWebSystemColorScheme,
    readWebSystemColorScheme,
    () => DEFAULT_THEME_ID,
  );
}

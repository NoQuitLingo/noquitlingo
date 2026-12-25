import { useLayoutEffect, type ReactNode } from "react";
import {
  DEFAULT_THEME_PREFERENCE,
  normalizeThemePreference,
  resolveThemePreference,
  type ThemePreference,
} from "@noquitlingo/shared/theme";

import { applyWebTheme, webThemesById } from "./webTheme";
import { useWebSystemColorScheme } from "./webSystemTheme";
import { WebThemeContext } from "./webThemeContext";

export interface WebThemeProviderProps {
  children: ReactNode;
  theme?: ThemePreference;
}

export function WebThemeProvider({
  children,
  theme = DEFAULT_THEME_PREFERENCE,
}: WebThemeProviderProps) {
  const preference = normalizeThemePreference(theme);
  const systemColorScheme = useWebSystemColorScheme();
  const resolvedTheme = resolveThemePreference(preference, systemColorScheme);
  const value = webThemesById[resolvedTheme];

  useLayoutEffect(() => {
    applyWebTheme(document.documentElement, resolvedTheme);
  }, [resolvedTheme]);

  useLayoutEffect(() => {
    void window.noQuitLingoDesktop
      ?.setNativeTheme?.(preference)
      .catch(() => false);
  }, [preference]);

  return (
    <WebThemeContext.Provider value={value}>
      {children}
    </WebThemeContext.Provider>
  );
}

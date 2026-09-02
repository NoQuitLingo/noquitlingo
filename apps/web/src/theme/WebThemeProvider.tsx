import { useLayoutEffect, type ReactNode } from "react";
import { DEFAULT_THEME_ID, type ThemeId } from "@lumoralingo/shared/theme";

import { applyWebTheme, webThemesById } from "./webTheme";
import { WebThemeContext } from "./webThemeContext";

export interface WebThemeProviderProps {
  children: ReactNode;
  theme?: ThemeId;
}

export function WebThemeProvider({
  children,
  theme = DEFAULT_THEME_ID,
}: WebThemeProviderProps) {
  const value = webThemesById[theme];

  useLayoutEffect(() => {
    applyWebTheme(document.documentElement, theme);
    void window.lumoraDesktop?.setNativeTheme?.(theme).catch(() => false);
  }, [theme]);

  return (
    <WebThemeContext.Provider value={value}>
      {children}
    </WebThemeContext.Provider>
  );
}

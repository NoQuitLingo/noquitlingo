import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { DEFAULT_THEME_ID, type ThemeId } from "@lumoralingo/shared/theme";

import { WebThemeContext } from "./webThemeContext";
import { webThemesById } from "./webTheme";

export interface WebThemeScopeProps extends Omit<
  ComponentPropsWithoutRef<"div">,
  "children"
> {
  children: ReactNode;
  theme?: ThemeId;
}

export function WebThemeScope({
  children,
  theme = DEFAULT_THEME_ID,
  style,
  ...divProps
}: WebThemeScopeProps) {
  const value = webThemesById[theme];

  return (
    <WebThemeContext.Provider value={value}>
      <div
        {...divProps}
        data-theme={theme}
        style={{
          backgroundColor: "var(--color-surface-canvas)",
          color: "var(--color-text-primary)",
          colorScheme: value.colorScheme,
          ...style,
        }}
      >
        {children}
      </div>
    </WebThemeContext.Provider>
  );
}

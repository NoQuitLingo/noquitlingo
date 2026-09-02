import { createContext, useContext } from "react";
import type { ThemeId } from "@lumoralingo/shared/theme";

import { defaultMobileTheme, type MobileTheme } from "./mobileTheme";

export const MobileThemeContext =
  createContext<MobileTheme>(defaultMobileTheme);

export function useMobileTheme(): MobileTheme {
  return useContext(MobileThemeContext);
}

export function useThemedStyles<T>(
  stylesByTheme: Readonly<Record<ThemeId, T>>,
): T {
  const { themeId } = useMobileTheme();
  return stylesByTheme[themeId];
}

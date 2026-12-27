import { createContext, useContext } from "react";
import type { ThemeId } from "@noquitlingo/shared/theme";

import { defaultMobileTheme, type MobileTheme } from "./mobileTheme";

export const MobileThemeContext =
  createContext<MobileTheme>(defaultMobileTheme);

export function useMobileTheme(): MobileTheme {
  return useContext(MobileThemeContext);
}

export function useThemedValue<T>(
  valuesByTheme: Readonly<Record<ThemeId, T>>,
): T {
  const { themeId } = useMobileTheme();
  return valuesByTheme[themeId];
}

export const useThemedStyles = useThemedValue;

import { useEffect } from "react";
import { Appearance, useColorScheme } from "react-native";
import {
  DEFAULT_THEME_PREFERENCE,
  normalizeThemePreference,
  resolveThemePreference,
  type ThemePreference,
} from "@noquitlingo/shared/theme";

import {
  MobileThemeScope,
  type MobileThemeScopeProps,
} from "./MobileThemeScope";

export interface MobileAppThemeScopeProps extends Omit<
  MobileThemeScopeProps,
  "theme"
> {
  preference?: ThemePreference;
}

export function MobileAppThemeScope({
  preference = DEFAULT_THEME_PREFERENCE,
  ...scopeProps
}: MobileAppThemeScopeProps) {
  const normalizedPreference = normalizeThemePreference(preference);
  const systemColorScheme = useColorScheme();
  const resolvedTheme = resolveThemePreference(
    normalizedPreference,
    systemColorScheme,
  );

  useEffect(() => {
    Appearance.setColorScheme(
      normalizedPreference === "system" ? "unspecified" : normalizedPreference,
    );
  }, [normalizedPreference]);

  return <MobileThemeScope {...scopeProps} theme={resolvedTheme} />;
}

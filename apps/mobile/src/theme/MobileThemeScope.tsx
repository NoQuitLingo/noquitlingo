import type { ReactNode } from "react";
import {
  View,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import { vars } from "nativewind";
import {
  DEFAULT_THEME_ID,
  THEME_IDS,
  type ThemeId,
} from "@noquitlingo/shared/theme";

import { themeVariablesByTheme } from "../styles/tokens";
import { getMobileTheme } from "./mobileTheme";
import { MobileThemeContext } from "./mobileThemeContext";

export const mobileThemeVariableStylesById = Object.fromEntries(
  THEME_IDS.map((themeId) => [themeId, vars(themeVariablesByTheme[themeId])]),
) as Readonly<Record<ThemeId, ReturnType<typeof vars>>>;

export interface MobileThemeScopeProps extends Omit<
  ViewProps,
  "children" | "style"
> {
  children: ReactNode;
  theme?: ThemeId;
  style?: StyleProp<ViewStyle>;
}

export function MobileThemeScope({
  children,
  theme = DEFAULT_THEME_ID,
  style,
  ...viewProps
}: MobileThemeScopeProps) {
  const value = getMobileTheme(theme);

  return (
    <MobileThemeContext.Provider value={value}>
      <View
        {...viewProps}
        style={[
          mobileThemeVariableStylesById[theme],
          value.surfaces.pageBackground,
          style,
        ]}
      >
        {children}
      </View>
    </MobileThemeContext.Provider>
  );
}

import { StyleSheet } from "react-native";
import type { ImageStyle, TextStyle, ViewStyle } from "react-native";
import {
  DEFAULT_THEME_ID,
  THEME_IDS,
  getThemeDescriptor,
  type ThemeId,
} from "@lumoralingo/shared/theme";

import { nativeWindFallbacksByTheme } from "../styles/nativeWindFallbacks";
import {
  floatingGlassSurfaceStylesByTheme,
  surfaceStylesByTheme,
} from "../styles/surfaces";
import {
  statusStylesByTheme,
  statusToTextStyle,
  statusToViewStyle,
  type StatusStyleName,
} from "../styles/status";
import { colorTokensByTheme, shadowTokensByTheme } from "../styles/tokens";

export interface MobileTheme {
  themeId: ThemeId;
  colorScheme: "light" | "dark";
  colors: (typeof colorTokensByTheme)[ThemeId];
  shadows: (typeof shadowTokensByTheme)[ThemeId];
  surfaces: (typeof surfaceStylesByTheme)[ThemeId];
  floatingGlassSurface: (typeof floatingGlassSurfaceStylesByTheme)[ThemeId];
  statusStyles: (typeof statusStylesByTheme)[ThemeId];
  nativeWindFallbacks: (typeof nativeWindFallbacksByTheme)[ThemeId];
  statusViewStyle: (name: StatusStyleName) => ViewStyle;
  statusTextStyle: (name: StatusStyleName) => TextStyle;
}

function createMobileTheme(themeId: ThemeId): MobileTheme {
  const descriptor = getThemeDescriptor(themeId);
  return {
    themeId,
    colorScheme: descriptor.colorScheme,
    colors: colorTokensByTheme[themeId],
    shadows: shadowTokensByTheme[themeId],
    surfaces: surfaceStylesByTheme[themeId],
    floatingGlassSurface: floatingGlassSurfaceStylesByTheme[themeId],
    statusStyles: statusStylesByTheme[themeId],
    nativeWindFallbacks: nativeWindFallbacksByTheme[themeId],
    statusViewStyle: (name) => statusToViewStyle(name, themeId),
    statusTextStyle: (name) => statusToTextStyle(name, themeId),
  };
}

export const mobileThemesById = Object.fromEntries(
  THEME_IDS.map((themeId) => [themeId, createMobileTheme(themeId)]),
) as Readonly<Record<ThemeId, MobileTheme>>;

export const defaultMobileTheme = mobileThemesById[DEFAULT_THEME_ID];

export function getMobileTheme(themeId: ThemeId): MobileTheme {
  return mobileThemesById[themeId];
}

type NamedStyles<T> = {
  [Name in keyof T]: ViewStyle | TextStyle | ImageStyle;
};

export function createThemedValues<T>(
  factory: (theme: MobileTheme) => T,
): Readonly<Record<ThemeId, T>> {
  return Object.fromEntries(
    THEME_IDS.map((themeId) => [themeId, factory(getMobileTheme(themeId))]),
  ) as Readonly<Record<ThemeId, T>>;
}

export function createThemedStyles<T extends NamedStyles<T>>(
  factory: (theme: MobileTheme) => T,
): Readonly<Record<ThemeId, T>> {
  return createThemedValues((theme) => StyleSheet.create(factory(theme)));
}

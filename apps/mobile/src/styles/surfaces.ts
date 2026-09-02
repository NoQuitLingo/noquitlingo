import type { ViewStyle } from "react-native";
import {
  surfaceStyles as generatedSurfaceStyles,
  surfaceStylesByTheme as generatedSurfaceStylesByTheme,
} from "@lumoralingo/ui-tokens/generated/rn/surfaces";
import {
  DEFAULT_THEME_ID,
  THEME_IDS,
  type ThemeId,
} from "@lumoralingo/shared/theme";

import { colorTokensByTheme, rgbaToken } from "./tokens";

export type SurfaceStyles = Record<
  keyof typeof generatedSurfaceStyles,
  ViewStyle
>;

export const surfaceStylesByTheme =
  generatedSurfaceStylesByTheme as unknown as Readonly<
    Record<ThemeId, SurfaceStyles>
  >;
export const surfaceStyles = surfaceStylesByTheme[DEFAULT_THEME_ID];

function createFloatingGlassSurfaceStyle(themeId: ThemeId): ViewStyle {
  const colors = colorTokensByTheme[themeId];
  return {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.94),
    borderColor: colors.border.default,
    elevation: 8,
    shadowColor: colors.text.primary,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.14,
    shadowRadius: 18,
  };
}

export const floatingGlassSurfaceStylesByTheme = Object.fromEntries(
  THEME_IDS.map((themeId) => [
    themeId,
    createFloatingGlassSurfaceStyle(themeId),
  ]),
) as Readonly<Record<ThemeId, ViewStyle>>;

export const floatingGlassSurfaceStyle =
  floatingGlassSurfaceStylesByTheme[DEFAULT_THEME_ID];

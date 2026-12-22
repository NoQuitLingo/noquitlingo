import type { ViewStyle } from "react-native";
import { surfaceStylesByTheme as generatedSurfaceStylesByTheme } from "@noquitlingo/ui-tokens/generated/rn/surfaces";
import { THEME_IDS, type ThemeId } from "@noquitlingo/shared/theme";

import { colorTokensByTheme, rgbaToken } from "./tokens";

export type SurfaceStyles = Record<
  keyof (typeof generatedSurfaceStylesByTheme)[ThemeId],
  ViewStyle
>;

export const surfaceStylesByTheme =
  generatedSurfaceStylesByTheme as unknown as Readonly<
    Record<ThemeId, SurfaceStyles>
  >;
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

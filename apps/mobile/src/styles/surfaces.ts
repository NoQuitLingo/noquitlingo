import type { ViewStyle } from "react-native";
import { surfaceStyles as generatedSurfaceStyles } from "@lumoralingo/ui-tokens/generated/rn/surfaces";

import { colorTokens, rgbaToken } from "./tokens";

export const surfaceStyles = generatedSurfaceStyles as Record<
  keyof typeof generatedSurfaceStyles,
  ViewStyle
>;

export const floatingGlassSurfaceStyle: ViewStyle = {
  backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.94),
  borderColor: colorTokens.border.default,
  elevation: 8,
  shadowColor: colorTokens.text.primary,
  shadowOffset: { width: 0, height: 10 },
  shadowOpacity: 0.14,
  shadowRadius: 18,
};

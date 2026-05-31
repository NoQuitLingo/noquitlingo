import type { ViewStyle } from "react-native";
import { surfaceStyles as generatedSurfaceStyles } from "@lumoralingo/ui-tokens/generated/rn/surfaces";

export const surfaceStyles = generatedSurfaceStyles as Record<
  keyof typeof generatedSurfaceStyles,
  ViewStyle
>;

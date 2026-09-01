import type { ViewStyle } from "react-native";
import { shadowTokens as generatedShadowTokens } from "@lumoralingo/ui-tokens/generated/rn/shadows";

export {
  colorTokens,
  motionTokens,
  radiusTokens,
  rgbaToken,
  spacingTokens,
} from "@lumoralingo/ui-tokens/generated/rn";

type ShadowTokenName =
  "soft" | "accent" | "glow" | "card" | "float" | "mediaOverlay";
type ShadowToken = Pick<
  ViewStyle,
  | "shadowColor"
  | "shadowOffset"
  | "shadowOpacity"
  | "shadowRadius"
  | "elevation"
>;

export const shadowTokens = generatedShadowTokens as Record<
  ShadowTokenName,
  ShadowToken
>;

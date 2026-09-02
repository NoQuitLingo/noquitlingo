import type { ViewStyle } from "react-native";
import {
  colorTokens as generatedColorTokens,
  colorTokensByTheme as generatedColorTokensByTheme,
  defaultThemeId as generatedDefaultThemeId,
  themeIds as generatedThemeIds,
} from "@lumoralingo/ui-tokens/generated/rn";
import { shadowTokensByTheme as generatedShadowTokensByTheme } from "@lumoralingo/ui-tokens/generated/rn/shadows";
import { themeVariablesByTheme as generatedThemeVariablesByTheme } from "@lumoralingo/ui-tokens/generated/nativewind/theme-vars";
import {
  DEFAULT_THEME_ID,
  THEME_IDS,
  type ThemeId,
} from "@lumoralingo/shared/theme";

export {
  motionTokens,
  radiusTokens,
  rgbaToken,
  spacingTokens,
} from "@lumoralingo/ui-tokens/generated/rn";

export type ColorTokens = typeof generatedColorTokens;

export const colorTokensByTheme = generatedColorTokensByTheme as Readonly<
  Record<ThemeId, ColorTokens>
>;
export const colorTokens = colorTokensByTheme[DEFAULT_THEME_ID];

export const themeVariablesByTheme = generatedThemeVariablesByTheme as Readonly<
  Record<ThemeId, Record<string, string | number>>
>;

export type ShadowTokenName =
  "soft" | "accent" | "glow" | "card" | "float" | "mediaOverlay";
export type ShadowToken = Pick<
  ViewStyle,
  | "shadowColor"
  | "shadowOffset"
  | "shadowOpacity"
  | "shadowRadius"
  | "elevation"
>;
export type ShadowTokens = Record<ShadowTokenName, ShadowToken>;

export const shadowTokensByTheme = generatedShadowTokensByTheme as Readonly<
  Record<ThemeId, ShadowTokens>
>;
export const shadowTokens = shadowTokensByTheme[DEFAULT_THEME_ID];

// Keep the shared domain and generated artifacts locked to the same registry.
const generatedThemeContract: readonly ThemeId[] = generatedThemeIds;
const sharedThemeContract: readonly ThemeId[] = THEME_IDS;

if (
  generatedDefaultThemeId !== DEFAULT_THEME_ID ||
  generatedThemeContract.join(",") !== sharedThemeContract.join(",")
) {
  throw new Error(
    "Shared and generated theme registries are out of sync. Rebuild ui-tokens.",
  );
}

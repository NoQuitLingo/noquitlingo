import { StyleSheet } from "react-native";
import { nativeWindFallbackObjectsByTheme } from "@lumoralingo/ui-tokens/generated/nativewind/fallbacks";
import type { ThemeId } from "@lumoralingo/shared/theme";

type NativeWindFallbacks = (typeof nativeWindFallbackObjectsByTheme)[ThemeId];

export const nativeWindFallbacksByTheme = Object.fromEntries(
  Object.entries(nativeWindFallbackObjectsByTheme).map(
    ([themeId, fallbackObjects]) => [
      themeId,
      StyleSheet.create(fallbackObjects),
    ],
  ),
) as Readonly<Record<ThemeId, NativeWindFallbacks>>;

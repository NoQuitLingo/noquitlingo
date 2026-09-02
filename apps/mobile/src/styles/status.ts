import type { TextStyle, ViewStyle } from "react-native";
import {
  statusStyles as generatedStatusStyles,
  statusStylesByTheme as generatedStatusStylesByTheme,
} from "@lumoralingo/ui-tokens/generated/rn/status";
import { DEFAULT_THEME_ID, type ThemeId } from "@lumoralingo/shared/theme";

export type StatusStyle = {
  borderColor: string;
  backgroundColor: string;
  textColor: string;
};
export type StatusStyles = Record<
  keyof typeof generatedStatusStyles,
  StatusStyle
>;
export type StatusStyleName = keyof StatusStyles;

export const statusStylesByTheme = generatedStatusStylesByTheme as Readonly<
  Record<ThemeId, StatusStyles>
>;
export const statusStyles = statusStylesByTheme[DEFAULT_THEME_ID];

export function statusToViewStyle(
  key: StatusStyleName,
  themeId: ThemeId = DEFAULT_THEME_ID,
): ViewStyle {
  const style = statusStylesByTheme[themeId][key];
  return {
    borderColor: style.borderColor,
    backgroundColor: style.backgroundColor,
  };
}

export function statusToTextStyle(
  key: StatusStyleName,
  themeId: ThemeId = DEFAULT_THEME_ID,
): TextStyle {
  return { color: statusStylesByTheme[themeId][key].textColor };
}

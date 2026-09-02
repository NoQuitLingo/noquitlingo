import type { TextStyle, ViewStyle } from "react-native";
import { statusStylesByTheme as generatedStatusStylesByTheme } from "@lumoralingo/ui-tokens/generated/rn/status";
import type { ThemeId } from "@lumoralingo/shared/theme";

export type StatusStyle = {
  borderColor: string;
  backgroundColor: string;
  textColor: string;
};
export type StatusStyles = Record<
  keyof (typeof generatedStatusStylesByTheme)[ThemeId],
  StatusStyle
>;
export type StatusStyleName = keyof StatusStyles;

export const statusStylesByTheme = generatedStatusStylesByTheme as Readonly<
  Record<ThemeId, StatusStyles>
>;
export function statusToViewStyle(
  key: StatusStyleName,
  themeId: ThemeId,
): ViewStyle {
  const style = statusStylesByTheme[themeId][key];
  return {
    borderColor: style.borderColor,
    backgroundColor: style.backgroundColor,
  };
}

export function statusToTextStyle(
  key: StatusStyleName,
  themeId: ThemeId,
): TextStyle {
  return { color: statusStylesByTheme[themeId][key].textColor };
}

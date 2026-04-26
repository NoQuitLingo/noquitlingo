import type { TextStyle, ViewStyle } from "react-native";
import { colorTokens, rgbaToken } from "./tokens";

const primaryRgb = colorTokens.accent.primaryRgb;

export const statusStyles = {
  neutral: {
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.bg.elevated,
    textColor: colorTokens.text.muted,
  },
  primary: {
    borderColor: rgbaToken(primaryRgb, 0.25),
    backgroundColor: rgbaToken(primaryRgb, 0.1),
    textColor: colorTokens.accent.primaryHex,
  },
  success: {
    borderColor: rgbaToken(colorTokens.semantic.successRgb, 0.25),
    backgroundColor: rgbaToken(colorTokens.semantic.successRgb, 0.1),
    textColor: colorTokens.semantic.success,
  },
  danger: {
    borderColor: rgbaToken(colorTokens.semantic.dangerRgb, 0.25),
    backgroundColor: rgbaToken(colorTokens.semantic.dangerRgb, 0.1),
    textColor: colorTokens.semantic.danger,
  },
  dangerSoft: {
    borderColor: rgbaToken(colorTokens.semantic.dangerRgb, 0.2),
    backgroundColor: rgbaToken(colorTokens.semantic.dangerRgb, 0.05),
    textColor: colorTokens.semantic.danger,
  },
} as const;

export function statusToViewStyle(key: keyof typeof statusStyles): ViewStyle {
  const style = statusStyles[key];
  return {
    borderColor: style.borderColor,
    backgroundColor: style.backgroundColor,
  };
}

export function statusToTextStyle(key: keyof typeof statusStyles): TextStyle {
  return { color: statusStyles[key].textColor };
}

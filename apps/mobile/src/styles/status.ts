import type { TextStyle, ViewStyle } from "react-native";
import { colorTokens } from "./tokens";

const primaryRgb = colorTokens.accent.primaryRgb;

export const statusStyles = {
  neutral: {
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.bg.elevated,
    textColor: colorTokens.text.muted,
  },
  primary: {
    borderColor: `rgba(${primaryRgb}, 0.25)`,
    backgroundColor: `rgba(${primaryRgb}, 0.10)`,
    textColor: colorTokens.accent.primaryHex,
  },
  success: {
    borderColor: "rgba(22, 163, 74, 0.25)",
    backgroundColor: "rgba(22, 163, 74, 0.10)",
    textColor: colorTokens.semantic.success,
  },
  danger: {
    borderColor: "rgba(220, 38, 38, 0.25)",
    backgroundColor: "rgba(220, 38, 38, 0.10)",
    textColor: colorTokens.semantic.danger,
  },
  dangerSoft: {
    borderColor: "rgba(220, 38, 38, 0.20)",
    backgroundColor: "rgba(220, 38, 38, 0.05)",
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

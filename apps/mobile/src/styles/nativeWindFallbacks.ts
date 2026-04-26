import { StyleSheet } from "react-native";

import { colorTokens, rgbaToken } from "./tokens";

export const nativeWindFallbacks = StyleSheet.create({
  borderDefault: {
    borderColor: colorTokens.border.default,
  },
  borderSubtle: {
    borderColor: colorTokens.border.subtle,
  },
  borderBottomDefault: {
    borderBottomColor: colorTokens.border.default,
  },
  borderBottomSubtle: {
    borderBottomColor: colorTokens.border.subtle,
  },
  borderLeftSubtle: {
    borderLeftColor: colorTokens.border.subtle,
  },
  infoLeftBorder: {
    borderLeftColor: colorTokens.semantic.info,
  },
  primarySoft: {
    backgroundColor: rgbaToken(colorTokens.accent.primaryRgb, 0.1),
    borderColor: rgbaToken(colorTokens.accent.primaryRgb, 0.3),
  },
  primarySubtle: {
    backgroundColor: rgbaToken(colorTokens.accent.primaryRgb, 0.05),
    borderColor: rgbaToken(colorTokens.accent.primaryRgb, 0.2),
  },
  primaryTopBorder20: {
    borderTopColor: rgbaToken(colorTokens.accent.primaryRgb, 0.2),
  },
  primaryLeftBorder30: {
    borderLeftColor: rgbaToken(colorTokens.accent.primaryRgb, 0.3),
  },
  primaryStrong: {
    backgroundColor: rgbaToken(colorTokens.accent.primaryRgb, 0.15),
    borderColor: rgbaToken(colorTokens.accent.primaryRgb, 0.3),
  },
  primarySelected: {
    backgroundColor: rgbaToken(colorTokens.accent.primaryRgb, 0.1),
    borderColor: rgbaToken(colorTokens.accent.primaryRgb, 0.4),
  },
  infoSoft: {
    backgroundColor: rgbaToken(colorTokens.semantic.infoRgb, 0.1),
    borderColor: rgbaToken(colorTokens.semantic.infoRgb, 0.3),
  },
  dangerSoft: {
    backgroundColor: rgbaToken(colorTokens.semantic.dangerRgb, 0.1),
    borderColor: rgbaToken(colorTokens.semantic.dangerRgb, 0.3),
  },
  warningSoft: {
    backgroundColor: rgbaToken(colorTokens.semantic.warningRgb, 0.1),
    borderColor: rgbaToken(colorTokens.semantic.warningRgb, 0.3),
  },
  warningSubtle: {
    backgroundColor: rgbaToken(colorTokens.semantic.warningRgb, 0.1),
    borderColor: rgbaToken(colorTokens.semantic.warningRgb, 0.4),
  },
  whiteBorder05: {
    borderColor: "rgba(255, 255, 255, 0.05)",
  },
  whiteBorder10: {
    borderColor: "rgba(255, 255, 255, 0.1)",
  },
  whiteOverlay: {
    backgroundColor: "rgba(255, 255, 255, 0.15)",
    borderColor: "rgba(255, 255, 255, 0.35)",
  },
  whiteBottomBorder05: {
    borderBottomColor: "rgba(255, 255, 255, 0.05)",
  },
  whiteTopBorder05: {
    borderTopColor: "rgba(255, 255, 255, 0.05)",
  },
  successSoft: {
    backgroundColor: rgbaToken(colorTokens.semantic.successRgb, 0.1),
    borderColor: rgbaToken(colorTokens.semantic.successRgb, 0.3),
  },
});

import { StyleSheet } from "react-native";

import { colorTokens, rgbaToken } from "../../styles/tokens";

export const coverOverlayActionIconColor = colorTokens.text.inverse;
export const coverOverlayActionIconSize = 16;

export const coverOverlayActionStyles = StyleSheet.create({
  actionButton: {
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.66),
    borderColor: rgbaToken(colorTokens.surface.cardRgb, 0.32),
    borderRadius: 999,
    borderWidth: 1,
    elevation: 0,
    height: 34,
    justifyContent: "center",
    shadowColor: colorTokens.text.primary,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0,
    shadowRadius: 7,
    width: 34,
  },
  actionButtonBusy: {
    backgroundColor: rgbaToken(colorTokens.action.infoBgRgb, 0.18),
    borderColor: rgbaToken(colorTokens.action.infoBgRgb, 0.38),
  },
  actionButtonCompleted: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.9),
    borderColor: rgbaToken(colorTokens.status.successRgb, 0.4),
  },
  actionButtonSmall: {
    height: 24,
    width: 24,
  },
  actionMenu: {
    backgroundColor: "transparent",
    borderColor: "transparent",
    elevation: 0,
    shadowColor: colorTokens.text.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0,
    shadowRadius: 8,
  },
});

import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";

export const coverOverlayActionIconSize = 16;

export const coverOverlayActionStylesByTheme = createThemedStyles(
  ({ colors }) => ({
    actionButton: {
      alignItems: "center",
      backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.66),
      borderColor: rgbaToken(colors.surface.cardRgb, 0.32),
      borderRadius: 999,
      borderWidth: 1,
      elevation: 0,
      height: 34,
      justifyContent: "center",
      shadowColor: colors.text.primary,
      shadowOffset: { width: 0, height: 3 },
      shadowOpacity: 0,
      shadowRadius: 7,
      width: 34,
    },
    actionButtonBusy: {
      backgroundColor: rgbaToken(colors.action.infoBgRgb, 0.18),
      borderColor: rgbaToken(colors.action.infoBgRgb, 0.38),
    },
    actionButtonCompleted: {
      backgroundColor: rgbaToken(colors.surface.cardRgb, 0.9),
      borderColor: rgbaToken(colors.status.successRgb, 0.4),
    },
    actionButtonSmall: {
      height: 24,
      width: 24,
    },
    actionMenu: {
      backgroundColor: "transparent",
      borderColor: "transparent",
      elevation: 0,
      shadowColor: colors.text.primary,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0,
      shadowRadius: 8,
    },
  }),
);

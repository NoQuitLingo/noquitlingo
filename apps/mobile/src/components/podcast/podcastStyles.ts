import { StyleSheet, type ViewStyle } from "react-native";

import { colorTokens, rgbaToken } from "../../styles/tokens";
import { surfaceStyles } from "../../styles/surfaces";
import { statusToViewStyle } from "../../styles/status";

// Keep mobile podcast detail aligned with web theme tokens.
export const ACCENT_PRIMARY_RGB = colorTokens.action.primaryBgRgb;
export const ACCENT_PRIMARY_HEX = colorTokens.action.primaryBg;

export const STYLE_TINT_PRIMARY: ViewStyle = statusToViewStyle("primary");

export const STYLE_TINT_SUCCESS: ViewStyle = statusToViewStyle("success");

export const STYLE_TINT_DANGER: ViewStyle = statusToViewStyle("danger");

export const STYLE_TINT_INFO: ViewStyle = {
  borderColor: rgbaToken(colorTokens.status.infoRgb, 0.25),
  backgroundColor: rgbaToken(colorTokens.status.infoRgb, 0.1),
};

export const STYLE_TINT_DANGER_SOFT: ViewStyle =
  statusToViewStyle("dangerSoft");

export const STYLE_BORDER_DEFAULT: ViewStyle = {
  borderColor: colorTokens.border.subtle,
};

export const STYLE_BORDER_BOTTOM_DEFAULT: ViewStyle = {
  borderBottomColor: colorTokens.border.subtle,
};

export const STYLE_BORDER_SUBTLE: ViewStyle = {
  borderColor: colorTokens.surface.subtle,
};

export const STYLE_BORDER_PRIMARY: ViewStyle = {
  borderColor: ACCENT_PRIMARY_HEX,
};

export const STYLE_PODCAST_EPISODE_LIST_ROW: ViewStyle = {
  backgroundColor: rgbaToken(colorTokens.surface.canvasRgb, 0.4),
  borderBottomColor: colorTokens.border.subtle,
  borderBottomWidth: StyleSheet.hairlineWidth,
};

export const STYLE_PODCAST_EPISODE_LIST_ROW_CURRENT: ViewStyle = {
  backgroundColor: rgbaToken(ACCENT_PRIMARY_RGB, 0.1),
};

export const STYLE_PLAYER_FLOATING_SURFACE: ViewStyle = {
  backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.98),
  borderColor: colorTokens.border.default,
  shadowColor: colorTokens.text.primary,
  shadowOpacity: 0.14,
  shadowRadius: 18,
  shadowOffset: { width: 0, height: 10 },
  elevation: 8,
};

export const STYLE_PLAYER_PRIMARY_BUTTON: ViewStyle = {
  backgroundColor: ACCENT_PRIMARY_HEX,
  shadowColor: ACCENT_PRIMARY_HEX,
  shadowOpacity: 0.24,
  shadowRadius: 14,
  shadowOffset: { width: 0, height: 8 },
  elevation: 5,
};

export const STYLE_PLAYER_COVER_FALLBACK: ViewStyle = {
  backgroundColor: colorTokens.surface.subtle,
};

export const STYLE_PLAYER_SPEED_OPTION: ViewStyle = {
  backgroundColor: rgbaToken(colorTokens.surface.canvasRgb, 0.82),
  borderColor: colorTokens.border.default,
};

export const STYLE_PLAYER_SPEED_ACTIVE: ViewStyle = {
  backgroundColor: ACCENT_PRIMARY_HEX,
  borderColor: ACCENT_PRIMARY_HEX,
};

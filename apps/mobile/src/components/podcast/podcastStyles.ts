import type { ViewStyle } from "react-native";

// Keep mobile podcast detail aligned with web theme tokens.
export const ACCENT_PRIMARY_RGB = "28, 28, 30";
export const ACCENT_PRIMARY_HEX = "#1c1c1e";

export const STYLE_TINT_PRIMARY: ViewStyle = {
  borderColor: `rgba(${ACCENT_PRIMARY_RGB}, 0.25)`,
  backgroundColor: `rgba(${ACCENT_PRIMARY_RGB}, 0.10)`,
};

export const STYLE_TINT_SUCCESS: ViewStyle = {
  borderColor: "rgba(22, 163, 74, 0.25)",
  backgroundColor: "rgba(22, 163, 74, 0.10)",
};

export const STYLE_TINT_DANGER: ViewStyle = {
  borderColor: "rgba(220, 38, 38, 0.25)",
  backgroundColor: "rgba(220, 38, 38, 0.10)",
};

export const STYLE_TINT_INFO: ViewStyle = {
  borderColor: "rgba(37, 99, 235, 0.25)",
  backgroundColor: "rgba(37, 99, 235, 0.10)",
};

export const STYLE_TINT_DANGER_SOFT: ViewStyle = {
  borderColor: "rgba(220, 38, 38, 0.20)",
  backgroundColor: "rgba(220, 38, 38, 0.05)",
};

export const STYLE_TINT_ACCENT_CARD: ViewStyle = {
  borderColor: `rgba(${ACCENT_PRIMARY_RGB}, 0.20)`,
  backgroundColor: `rgba(${ACCENT_PRIMARY_RGB}, 0.10)`,
};

export const STYLE_CURRENT_EPISODE_CARD: ViewStyle = {
  borderColor: "rgb(199, 210, 254)",
  backgroundColor: "rgb(248, 250, 255)",
};

export const STYLE_BORDER_DEFAULT: ViewStyle = {
  borderColor: "rgb(232, 235, 240)",
};

export const STYLE_BORDER_BOTTOM_DEFAULT: ViewStyle = {
  borderBottomColor: "rgb(232, 235, 240)",
};

export const STYLE_BORDER_SUBTLE: ViewStyle = {
  borderColor: "rgb(238, 241, 245)",
};

export const STYLE_BORDER_PRIMARY: ViewStyle = {
  borderColor: ACCENT_PRIMARY_HEX,
};

export const STYLE_PLAYER_FLOATING_SURFACE: ViewStyle = {
  backgroundColor: "rgba(249, 250, 251, 0.98)",
  borderColor: "rgb(221, 225, 231)",
  shadowColor: "#111827",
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
  backgroundColor: "rgb(238, 241, 245)",
};

export const STYLE_PLAYER_SPEED_OPTION: ViewStyle = {
  backgroundColor: "rgba(244, 245, 247, 0.82)",
  borderColor: "rgb(221, 225, 231)",
};

export const STYLE_PLAYER_SPEED_ACTIVE: ViewStyle = {
  backgroundColor: ACCENT_PRIMARY_HEX,
  borderColor: ACCENT_PRIMARY_HEX,
};

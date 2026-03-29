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

export const STYLE_TINT_DANGER_SOFT: ViewStyle = {
  borderColor: "rgba(220, 38, 38, 0.20)",
  backgroundColor: "rgba(220, 38, 38, 0.05)",
};

export const STYLE_TINT_ACCENT_CARD: ViewStyle = {
  borderColor: `rgba(${ACCENT_PRIMARY_RGB}, 0.20)`,
  backgroundColor: `rgba(${ACCENT_PRIMARY_RGB}, 0.10)`,
};

export const STYLE_BORDER_DEFAULT: ViewStyle = {
  borderColor: "rgb(232, 235, 240)",
};

export const STYLE_BORDER_SUBTLE: ViewStyle = {
  borderColor: "rgb(238, 241, 245)",
};

export const STYLE_BORDER_PRIMARY: ViewStyle = {
  borderColor: ACCENT_PRIMARY_HEX,
};

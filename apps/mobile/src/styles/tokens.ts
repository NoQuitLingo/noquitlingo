export const colorTokens = {
  text: {
    primary: "#1b1f24",
    secondary: "#4b5563",
    muted: "#6b7280",
    inverse: "#ffffff",
  },
  bg: {
    base: "#f4f5f7",
    subtle: "#eef1f5",
    surface: "#f9fafb",
    elevated: "#ffffff",
  },
  border: {
    default: "rgb(232, 235, 240)",
    subtle: "rgb(238, 241, 245)",
  },
  accent: {
    primaryHex: "#1c1c1e",
    primaryRgb: "28, 28, 30",
  },
  semantic: {
    success: "#16a34a",
    danger: "#dc2626",
    warning: "#b26a00",
    info: "#1c1c1e",
  },
} as const;

export const spacingTokens = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
} as const;

export const radiusTokens = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
} as const;

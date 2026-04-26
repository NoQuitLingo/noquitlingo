export const colorTokens = {
  core: {
    black: "#000000",
    white: "#ffffff",
  },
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
    default: "#dde1e7",
    subtle: "#e8ebf0",
  },
  accent: {
    primaryHex: "#1c1c1e",
    primaryRgb: "28, 28, 30",
    secondaryHex: "#8e8e93",
    secondaryRgb: "142, 142, 147",
    infoHex: "#4f46e5",
    infoRgb: "79, 70, 229",
  },
  semantic: {
    success: "#2e7d32",
    danger: "#c62828",
    warning: "#b26a00",
    info: "#2563eb",
    successRgb: "46, 125, 50",
    dangerRgb: "198, 40, 40",
    warningRgb: "178, 106, 0",
    infoRgb: "37, 99, 235",
  },
} as const;

export const rgbaToken = (rgb: string, opacity: number) =>
  `rgba(${rgb}, ${opacity})`;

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

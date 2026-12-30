// Fixed identity-provider button colorways, not NoQuitLingo theme colors.
// See the official branding references in README.md in this directory.
export const appleOnWhiteColors = { background: "#fff", text: "#000" } as const;
export const appleOnBlackColors = { background: "#000", text: "#fff" } as const;

// Email matches Apple's label color on Android and Web.
export const monochromeSignInText = {
  light: appleOnWhiteColors.text,
  dark: appleOnBlackColors.text,
} as const;

export const providerBrandColors = {
  google: {
    light: { background: "#fff", border: "#747775", text: "#1f1f1f" },
    dark: { background: "#131314", border: "#8e918f", text: "#e3e3e3" },
  },
  apple: {
    light: appleOnBlackColors,
    dark: appleOnWhiteColors,
  },
} as const;

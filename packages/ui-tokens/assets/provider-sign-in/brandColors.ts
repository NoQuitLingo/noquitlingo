// Fixed identity-provider button colorways, not LumoraLingo theme colors.
// See the official branding references in README.md in this directory.
export const providerBrandColors = {
  google: {
    light: { background: "#fff", border: "#747775", text: "#1f1f1f" },
    dark: { background: "#131314", border: "#8e918f", text: "#e3e3e3" },
  },
  apple: {
    light: { background: "#000", text: "#fff" },
    dark: { background: "#fff", text: "#000" },
  },
} as const;

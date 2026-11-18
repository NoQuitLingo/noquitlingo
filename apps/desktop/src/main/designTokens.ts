import tokens from "../../../../packages/ui-tokens/generated/js/index.js";

function colorToken(path: string): string {
  const token = tokens.find((item) => item.path.join(".") === path);
  const value = token?.resolvedValuesByTarget.web.light;
  if (typeof value !== "string") {
    throw new Error(`Missing generated color token: ${path}`);
  }
  return value;
}

function rgbChannels(hex: string): string {
  const normalized = hex.replace(/^#/, "");
  const value = Number.parseInt(normalized, 16);
  const red = (value >> 16) & 255;
  const green = (value >> 8) & 255;
  const blue = value & 255;
  return `${red} ${green} ${blue}`;
}

function electronWindowColor(value: string): string {
  // BrowserWindow resolves the CSS keyword to opaque white, so express the
  // generated transparent token in Electron's explicit RGBA form.
  return value === "transparent" ? `#${"0".repeat(8)}` : value;
}

export const desktopColorTokens = {
  borderDefault: colorToken("color.border.default"),
  borderDefaultRgb: rgbChannels(colorToken("color.border.default")),
  statusErrorFgRgb: rgbChannels(colorToken("color.status.error.fg")),
  surfaceCanvas: colorToken("color.surface.canvas"),
  surfaceCanvasRgb: rgbChannels(colorToken("color.surface.canvas")),
  surfaceDesktopCanvas: colorToken("color.surface.desktopCanvas"),
  surfaceDesktopCanvasRgb: rgbChannels(
    colorToken("color.surface.desktopCanvas"),
  ),
  surfaceRaised: colorToken("color.surface.raised"),
  surfaceRaisedHover: colorToken("color.surface.raisedHover"),
  textMuted: colorToken("color.text.muted"),
  textPrimary: colorToken("color.text.primary"),
  textPrimaryRgb: rgbChannels(colorToken("color.text.primary")),
  transparent: colorToken("color.core.transparent"),
  transparentWindowBackground: electronWindowColor(
    colorToken("color.core.transparent"),
  ),
};

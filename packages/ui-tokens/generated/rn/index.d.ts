export declare const colorTokens: {
  readonly core: { readonly black: string; readonly blackRgb: string; readonly white: string; readonly whiteRgb: string };
  readonly text: Record<string, string>;
  readonly bg: Record<string, string>;
  readonly border: Record<string, string>;
  readonly accent: Record<string, string>;
  readonly semantic: Record<string, string>;
  readonly study: { readonly highlightBg: string; readonly highlightBgRgb: string; readonly highlightBorder: string };
};
export declare const spacingTokens: Record<string, number>;
export declare const radiusTokens: Record<string, number>;
export declare const rgbaToken: (rgb: string, opacity: number) => string;
declare const _default: { colorTokens: typeof colorTokens; spacingTokens: typeof spacingTokens; radiusTokens: typeof radiusTokens; rgbaToken: typeof rgbaToken };
export default _default;

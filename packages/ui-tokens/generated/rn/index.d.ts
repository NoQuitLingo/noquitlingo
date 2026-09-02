export declare const themeIds: readonly ["light", "dark"];
export type TokenThemeId = (typeof themeIds)[number];
export declare const defaultThemeId: TokenThemeId;
export declare const colorTokens: {
  readonly text: Record<string, string>;
  readonly surface: Record<string, string>;
  readonly border: Record<string, string>;
  readonly action: Record<string, string>;
  readonly status: Record<string, string>;
  readonly learning: Record<string, string>;
  readonly overlay: Record<string, string>;
  readonly focus: Record<string, string>;
  readonly data: Record<string, string>;
  readonly category: Record<string, string>;
};
export declare const colorTokensByTheme: Record<TokenThemeId, typeof colorTokens>;
export declare const primitiveColorTokens: {
  readonly core: { readonly black: string; readonly blackRgb: string; readonly white: string; readonly whiteRgb: string; readonly transparent: string };
  readonly neutral: Record<string, string>;
  readonly brand: Record<string, Record<string, string>>;
  readonly hue: Record<string, Record<string, string>>;
  readonly alpha: Record<string, Record<string, string>>;
};
export declare const spacingTokens: Record<string, number>;
export declare const radiusTokens: Record<string, number>;
export declare const motionTokens: {
  readonly duration: { readonly standard: number; readonly splash: number };
  readonly distance: { readonly entrance: number };
  readonly stagger: { readonly section: number };
};
export declare const rgbaToken: (rgb: string, opacity: number) => string;
declare const _default: { themeIds: typeof themeIds; defaultThemeId: typeof defaultThemeId; colorTokensByTheme: typeof colorTokensByTheme; colorTokens: typeof colorTokens; primitiveColorTokens: typeof primitiveColorTokens; spacingTokens: typeof spacingTokens; radiusTokens: typeof radiusTokens; motionTokens: typeof motionTokens; rgbaToken: typeof rgbaToken };
export default _default;

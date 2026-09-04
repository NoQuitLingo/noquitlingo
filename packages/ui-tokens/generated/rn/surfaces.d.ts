export type TokenThemeId = "light" | "dark";
export declare const defaultThemeId: TokenThemeId;
export declare const surfaceStyles: Record<string, Record<string, unknown>>;
export declare const surfaceStylesByTheme: Record<TokenThemeId, typeof surfaceStyles>;
export default surfaceStyles;

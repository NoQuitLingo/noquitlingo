export type TokenThemeId = "light" | "dark";
export declare const defaultThemeId: TokenThemeId;
export declare const shadowTokens: Record<string, unknown>;
export declare const shadowTokensByTheme: Record<TokenThemeId, typeof shadowTokens>;
export default shadowTokens;

export type TokenThemeId = "light" | "dark";
export declare const defaultThemeId: TokenThemeId;
export declare const statusStyles: Record<string, { borderColor: string; backgroundColor: string; textColor: string }>;
export declare const statusStylesByTheme: Record<TokenThemeId, typeof statusStyles>;
export declare const statusToViewStyle: (key: keyof typeof statusStyles, themeId?: TokenThemeId) => { borderColor: string; backgroundColor: string };
export declare const statusToTextStyle: (key: keyof typeof statusStyles, themeId?: TokenThemeId) => { color: string };
declare const _default: { statusStylesByTheme: typeof statusStylesByTheme; statusStyles: typeof statusStyles; statusToViewStyle: typeof statusToViewStyle; statusToTextStyle: typeof statusToTextStyle };
export default _default;

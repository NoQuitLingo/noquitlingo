export declare const themeIds: readonly ["light", "dark"];
export type TokenThemeId = (typeof themeIds)[number];
export declare const defaultThemeId: TokenThemeId;
export interface ThemeDescriptor {
  id: TokenThemeId;
  colorScheme: "light" | "dark";
}
export declare const themeDescriptors: readonly ThemeDescriptor[];
export interface GeneratedToken {
  name: string;
  path: string[];
  type: string;
  value: unknown;
  resolvedValue: unknown;
  resolvedValues: Record<TokenThemeId, unknown>;
  resolvedValuesByTarget: Record<"web" | "rn", Record<TokenThemeId, unknown>>;
  description: string;
  extensions: Record<string, unknown>;
}
export declare const tokens: GeneratedToken[];
export default tokens;

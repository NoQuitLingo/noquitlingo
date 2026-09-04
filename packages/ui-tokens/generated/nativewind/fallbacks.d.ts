export type TokenThemeId = "light" | "dark";
export type NativeWindFallbackStyle = {
  readonly backgroundColor?: string;
  readonly borderColor?: string;
  readonly borderTopColor?: string;
  readonly borderRightColor?: string;
  readonly borderBottomColor?: string;
  readonly borderLeftColor?: string;
  readonly color?: string;
};
export declare const defaultThemeId: TokenThemeId;
export declare const nativeWindFallbackObjects: Record<string, NativeWindFallbackStyle>;
export declare const nativeWindFallbackObjectsByTheme: Record<TokenThemeId, typeof nativeWindFallbackObjects>;
export default nativeWindFallbackObjects;

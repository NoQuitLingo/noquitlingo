export const THEME_IDS = ["light", "dark"] as const;

export type ThemeId = (typeof THEME_IDS)[number];
export type ThemePreference = ThemeId;
export type ResolvedTheme = ThemeId;
export type ThemeColorScheme = "light" | "dark";

export interface ThemeDescriptor {
  id: ThemeId;
  colorScheme: ThemeColorScheme;
}

export const DEFAULT_THEME_ID: ThemeId = "light";

export const THEME_DESCRIPTORS: Readonly<Record<ThemeId, ThemeDescriptor>> = {
  light: { id: "light", colorScheme: "light" },
  dark: { id: "dark", colorScheme: "dark" },
};

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && THEME_IDS.includes(value as ThemeId);
}

export function resolveThemeId(
  preference: unknown,
  fallback: ThemeId = DEFAULT_THEME_ID,
): ResolvedTheme {
  return isThemeId(preference) ? preference : fallback;
}

export function getThemeDescriptor(theme: ThemeId): ThemeDescriptor {
  return THEME_DESCRIPTORS[theme];
}
